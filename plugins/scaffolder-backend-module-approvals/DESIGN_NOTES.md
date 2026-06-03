# Design Notes: Suspension Signaling

## Current Approach (PoC)

The `scaffolder:wait:approval` action signals suspension to the workflow runner
by emitting a well-known output key:

```typescript
ctx.output('__backstage_suspend', true);
```

The `NunjucksWorkflowRunner` checks for this key after each step execution:

```typescript
if (context.steps[step.id]?.output?.__backstage_suspend) {
  suspended = true;
  break;
}
```

### Why this is a hack

- It leaks internal protocol through the public action output schema
- `__backstage_suspend` and `__suspend_metadata` show up in the action's
  published schema (visible in `report.api.md` and the UI's action list)
- Other modules that want to create wait-type actions must know about this
  undocumented convention

## Preferred Long-Term Approach

Add a first-class `suspend()` method to the `ActionContext` interface in
`@backstage/plugin-scaffolder-node`:

```typescript
// In plugin-scaffolder-node/src/actions/types.ts
export interface ActionContext<TInput, TOutput> {
  // ... existing methods ...

  /**
   * Suspends the current task execution. The task enters 'waiting' status
   * and the worker slot is released. Execution resumes from this step
   * when the task is resumed via the API.
   *
   * @param metadata - Optional metadata stored with the waiting state
   * @experimental
   */
  suspend?(metadata?: JsonObject): Promise<void>;
}
```

The action would then simply call:

```typescript
async handler(ctx) {
  // ... validation ...
  await ctx.suspend?.({
    type: 'approval',
    approvers: ctx.input.approvers,
    message: ctx.input.message,
  });
}
```

### Why this is better

- No pollution of the output schema
- Clear, documented API surface for action authors
- The runner controls the suspension flow internally
- Type-safe — no string key conventions to remember
- Other modules can use the same API for different wait types
  (e.g., `scaffolder:wait:webhook`, `scaffolder:wait:condition`)

### Migration path

1. Add `suspend?()` to `ActionContext` (optional method, non-breaking)
2. Implement it in `TaskManager` (the `TaskContext` implementation)
3. Update `NunjucksWorkflowRunner` to check a flag set by `suspend()` instead
   of checking output keys
4. Update the approval action to use `ctx.suspend()` instead of output keys
5. Deprecate the `__backstage_suspend` output key convention
6. Remove support for output-based signaling in a future major version

This should be discussed with scaffolder maintainers before implementation,
as it's a change to a core extension API that all action authors depend on.
