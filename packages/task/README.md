# @gantryland/task

Minimal async task primitive with reactive state and latest-run-wins behavior.

## Installation

```bash
npm install @gantryland/task
```

## Quick Start

```typescript
import { Task } from "@gantryland/task";

type User = { id: string; name: string };

const userTask = new Task<User, [string]>((id) =>
  fetch(`/api/users/${id}`).then((r) => r.json()),
);

await userTask.run("42");
```

## Exports

| Export | Kind | What it does |
| --- | --- | --- |
| `Task` | Class | Provides reactive async state with latest-run-wins behavior. |
| `TaskDetachedError` | Error class | Identifies a run detached from its underlying execution. |
| `TaskFn` | Type | Represents the async function signature used by `Task.run`. |
| `TaskState` | Type | Represents the task state snapshot shape. |
| `TaskOperator` | Type | Represents a function wrapper used by `task.pipe(...)`. |

## API Reference

### `Task`

```typescript
new Task<T, Args extends unknown[] = []>(fn: TaskFn<T, Args>)
```

| Member | Signature | Description |
| --- | --- | --- |
| `getState` | `() => TaskState<T>` | Returns the current state snapshot. |
| `subscribe` | `(listener: (state: TaskState<T>) => void) => () => void` | Subscribes to synchronous state updates and emits the current state immediately. |
| `run` | `(...args: Args) => Promise<T>` | Runs the task function and updates state. Rejects on failure or detachment. |
| `fulfill` | `(data: T) => T` | Sets success state immediately and returns `data`. |
| `detach` | `() => void` | Detaches the active run without interrupting its underlying execution. |
| `reset` | `() => void` | Resets to the initial stale idle state. |
| `pipe` | Overloaded `pipe(...operators)` returning a typed `Task` chain | Returns a new task composed from up to five operators. |

### `TaskFn`

```typescript
type TaskFn<T, Args extends unknown[] = []> = (...args: Args) => Promise<T>;
```

### `TaskOperator`

```typescript
type TaskOperator<In, Out, Args extends unknown[] = []> = (
  taskFn: TaskFn<In, Args>,
) => TaskFn<Out, Args>;
```

### `TaskState`

```typescript
type TaskState<T> = {
  data: T | undefined;
  error: Error | undefined;
  isLoading: boolean;
  isStale: boolean;
};
```

| Property | Meaning |
| --- | --- |
| `data` | Latest successful or fulfilled value. A failed, aborted, or detached run preserves it. |
| `error` | Latest execution failure. Starting a run clears it; aborts and detachment do not populate it. |
| `isLoading` | `true` while Task owns an active run. |
| `isStale` | `true` until the first success or `fulfill()`, and again after `reset()`. |

Snapshots are shallowly frozen. Their top-level fields cannot be reassigned, but
objects referenced by `data` or `error` are not recursively frozen.

### `TaskDetachedError`

```typescript
new TaskDetachedError(message?: string)
```

Rejects a run when Gantryland detaches it from its underlying execution. It is
distinct from an `AbortError` produced by application-controlled cancellation.

## Practical Use Cases

### Example: Load on Demand

```typescript
const searchTask = new Task<string[], [string]>((query) =>
  fetch(`/api/search?q=${encodeURIComponent(query)}`).then((r) => r.json()),
);

await searchTask.run("term");
```

### Example: Optimistic Local Fulfill

```typescript
const profileTask = new Task(async () => fetch("/api/profile").then((r) => r.json()));

profileTask.fulfill({ id: "42", name: "Local Name" });
```

### Example: Detach Superseded Work

```typescript
import { TaskDetachedError } from "@gantryland/task";

const reportTask = new Task(async (id: string) =>
  fetch(`/api/reports/${id}`).then((r) => r.json()),
);

const firstRun = reportTask.run("a");
const latestRun = reportTask.run("b");

try {
  await firstRun;
} catch (error) {
  if (!(error instanceof TaskDetachedError)) throw error;
}

await latestRun;
```

### Example: Application-Controlled Abort

Pass cancellation resources through ordinary task arguments when the
underlying operation needs to be interrupted:

```typescript
const downloadTask = new Task<Response, [string, AbortSignal]>(
  (url, signal) => fetch(url, { signal }),
);

const controller = new AbortController();
const run = downloadTask.run("/report.pdf", controller.signal);

controller.abort();

try {
  await run;
} catch (error) {
  if (!(error instanceof Error && error.name === "AbortError")) throw error;
}
```

### Example: Derive a Piped Task

```typescript
const baseTask = new Task(async (id: string) =>
  fetch(`/api/users/${id}`).then((r) => r.json()),
);

const hardenedTask = baseTask.pipe(
  (taskFn) => async (...args: [string]) => {
    const value = await taskFn(...args);
    return value;
  },
);
```

## Runtime Semantics

- Starting `run(...args)` clears `error`, sets `isLoading: true`, and preserves `isStale`.
- If a later `run` starts before an earlier one settles, the earlier run is detached.
- Detached runs reject with `TaskDetachedError` and do not write `error` to state.
- Detachment does not interrupt the underlying task function; its eventual outcome is ignored.
- An `AbortError` from the task function is treated as an application-controlled abort and does not write `error` to state.
- Failed runs keep previous `data`, normalize non-`Error` throws, and write `error`.
- `fulfill`, `detach`, and `reset` detach any active run.
- `getState` and `subscribe` expose shallowly frozen snapshots, not mutable internal state objects.
- Subscribers run synchronously from a stable snapshot of the listener set.
- Subscriber failures are reported asynchronously and never alter Task state or run results.
- `pipe` accepts up to five operators, never mutates the source, and returns an independent `Task`.
