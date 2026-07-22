# @gantryland/task-react

Minimal React hooks for `@gantryland/task`.

## Installation

```bash
npm install @gantryland/task-react @gantryland/task react
```

## Quick Start

```typescript
import { Task } from "@gantryland/task";
import { useTask } from "@gantryland/task-react";

const baseUserTask = new Task(async (id: string) =>
  fetch(`/api/users/${id}`).then((r) => r.json()),
);

const userTask = baseUserTask.pipe((taskFn) => async (id: string) => {
  const user = await taskFn(id);
  return user;
});

export function UserPanel({ id }: { id: string }) {
  const { data, error, isLoading, run } = useTask(userTask);

  const loadUser = () => {
    void run(id).catch(() => {
      // The Task state exposes this failure through `error`.
    });
  };

  return (
    <section>
      <button disabled={isLoading} onClick={loadUser} type="button">
        Load user
      </button>
      {isLoading && <p>Loading...</p>}
      {error && <p>{error.message}</p>}
      {data && <pre>{JSON.stringify(data, null, 2)}</pre>}
    </section>
  );
}
```

## Exports

| Export | Kind | What it does |
| --- | --- | --- |
| `useTaskState` | Hook | Returns the latest `TaskState` from a subscribed `TaskStateSource`. |
| `useTask` | Hook | Returns `TaskState` plus imperative task controls. |
| `TaskStateSource` | Type | Represents the read-only subscription contract accepted by `useTaskState`. |
| `TaskLike` | Type | Represents the structural task contract accepted by `useTask`. |
| `TaskSubscriptionOptions` | Type | Represents server-snapshot options accepted by both hooks. |
| `UseTaskResult` | Type | Represents the return shape of `useTask`. |

## API Reference

### `useTaskState`

```typescript
useTaskState<T>(
  task: TaskStateSource<T>,
  options?: TaskSubscriptionOptions<T>,
): TaskState<T>
```

Returns the latest `TaskState` snapshot from a subscribed read-only source.

### `useTask`

```typescript
useTask<T, Args extends unknown[] = []>(
  task: TaskLike<T, Args>,
  options?: TaskSubscriptionOptions<T>,
): UseTaskResult<T, Args>
```

Returns `TaskState` plus stable imperative controls. The result object remains
referentially stable while the state and Task instance are unchanged.

### `TaskStateSource`

```typescript
type TaskStateSource<T> = {
  getState: () => TaskState<T>;
  subscribe: (listener: (state: TaskState<T>) => void) => () => void;
};
```

`getState()` must return the same snapshot object until state actually changes.
`subscribe()` must return an unsubscribe function.

### `TaskLike`

```typescript
type TaskLike<T, Args extends unknown[] = []> = TaskStateSource<T> & {
  run: (...args: Args) => Promise<T>;
  fulfill: (data: T) => T;
  detach: () => void;
  reset: () => void;
};
```

### `TaskSubscriptionOptions`

```typescript
type TaskSubscriptionOptions<T> = {
  getServerSnapshot?: () => TaskState<T>;
};
```

`getServerSnapshot` provides the snapshot used during server rendering and
hydration. It defaults to `task.getState`. Its server result must match the
initial client snapshot to avoid a hydration mismatch.

### `UseTaskResult`

```typescript
type UseTaskResult<T, Args extends unknown[] = []> = TaskState<T> & {
  run: (...args: Args) => Promise<T>;
  fulfill: (data: T) => T;
  detach: () => void;
  reset: () => void;
};
```

| Property | Type | Description |
| --- | --- | --- |
| `data` | `T \| undefined` | Latest successful value. |
| `error` | `Error \| undefined` | Latest execution error; detachment and aborts are excluded. |
| `isLoading` | `boolean` | `true` while `run` is in flight. |
| `isStale` | `boolean` | `true` until the first successful resolve or `fulfill()`, and after reset. |
| `run` | `(...args: Args) => Promise<T>` | Runs the task and mirrors `Task.run` behavior. |
| `fulfill` | `(data: T) => T` | Sets success state immediately. |
| `detach` | `() => void` | Detaches the active run without interrupting its execution. |
| `reset` | `() => void` | Restores initial stale idle state. |

## Practical Use Cases

### Example: Manual Fetch in UI

```typescript
function RefreshButton({ task }: { task: TaskLike<number> }) {
  const { data, isLoading, run } = useTask(task);
  return (
    <button
      disabled={isLoading}
      onClick={() => void run().catch(() => {})}
      type="button"
    >
      Total: {data ?? "-"}
    </button>
  );
}
```

### Example: Read-Only State Subscription

```typescript
function TaskStatus({ task }: { task: TaskStateSource<unknown> }) {
  const { isLoading, error } = useTaskState(task);
  if (isLoading) return <p>Loading...</p>;
  if (error) return <p>{error.message}</p>;
  return <p>Idle</p>;
}
```

### Example: Seed Data Then Refetch In Effects

```typescript
import { useEffect } from "react";

function Example({ task }: { task: TaskLike<{ id: string }> }) {
  const { fulfill, run, reset } = useTask(task);

  useEffect(() => {
    fulfill({ id: "local" });
    void run().catch(() => {});
    return () => {
      reset();
    };
  }, [fulfill, run, reset]);

  return null;
}
```

## Runtime Semantics

- Hooks use `useSyncExternalStore` for React 18+ subscription correctness.
- `useTaskState` requires only the read-only `TaskStateSource` contract.
- Hooks add no retry, cache, dedupe, or scheduling behavior.
- `run` rejection semantics exactly match `Task.run`.
- `run` always returns a promise, including for structural `TaskLike`
  implementations that throw synchronously. Callers must still handle that
  rejecting promise even when rendering the Task's `error` state.
- Task snapshots are shallowly frozen, and listener failures cannot alter Task
  transitions.
- Hook results and bound controls remain referentially stable until their Task
  or state snapshot changes.
- Switching the Task instance unsubscribes the old source and binds controls to
  the new one.
- Unmounting unsubscribes React but does not call `detach()` or `reset()`. This
  avoids changing shared Tasks on behalf of other consumers.
- Pass a stable `Task` instance to avoid losing state and resubscribing on every
  render. Use a module-level instance or create component-owned Tasks with
  `useMemo`/`useState`.
- A module-level singleton `Task` is shared state across all consumers.
