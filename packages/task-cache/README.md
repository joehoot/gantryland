# @gantryland/task-cache

Task-function cache wrappers with TTL, stale-while-revalidate, and in-flight dedupe.

## Installation

```bash
npm install @gantryland/task @gantryland/task-cache
```

## Quick Start

```typescript
import { Task } from "@gantryland/task";
import { MemoryCacheStore, cache } from "@gantryland/task-cache";

const store = new MemoryCacheStore();
const usersTask = new Task(() => fetch("/api/users").then((r) => r.json())).pipe(
  cache("users", store, { ttl: 60_000 }),
);

await usersTask.run();
await usersTask.run();
```

## Exports

| Export | Kind | What it does |
| --- | --- | --- |
| `MemoryCacheStore` | Class | Provides an in-memory `CacheStore` backed by `Map`. |
| `cache` | Operator factory | Returns a TTL cache operator with optional in-flight dedupe. |
| `staleWhileRevalidate` | Operator factory | Returns an SWR operator with stale-window background refresh. |
| `CacheKey` | Type | Represents supported cache keys (`string | number | symbol`). |
| `CacheKeyResolver` | Type | Represents a static key or an argument-based key resolver. |
| `CacheEntry` | Type | Represents cached value data with `updatedAt` timestamp. |
| `CacheStore` | Type | Represents the minimal cache store contract (`get`, `set`, `delete`). |
| `CacheOptions` | Type | Represents options for `cache` (`ttl?`, `dedupe?`). |
| `StaleWhileRevalidateOptions` | Type | Represents timing, dedupe, and background-error options for `staleWhileRevalidate`. |

## API Reference

### `MemoryCacheStore`

Provides an in-memory `CacheStore` implementation backed by `Map`.

| Method | Signature | Description |
| --- | --- | --- |
| `get` | `<T>(key: CacheKey) => CacheEntry<T> \| undefined` | Returns cached entry for `key`, if present. |
| `set` | `<T>(key: CacheKey, entry: CacheEntry<T>) => void` | Stores or replaces entry for `key`. |
| `delete` | `(key: CacheKey) => void` | Removes entry for `key`. |

### `cache`

```typescript
cache<T, Args extends unknown[] = []>(
  key: CacheKeyResolver<Args>,
  store: CacheStore,
  options?: CacheOptions,
): TaskOperator<T, T, Args>
```

Returns an operator that serves fresh cache hits and executes the source on a
miss or expired entry. A key resolver receives the same arguments as the source
task function.

### `staleWhileRevalidate`

```typescript
staleWhileRevalidate<T, Args extends unknown[] = []>(
  key: CacheKeyResolver<Args>,
  store: CacheStore,
  options: StaleWhileRevalidateOptions,
): TaskOperator<T, T, Args>
```

Returns an operator that can return values within `staleTtl` while refreshing
them in the background.

### Types

```typescript
type CacheKey = string | number | symbol;

type CacheKeyResolver<Args extends unknown[] = []> =
  | CacheKey
  | ((...args: Args) => CacheKey);

type CacheEntry<T> = {
  value: T;
  updatedAt: number;
};

type CacheStore = {
  get<T>(key: CacheKey): CacheEntry<T> | undefined;
  set<T>(key: CacheKey, entry: CacheEntry<T>): void;
  delete(key: CacheKey): void;
};

type CacheOptions = {
  ttl?: number;
  dedupe?: boolean;
};

type StaleWhileRevalidateOptions = CacheOptions & {
  ttl: number;
  staleTtl?: number;
  onRevalidateError?: (error: unknown, key: CacheKey) => unknown;
};
```

## Practical Use Cases

### Example: TTL Cache for List Endpoints

```typescript
const store = new MemoryCacheStore();

const listUsers = new Task(() => fetch("/api/users").then((r) => r.json())).pipe(
  cache("users:list", store, { ttl: 30_000 }),
);
```

### Example: Cache Parameterized Tasks

```typescript
const getUser = new Task<User, [string]>((id) =>
  fetch(`/api/users/${id}`).then((r) => r.json()),
).pipe(cache((id: string) => `users:${id}`, store, { ttl: 30_000 }));

await getUser.run("42");
await getUser.run("84");
```

### Example: Stale-While-Revalidate for Dashboards

```typescript
const getStats = new Task(() => fetch("/api/stats").then((r) => r.json())).pipe(
  staleWhileRevalidate("stats", store, {
    ttl: 10_000,
    staleTtl: 50_000,
    onRevalidateError: (error) => {
      console.error("Stats refresh failed", error);
    },
  }),
);
```

### Example: Disable Dedupe for Independent Refreshes

```typescript
const getFeed = new Task(() => fetch("/api/feed").then((r) => r.json())).pipe(
  cache("feed", store, { ttl: 5_000, dedupe: false }),
);
```

## Runtime Semantics

- Static keys share one cache entry across every argument list. Key resolvers
  create independent entries from task arguments.
- `cache` returns the cached value when its entry is fresh; otherwise it
  executes and stores a successful result.
- An omitted `ttl` keeps `cache` entries fresh indefinitely. An omitted
  `staleTtl` gives `staleWhileRevalidate` no stale-serving window.
- `ttl` and `staleTtl` are inclusive, non-negative, finite millisecond windows.
- Options and static keys are validated when an operator is applied. Dynamic
  keys are validated when the returned task function runs.
- Fresh SWR hit returns immediately without background work.
- Stale-window SWR hit returns stale value and triggers background revalidation.
- Background revalidation errors do not reject the stale caller. Optional
  `onRevalidateError` observes them without changing that caller result. The
  hook is awaited in the background; hook failures are reported asynchronously.
- `dedupe` defaults to `true`; requests sharing a store and resolved key reuse
  the first in-flight execution and its arguments.
- With dedupe disabled, overlapping executions still resolve independently,
  but only the newest-started execution may update the cache. An older, slower
  result cannot overwrite it.
- Source failures and synchronous throws are never cached.
- Detaching a `Task` run does not interrupt its underlying cache execution or
  prevent a later successful cache write.
