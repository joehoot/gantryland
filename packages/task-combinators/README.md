# @gantryland/task-combinators

Composable operators for `Task.pipe(...)` pipelines.

All combinators preserve plain async signatures: `(...args) => Promise<T>`.

## Installation

```bash
npm install @gantryland/task @gantryland/task-combinators
```

## Quick Start

```typescript
import { Task } from "@gantryland/task";
import { map, retry, timeout } from "@gantryland/task-combinators";

type User = { id: string; active: boolean };

const usersTask = new Task<User[]>(() =>
  fetch("/api/users").then((r) => r.json()),
).pipe(
  map((users) => users.filter((u) => u.active)),
  retry(2),
  timeout(5_000),
);

await usersTask.run();
```

## Exports

| Export | Kind | What it does |
| --- | --- | --- |
| `TimeoutError` | Error class | Timeout failure type used by `timeout`. |
| `map` | Value transform | Maps successful values. |
| `flatMap` | Async transform | Chains async transforms from successful values. |
| `tap` | Side effect | Awaits side effects on success and returns original value. |
| `tapError` | Error side effect | Awaits side effects for ordinary errors, then rethrows. |
| `tapAbort` | Abort side effect | Awaits side effects only for `AbortError`, then rethrows. |
| `mapError` | Error transform | Maps ordinary errors to a new `Error`. |
| `catchError` | Recovery | Lazily recovers from ordinary failures with a sync or async function. |
| `catchErrorValue` | Recovery | Recovers from ordinary failures with an explicit static value. |
| `retry` | Retry policy | Retries ordinary failures for a fixed retry count. |
| `retryWhen` | Retry policy | Retries while a predicate allows it. |
| `backoff` | Retry policy | Retries with fixed or computed delay strategy. |
| `timeout` | Timeout policy | Rejects with `TimeoutError` after the configured deadline. |
| `timeoutWith` | Timeout fallback | Runs fallback only on timeout failures. |
| `zip` | Coordination | Runs task functions in parallel and resolves tuple results. |
| `race` | Coordination | Settles with the first result or error. |
| `sequence` | Coordination | Runs task functions sequentially and resolves tuple results. |
| `debounce` | Scheduling | Runs only the latest call in a debounce window. |
| `throttle` | Scheduling | Reuses first in-window in-flight promise. |
| `queue` | Scheduling | Limits concurrent executions with optional concurrency. |
| `RetryOptions` | Type | Options accepted by `retry`. |
| `RetryWhenOptions` | Type | Options accepted by `retryWhen`. |
| `BackoffOptions` | Type | Options accepted by `backoff`. |
| `DebounceOptions` | Type | Options accepted by `debounce`. |
| `ThrottleOptions` | Type | Options accepted by `throttle`. |
| `QueueOptions` | Type | Options accepted by `queue`. |

## API Reference

`TaskFn<T, Args>` represents `(...args: Args) => Promise<T>`.

These combinators are designed to plug into `Task.pipe(...)`.

### Core Composition

| Export | Signature | Description |
| --- | --- | --- |
| `map` | `map(fn)` | Maps successful values. |
| `flatMap` | `flatMap(fn)` | Chains sync or async value transforms. |
| `tap` | `tap(fn)` | Awaits success side effects and returns original value. |

### Error Handling

| Export | Signature | Description |
| --- | --- | --- |
| `tapError` | `tapError(fn)` | Awaits side effects for ordinary errors, then rethrows. |
| `tapAbort` | `tapAbort(fn)` | Awaits side effects for `AbortError`, then rethrows. |
| `mapError` | `mapError(fn)` | Maps ordinary errors to a new `Error`. |
| `catchError` | `catchError(fn)` | Lazily recovers with a sync or async function. |
| `catchErrorValue` | `catchErrorValue(value)` | Recovers with an explicit static value, including a function value. |

An ordinary error is any failure other than `AbortError` or
`TaskDetachedError`. Those two control-flow failures always pass through error
mapping, recovery, and retry operators unchanged.

`catchError` accepts only a lazy recovery function. Use `catchErrorValue` for a
static value; the separate API keeps function-valued task results unambiguous.

### Retry And Timeouts

| Export | Signature | Description |
| --- | --- | --- |
| `retry` | `retry(attempts, options?)` | Retries ordinary errors; `attempts` is retry count. |
| `retryWhen` | `retryWhen(shouldRetry, options?)` | Retries while predicate returns true. |
| `backoff` | `backoff(options)` | Retry helper using fixed or computed delay. |
| `timeout` | `timeout(ms)` | Rejects with `TimeoutError` after `ms`. |
| `timeoutWith` | `timeoutWith(ms, fallback)` | Uses fallback only when timeout occurs. |
| `TimeoutError` | `new TimeoutError(message?)` | Error type thrown by `timeout`. |

