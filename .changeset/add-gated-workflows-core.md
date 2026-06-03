---
'@backstage/plugin-scaffolder-node': patch
'@backstage/plugin-scaffolder-common': minor
'@backstage/plugin-scaffolder-backend': minor
---

Added experimental support for gated scaffolder workflows. Tasks can now enter a `waiting` status when a step signals suspension, freeing the worker slot until an external event resumes execution.

New features in the scaffolder backend:

- Added `waiting` to the `TaskStatus` enum
- The workflow runner now detects step suspension via the `__backstage_suspend` output key
- Step-level checkpointing allows resumed tasks to skip already-completed steps
- New `POST /v2/tasks/:taskId/resume` endpoint to approve or reject waiting tasks
- Rejection emits the rejection reason into the task event log and marks the task as failed

These changes are gated behind `scaffolder.EXPERIMENTAL_approvals.enabled` in app-config. Without this flag, approval steps are skipped with a log warning.
