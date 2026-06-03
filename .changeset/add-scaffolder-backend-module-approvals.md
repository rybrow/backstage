---
'@backstage/plugin-scaffolder-backend-module-approvals': patch
---

Added new `@backstage/plugin-scaffolder-backend-module-approvals` package providing the `scaffolder:wait:approval` action for gated scaffolder workflows.

To enable, add the module to your backend and set the feature flag:

```typescript
// packages/backend/src/index.ts
backend.add(import('@backstage/plugin-scaffolder-backend-module-approvals'));
```

```yaml
# app-config.yaml
scaffolder:
  EXPERIMENTAL_approvals:
    enabled: true
```

The action pauses workflow execution until a user approves or rejects via the task page UI or the resume API. Without the feature flag, the step logs a warning and continues without pausing.