`retry` options (`RetryOptions`):

```typescript
{ onRetry?: (err: unknown, attempt: number) => unknown }
```

`attempts` must be a non-negative finite integer and means retry count, not
total executions. `onRetry` is awaited before the next execution.

`retryWhen` options (`RetryWhenOptions`):

```typescript
{
  maxAttempts?: number;
  delayMs?: (attempt: number, err: unknown) => number;
  onRetry?: (err: unknown, attempt: number) => unknown;
}
```

- `maxAttempts` is retry count and must be a non-negative finite integer when provided.
- `delayMs` return values must be between `0` and `2_147_483_647`.
- `shouldRetry` and `onRetry` may be async and are awaited.

`backoff` options (`BackoffOptions`):

```typescript
{
  attempts: number;
  delayMs: number | ((attempt: number, err: unknown) => number);
  shouldRetry?: (err: unknown, attempt: number) => boolean | Promise<boolean>;
  onRetry?: (err: unknown, attempt: number) => unknown;
}
```

- `attempts` must be a non-negative finite integer.
- `delayMs` values must be between `0` and `2_147_483_647`.
- `backoff` supplies a delay strategy; it does not imply exponential backoff.
- `shouldRetry` and `onRetry` may be async and are awaited.

`timeout` constraints:

- `ms` must be between `0` and `2_147_483_647`.

### Coordination And Scheduling

| Export | Signature | Description |
| --- | --- | --- |
| `zip` | `zip(...taskFns)` | Runs task functions in parallel and resolves tuple results. |
| `race` | `race(...taskFns)` | Settles with first result or error. |
| `sequence` | `sequence(...taskFns)` | Runs task functions sequentially and resolves tuple results. |
| `debounce` | `debounce({ waitMs })` | Runs only the latest call in a debounce window. |
| `throttle` | `throttle({ windowMs })` | Reuses first in-window in-flight promise. |
| `queue` | `queue({ concurrency? })` | Limits concurrent executions, default `1`. |

`zip` starts all functions in parallel and preserves input order. If one fails,
its siblings continue running. `race` also leaves losing executions running.
`sequence` stops when an execution fails. Calling `race()` without functions
follows native `Promise.race([])` behavior and remains pending.

`debounce` and `throttle` constraints:

- `waitMs` must be between `0` and `2_147_483_647`.
- `windowMs` must be a non-negative finite number.

`queue` concurrency must be a positive finite integer.

`debounce` cancels only pending calls; work that has already started continues.
`throttle` is specifically in-flight coalescing: calls reuse the active promise
only while it is inside `windowMs`. A settled execution is not cached for the
rest of the window, and calls outside the window may overlap earlier work.

## Practical Use Cases

### Example: Harden a Network Request

```typescript
import { Task } from "@gantryland/task";
import { retry, timeout } from "@gantryland/task-combinators";

const getUsers = new Task(() => fetch("/api/users").then((r) => r.json())).pipe(
  retry(2),
  timeout(4_000),
);
```

### Example: Recover Lazily Or With A Value

```typescript
import {
  catchError,
  catchErrorValue,
} from "@gantryland/task-combinators";

const recoverFromError = catchError<string>((error) =>
  error instanceof Error ? `fallback: ${error.message}` : "fallback",
);

const useStaticFallback = catchErrorValue("fallback");
```

### Example: Debounced Search

```typescript
import { debounce } from "@gantryland/task-combinators";

const searchUsers = debounce<{ id: string }[], [string]>({ waitMs: 250 })(
  (q) => fetch(`/api/users?q=${encodeURIComponent(q)}`).then((r) => r.json()),
);
```

### Example: Controlled Background Work

```typescript
import { queue } from "@gantryland/task-combinators";

const syncItem = queue<void, [string]>({ concurrency: 2 })(async (id) => {
  await fetch(`/api/sync/${id}`, { method: "POST" });
});
```

## Runtime Semantics

- `AbortError` and `TaskDetachedError` are control flow and are never mapped,
  recovered, or retried.
- Every returned task function preserves a promise boundary, including when an
  input function throws synchronously.
- `timeout` controls only the wrapper promise boundary and does not abort
  transport.
- `timeoutWith` runs fallback only for timeout failures.
- `retry` and `retryWhen` normalize terminal non-`Error` failures.
- Success, error, abort, and retry side-effect hooks are awaited.
- `debounce`, `throttle`, and `queue` are promise-level schedulers.
- For `throttle`, in-window calls reuse the active in-flight promise and do not
  apply newer args.
