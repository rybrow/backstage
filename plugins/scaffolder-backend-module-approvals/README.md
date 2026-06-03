# @backstage/plugin-scaffolder-backend-module-approvals

The approvals module for the scaffolder backend plugin.

This module provides the `scaffolder:wait:approval` action, which enables **gated workflows** — scaffolder templates that can pause execution and wait for human approval before continuing.

## Installation

Add the module to your backend:

```typescript
// packages/backend/src/index.ts
backend.add(import('@backstage/plugin-scaffolder-backend-module-approvals'));
```

## Usage

Use the `scaffolder:wait:approval` action in your template YAML:

```yaml
apiVersion: scaffolder.backstage.io/v1beta3
kind: Template
metadata:
  name: service-with-approval
spec:
  steps:
    - id: create-repo
      name: Create Repository
      action: publish:github
      input:
        repoUrl: github.com?owner=myorg&repo=${{ parameters.name }}

    - id: approval-gate
      name: Wait for Platform Team Approval
      action: scaffolder:wait:approval
      input:
        approvers:
          - group:default/platform-team
        message: 'Please approve creation of service "${{ parameters.name }}"'
        timeoutDays: 7

    - id: register
      name: Register in Catalog
      action: catalog:register
      input:
        repoContentsUrl: ${{ steps['create-repo'].output.repoContentsUrl }}
```

When the workflow reaches the approval step:

1. The task enters `waiting` status and frees its worker slot
2. The step shows a pause icon in the Backstage UI
3. An "Approval Required" banner appears with Approve/Reject buttons
4. Users can add a comment before approving or rejecting
5. On **Approve**: the task resumes from where it left off, skipping already-completed steps
6. On **Reject**: the task is marked as failed with the rejection reason in the logs

## Action Inputs

| Field         | Type       | Required | Description                                       |
| ------------- | ---------- | -------- | ------------------------------------------------- |
| `approvers`   | `string[]` | No       | Entity refs of users/groups authorized to approve |
| `message`     | `string`   | No       | Message displayed in the approval UI              |
| `timeoutDays` | `number`   | No       | Days before auto-cancel (default: 7)              |

## Action Outputs

| Field        | Type     | Description                      |
| ------------ | -------- | -------------------------------- |
| `approvedBy` | `string` | Entity ref of the approving user |
| `approvedAt` | `string` | ISO timestamp of the approval    |

## API

The resume endpoint is available at:

```
POST /api/scaffolder/v2/tasks/:taskId/resume
```

Request body:

```json
{
  "payload": {
    "approved": true,
    "comment": "Looks good, approved."
  }
}
```

For rejection:

```json
{
  "payload": {
    "approved": false,
    "comment": "Needs changes to the configuration."
  }
}
```
