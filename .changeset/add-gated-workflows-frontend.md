---
'@backstage/plugin-scaffolder-react': patch
'@backstage/plugin-scaffolder': patch
---

Added frontend support for gated scaffolder workflows.

- Steps in `waiting` status now display a pause icon with amber color in the task stepper
- An "Approval Required" banner appears on the task page when a step is waiting, showing the approval message from the template
- The banner includes a comment text field and Approve/Reject buttons
- Approving resumes the task; rejecting fails it with the comment logged for traceability
- Added `resumeTask` method to the `ScaffolderApi` client
