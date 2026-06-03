---
id: adrs-adr016
title: 'ADR016: Gated Scaffolder Workflows'
description: Architecture Decision Record for adding support for long-running scaffolder workflows that can pause and wait for external events such as approvals, PR merges, or resource provisioning.
---

## Status

Proposed

## References

- [GitHub Issue #16622: Gated Scaffolder Workflows](https://github.com/backstage/backstage/issues/16622)
- [GitHub Issue #13809: Approvals for Template Steps](https://github.com/backstage/backstage/issues/13809)

## Context

The Backstage scaffolder currently executes all template steps in a single synchronous pass. Once a task is dispatched, a worker claims it, runs every step sequentially, and marks the task as completed or failed. There is no mechanism for a task to intentionally pause mid-execution and resume later.

This presents a significant limitation for real-world workflows that span hours or days:

1. **Wait for a pull request to be merged** — A scaffolder workflow creates a PR, but subsequent steps (e.g., registering a component in the catalog) should only run after the PR is merged. Since merging requires human review, this can take days.

2. **Wait for approval from another user** — Workflows that provision infrastructure or create sensitive resources often require manager or team-lead approval before proceeding.

3. **Wait for a resource to become available** — When creating services that depend on databases or cloud resources, the workflow may need to wait until those resources are provisioned before continuing with configuration steps.

### Current Architecture Constraints

The existing scaffolder architecture has several design decisions that make gated workflows non-trivial:

- **Heartbeat mechanism**: The `TaskManager` sends a heartbeat every 1 second. If a task stops heartbeating, it is considered stale and the janitor shuts it down (default timeout: 24 hours). A "paused" task cannot heartbeat without consuming a worker thread.

- **Worker slot consumption**: The `TaskWorker` uses a `PQueue` with a configurable concurrency limit (default: 10). A task that is waiting for an external event would occupy a slot indefinitely, starving other tasks.

- **In-memory execution model**: The `NunjucksWorkflowRunner` holds the template context, workspace path, and step outputs in memory during execution. Long-lived pauses would leak resources.

- **Task status enum**: Only `open`, `processing`, `completed`, `failed`, `cancelled`, and `skipped` exist. There is no status representing an intentional suspension.

- **Secrets lifecycle**: For non-recoverable tasks, secrets are cleared from the database when the task moves to `processing` status. A task that pauses must retain its secrets for later resumption.

### Existing Primitives

The scaffolder already has some building blocks that partially support this use case:

- **Checkpoints (alpha)**: Actions can call `ctx.checkpoint({ key, fn })` to save intermediate results. On retry, previously successful checkpoints return their cached value without re-executing. This enables idempotent step execution on resume.

- **Task Recovery (EXPERIMENTAL)**: Tasks with `EXPERIMENTAL_recovery.EXPERIMENTAL_strategy: 'startOver'` preserve their secrets and can be reset from `processing` to `open` by the recovery mechanism.

- **Workspace serialization**: `serializeWorkspace` and `rehydrateWorkspace` allow a task's filesystem state to be persisted to the database and restored later.

- **Event system**: The `task_events` table and `event$` Observable stream status updates to the frontend in real-time, and the frontend already handles `recovered` events that reset UI state.

## Decision

We will introduce a **gated workflow** system that allows scaffolder tasks to intentionally suspend execution at defined points and resume when an external condition is met. The core mechanism is:

1. A new `waiting` task status
2. A built-in `scaffolder:wait` action family
3. A `POST /v2/tasks/:taskId/resume` API endpoint
4. Checkpoint-based step resumption (skip completed steps on resume)
5. Frontend UI for displaying waiting state and triggering approvals

### 1. New Task Status: `waiting`

Add `waiting` to the `TaskStatus` type:

```typescript
export type TaskStatus =
  | 'cancelled'
  | 'completed'
  | 'failed'
  | 'open'
  | 'processing'
  | 'waiting' // NEW
  | 'skipped';
```

A task in `waiting` status:

- Does NOT consume a worker slot
- Does NOT send heartbeats
- Is NOT eligible for stale task cleanup
- Retains its secrets in the database (like recoverable tasks)
- Has its workspace serialized to the database

### 2. Wait Actions

Introduce a family of built-in actions that signal the workflow runner to suspend execution:

#### `scaffolder:wait:approval`

Pauses the workflow until a designated user or group approves continuation.

```yaml
steps:
  - id: wait-for-approval
    name: Wait for Platform Team Approval
    action: scaffolder:wait:approval
    input:
      approvers:
        - group:default/platform-team
        - user:default/jane.smith
      message: 'Please approve the creation of service ${{ parameters.name }}'
      timeoutDays: 7
```

**Input schema:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `approvers` | `string[]` | Yes | Entity refs of users/groups who can approve |
| `message` | `string` | No | Message displayed to approvers |
| `timeoutDays` | `number` | No | Auto-cancel after N days (default: 7) |

**Output schema:**
| Field | Type | Description |
|-------|------|-------------|
| `approvedBy` | `string` | Entity ref of the user who approved |
| `approvedAt` | `string` | ISO timestamp of approval |
| `payload` | `object` | Optional data provided by the approver |

#### `scaffolder:wait:condition`

Pauses the workflow until an external webhook or polling condition is met.

```yaml
steps:
  - id: wait-for-pr-merge
    name: Wait for PR to be Merged
    action: scaffolder:wait:condition
    input:
      conditionType: webhook
      conditionId: "pr-merge:${{ steps['create-pr'].output.pullRequestUrl }}"
      message: 'Waiting for PR to be merged'
      timeoutDays: 14
```

**Input schema:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `conditionType` | `'webhook' \| 'poll'` | Yes | How the condition is evaluated |
| `conditionId` | `string` | Yes | Unique identifier for matching incoming events |
| `message` | `string` | No | Status message displayed in UI |
| `timeoutDays` | `number` | No | Auto-cancel after N days (default: 7) |
| `pollUrl` | `string` | No | URL to poll (for `poll` type) |
| `pollIntervalMinutes` | `number` | No | Polling frequency (default: 5) |
| `pollSuccessCondition` | `string` | No | JSONPath or jq expression for success |

### 3. Workflow Runner Suspension Mechanism

When the `NunjucksWorkflowRunner` executes a wait action, the action signals suspension via a well-known output key. The runner then:

1. Serializes the workspace to the database
2. Saves checkpoint state recording all completed steps and their outputs
3. Emits a log event with status `waiting` for the current step
4. Returns a special `WorkflowResponse` indicating suspension (rather than completion)

The `TaskWorker.runOneTask` method handles this response by:

1. Setting the task status to `waiting` (instead of `completed` or `failed`)
2. Preserving secrets in the database
3. Releasing the worker slot

```typescript
// In TaskWorker.runOneTask
async runOneTask(task: TaskContext) {
  try {
    const { output, suspended } = await this.options.runners.workflowRunner.execute(task);

    if (suspended) {
      // Task is waiting — don't mark complete, just release the slot
      await task.suspend(output);
    } else {
      await task.complete('completed', { output });
    }
  } catch (error) {
    await task.complete('failed', { error: { name: err.name, message: err.message } });
  }
}
```

### 4. Resume Endpoint

A new REST endpoint allows external systems or the UI to resume a waiting task:

```
POST /v2/tasks/:taskId/resume
```

**Request body:**

```json
{
  "resumedBy": "user:default/jane.smith",
  "payload": {
    "approved": true,
    "comment": "Looks good to proceed"
  }
}
```

**Behavior:**

1. Verify the task is in `waiting` status (400 otherwise)
2. Verify the caller has permission to resume (approval permission check against the `approvers` list stored in task state)
3. Store the resume payload in task state (accessible to subsequent steps via `${{ steps['wait-step-id'].output }}`)
4. Emit a `recovered` event to notify the frontend
5. Set task status back to `open`
6. Signal the task broker to dispatch

On re-claim by a worker:

1. Rehydrate the workspace from the serialized state
2. Restore the template context from checkpoint state
3. Skip steps already marked as completed in checkpoints
4. Continue execution from the step after the wait action

### 5. Webhook Endpoint for External Events

For condition-based gates (e.g., "PR merged"), add a webhook receiver:

```
POST /v2/tasks/webhooks/:provider
```

This endpoint receives events from external systems (GitHub, GitLab, etc.) and matches them to waiting tasks by `conditionId`. When a match is found, it triggers the resume flow.

**Example: GitHub webhook for PR merge**

```
POST /v2/tasks/webhooks/github

// Matches tasks waiting on conditionId: "pr-merge:https://github.com/org/repo/pull/42"
// When payload has action: "closed" and pull_request.merged: true
```

Webhook handler registration is extensible — providers can be added as modules.

### 6. Stale Task Janitor Updates

The existing stale task janitor must be updated to:

- **Skip** tasks with `status: 'waiting'` (they don't heartbeat by design)
- **Enforce** wait timeouts: a separate scheduled job checks waiting tasks against their configured `timeoutDays` and cancels expired ones

```typescript
// New scheduled task
scheduler.scheduleTask({
  id: 'cancel_expired_waiting_tasks',
  frequency: { minutes: 15 },
  timeout: { minutes: 5 },
  fn: async () => {
    const waitingTasks = await taskStore.list({
      filters: { status: ['waiting'] },
    });
    for (const task of waitingTasks.tasks) {
      const waitState = task.state?.waitConfig;
      if (waitState && isExpired(waitState.timeoutAt)) {
        await taskStore.completeTask({
          taskId: task.id,
          status: 'cancelled',
          eventBody: { message: 'Task cancelled: wait timeout exceeded' },
        });
      }
    }
  },
});
```

### 7. Frontend Changes

#### Task Page

The existing `OngoingTask` page already renders step statuses from the event stream. For `waiting` status:

- Show a distinct visual indicator (e.g., a pause icon with amber color)
- Display the wait message from the action's input
- Show who is authorized to approve (for approval gates)
- Render a "Resume" or "Approve" button for authorized users
- Show elapsed wait time

#### Task List

Tasks with `waiting` status appear in the task list with a distinct badge, allowing users to quickly find tasks requiring their attention.

#### Notifications Integration

Optionally integrate with the Backstage notifications system to alert approvers when their action is required.

### 8. Permissions

New permissions for the gated workflow system:

| Permission               | Description                         |
| ------------------------ | ----------------------------------- |
| `scaffolder.task.resume` | Permission to resume a waiting task |

The `scaffolder:wait:approval` action stores the `approvers` list in task state. The resume endpoint checks that the calling user is a member of the approved set (resolving group membership via the catalog).

### 9. Template YAML: Complete Example

```yaml
apiVersion: scaffolder.backstage.io/v1beta3
kind: Template
metadata:
  name: create-service-with-approval
  title: Create Service (with Approval)
  description: Creates a new service with platform team approval gate
spec:
  owner: group:default/platform-team
  type: service

  parameters:
    - title: Service Details
      properties:
        name:
          type: string
          title: Service Name
        owner:
          type: string
          title: Owner
          ui:field: EntityPicker
          ui:options:
            catalogFilter:
              kind: Group

  steps:
    - id: create-repo
      name: Create Repository
      action: publish:github
      input:
        repoUrl: github.com?owner=myorg&repo=${{ parameters.name }}
        description: Repository for ${{ parameters.name }}

    - id: create-pr
      name: Create Configuration PR
      action: publish:github:pull-request
      input:
        repoUrl: github.com?owner=myorg&repo=${{ parameters.name }}
        title: 'Initial configuration for ${{ parameters.name }}'
        branchName: initial-config

    - id: approval-gate
      name: Await Platform Team Approval
      action: scaffolder:wait:approval
      input:
        approvers:
          - group:default/platform-team
        message: |
          Service "${{ parameters.name }}" has been scaffolded.
          Please review the PR at ${{ steps['create-pr'].output.remoteUrl }}
          and approve to continue with catalog registration.
        timeoutDays: 14

    - id: register
      name: Register in Catalog
      action: catalog:register
      input:
        repoContentsUrl: ${{ steps['create-repo'].output.repoContentsUrl }}
        catalogInfoPath: /catalog-info.yaml

  output:
    links:
      - title: Repository
        url: ${{ steps['create-repo'].output.remoteUrl }}
      - title: Pull Request
        url: ${{ steps['create-pr'].output.remoteUrl }}
      - title: Registered Component
        entityRef: ${{ steps['register'].output.entityRef }}
```

### 10. Database Schema Changes

The existing `tasks` table requires no structural changes — the `status` column already accepts string values, and the `state` JSON column can store wait metadata. However, a new index should be added:

```sql
CREATE INDEX idx_tasks_status_waiting ON tasks (status) WHERE status = 'waiting';
```

Additionally, a new table for tracking wait conditions (used by the webhook system):

```sql
CREATE TABLE task_wait_conditions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  condition_type VARCHAR(50) NOT NULL,  -- 'approval' | 'webhook' | 'poll'
  condition_id VARCHAR(500),            -- matchable identifier for webhooks
  approvers JSONB,                      -- array of entity refs
  message TEXT,
  timeout_at TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX idx_task_wait_conditions_condition_id ON task_wait_conditions (condition_id);
CREATE INDEX idx_task_wait_conditions_task_id ON task_wait_conditions (task_id);
```

## Implementation Plan

### Phase 1: Core Infrastructure (Minimum Viable)

- Add `waiting` to `TaskStatus` in `scaffolder-node` and `scaffolder-common`
- Implement suspension in `NunjucksWorkflowRunner` and `TaskWorker`
- Add `POST /v2/tasks/:taskId/resume` endpoint
- Create `scaffolder:wait:approval` action
- Update stale task janitor to skip `waiting` tasks
- Add basic frontend display of waiting state + approve button

### Phase 2: External Event Integration

- Add webhook receiver endpoint (`POST /v2/tasks/webhooks/:provider`)
- Create `scaffolder:wait:condition` action
- Implement GitHub webhook handler for PR merge events
- Add the `task_wait_conditions` table and condition matching logic
- Implement polling-based condition evaluation

### Phase 3: User Experience & Observability

- Notifications integration (alert approvers)
- "My Approvals" page showing tasks waiting on the current user
- Audit trail for approvals (who approved, when, with what payload)
- Metrics for wait duration, timeout rate, approval latency
- Timeout escalation (notify a fallback approver if primary doesn't respond)

### Phase 4: Advanced Patterns

- Multi-approval gates (require N of M approvers)
- Sequential approval chains (manager → director)
- Conditional resume with additional user input (approver provides values used in subsequent steps)
- Template-level configuration of wait behavior (global defaults)

## Packages Affected

| Package                                | Changes                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------- |
| `@backstage/plugin-scaffolder-common`  | Add `waiting` to TaskStatus OpenAPI schema                                               |
| `@backstage/plugin-scaffolder-node`    | Add `waiting` to TaskStatus type, add `suspend` to TaskContext                           |
| `@backstage/plugin-scaffolder-backend` | Workflow runner suspension, resume endpoint, wait actions, janitor updates, DB migration |
| `@backstage/plugin-scaffolder-react`   | Handle `waiting` status in event stream, add resume hook                                 |
| `@backstage/plugin-scaffolder`         | UI for waiting state, approve button, approvals list                                     |

## Consequences

### Positive

- Enables workflows that reflect real-world processes involving human decisions and external systems
- Frees worker slots while tasks wait — no resource consumption during idle periods
- Builds on existing primitives (checkpoints, workspace serialization, recovery) rather than creating parallel systems
- Maintains backward compatibility — existing templates work unchanged
- The explicit `waiting` status makes task state clear to both users and operators

### Negative

- Increases database storage requirements (serialized workspaces for long-lived tasks)
- Adds complexity to the task lifecycle that all TaskBroker implementations must handle
- Secrets stored longer in the database increase the security surface area
- Webhook integration introduces external system dependencies and requires careful error handling
- The frontend must handle a new asynchronous interaction pattern

### Risks & Mitigations

| Risk                                          | Mitigation                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| Secrets leaking from long-lived waiting tasks | Encrypt secrets at rest; add configurable max wait duration; clear secrets on timeout |
| Database growth from serialized workspaces    | Add workspace size limits; implement workspace cleanup for cancelled/timed-out tasks  |
| Webhook reliability (missed events)           | Combine with periodic polling as fallback; add manual resume as escape hatch          |
| Permission escalation via resume endpoint     | Strict validation against stored approver list; audit all resume operations           |
| Breaking change to TaskStatus type            | Gate behind `EXPERIMENTAL_` prefix initially; mark as stable after validation         |

## Alternatives Considered

### Alternative A: Long-Running Action with Polling

A custom action that polls an external condition in a loop with sleep intervals.

**Rejected because:** Consumes a worker slot for the entire wait duration (potentially days). Vulnerable to heartbeat timeouts. Does not scale.

### Alternative B: Task Splitting (Multi-Phase)

Split the workflow into separate tasks. The first task creates a PR and completes. An external system triggers a second task to continue.

**Rejected because:** Loses the single-task mental model. Complex orchestration needed to pass state between tasks. No unified view of workflow progress. Template authors must manage cross-task state manually.

### Alternative C: External Workflow Engine Integration

Delegate long-running orchestration to a dedicated workflow engine (Temporal, Argo Workflows, etc.) and have the scaffolder trigger and observe it.

**Not rejected outright** — this is a valid approach for complex multi-day workflows. However, it introduces a significant external dependency and operational burden. The proposed design covers the 80% case (simple gates and approvals) natively while remaining compatible with external orchestration for advanced use cases.
