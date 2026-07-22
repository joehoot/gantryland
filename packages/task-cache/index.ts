import type { TaskFn, TaskOperator } from "@gantryland/task";

/** Primitive key supported by cache stores. */
export type CacheKey = string | number | symbol;

/** Static key or argument-based key resolver used by cache operators. */
export type CacheKeyResolver<Args extends unknown[] = []> =
  | CacheKey
  | ((...args: Args) => CacheKey);

/** Cached value and its last successful update time. */
export type CacheEntry<T> = {
  value: T;
  updatedAt: number;
};

/** Minimal storage contract used by cache operators. */
export type CacheStore = {
  get<T>(key: CacheKey): CacheEntry<T> | undefined;
  set<T>(key: CacheKey, entry: CacheEntry<T>): void;
  delete(key: CacheKey): void;
};

/** Options accepted by `cache()`. */
export type CacheOptions = {
  ttl?: number;
  dedupe?: boolean;
};

/** Options accepted by `staleWhileRevalidate()`. */
export type StaleWhileRevalidateOptions = CacheOptions & {
  ttl: number;
  staleTtl?: number;
  onRevalidateError?: (error: unknown, key: CacheKey) => unknown;
};

/** In-memory cache store backed by `Map`. */
export class MemoryCacheStore implements CacheStore {
  private readonly store = new Map<CacheKey, CacheEntry<unknown>>();

  /** Return the entry stored for a key. */
  get<T>(key: CacheKey): CacheEntry<T> | undefined {
    return this.store.get(key) as CacheEntry<T> | undefined;
  }

  /** Store or replace an entry for a key. */
  set<T>(key: CacheKey, entry: CacheEntry<T>): void {
    this.store.set(key, entry);
  }

  /** Delete the entry stored for a key. */
  delete(key: CacheKey): void {
    this.store.delete(key);
  }
}

type RevalidationErrorHandler = (error: unknown, key: CacheKey) => unknown;
type ResolvedCacheOptions = {
  ttl: number | undefined;
  dedupe: boolean;
};
type ResolvedStaleWhileRevalidateOptions = {
  ttl: number;
  staleTtl: number;
  dedupe: boolean;
  onRevalidateError: RevalidationErrorHandler | undefined;
};
type PendingMap = Map<CacheKey, Promise<unknown>>;
type ActiveWrite = {
  latestId: number;
  count: number;
};
type StoreCoordinator = {
  pending: PendingMap;
  writes: Map<CacheKey, ActiveWrite>;
};

const coordinatorByStore = new WeakMap<CacheStore, StoreCoordinator>();

const getCoordinator = (store: CacheStore): StoreCoordinator => {
  const existing = coordinatorByStore.get(store);
  if (existing) return existing;

  const coordinator: StoreCoordinator = {
    pending: new Map(),
    writes: new Map(),
  };
  coordinatorByStore.set(store, coordinator);
  return coordinator;
};

const toNonNegativeFiniteNumber = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
  return value;
};

const toDedupe = (value: unknown, name: string): boolean => {
  if (value === undefined) return true;
  if (typeof value !== "boolean") {
    throw new Error(`${name} must be a boolean`);
  }
  return value;
};

const toCacheKey = (value: unknown): CacheKey => {
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "symbol"
  ) {
    throw new Error("cache key must be a string, number, or symbol");
  }
  return value;
};

const resolveCacheOptions = (
  options: CacheOptions | undefined,
): ResolvedCacheOptions => {
  const raw = options as { ttl?: unknown; dedupe?: unknown } | null | undefined;
  return {
    ttl:
      raw?.ttl === undefined
        ? undefined
        : toNonNegativeFiniteNumber(raw.ttl, "cache ttl"),
    dedupe: toDedupe(raw?.dedupe, "cache dedupe"),
  };
};

const resolveStaleWhileRevalidateOptions = (
  options: StaleWhileRevalidateOptions | undefined,
): ResolvedStaleWhileRevalidateOptions => {
  const raw = options as
    | {
        ttl?: unknown;
        staleTtl?: unknown;
        dedupe?: unknown;
        onRevalidateError?: unknown;
      }
    | null
    | undefined;
  const onRevalidateError = raw?.onRevalidateError;
  if (
    onRevalidateError !== undefined &&
    typeof onRevalidateError !== "function"
  ) {
    throw new Error(
      "staleWhileRevalidate onRevalidateError must be a function",
    );
  }

  return {
    ttl: toNonNegativeFiniteNumber(raw?.ttl, "staleWhileRevalidate ttl"),
    staleTtl:
      raw?.staleTtl === undefined
        ? 0
        : toNonNegativeFiniteNumber(
            raw.staleTtl,
            "staleWhileRevalidate staleTtl",
          ),
    dedupe: toDedupe(raw?.dedupe, "staleWhileRevalidate dedupe"),
    onRevalidateError: onRevalidateError as
      | RevalidationErrorHandler
      | undefined,
  };
};

const createKeyResolver = <Args extends unknown[]>(
  key: CacheKeyResolver<Args>,
): ((args: Args) => CacheKey) => {
  if (typeof key !== "function") {
    const staticKey = toCacheKey(key);
    return () => staticKey;
  }
  return (args) => toCacheKey(key(...args));
};

const getAge = (entry: CacheEntry<unknown>, now: number): number =>
  Math.max(0, now - entry.updatedAt);

const isFresh = (
  entry: CacheEntry<unknown>,
  ttl: number | undefined,
  now: number,
): boolean => ttl === undefined || getAge(entry, now) <= ttl;

const isWithinStale = (
  entry: CacheEntry<unknown>,
  ttl: number,
  staleTtl: number,
  now: number,
): boolean => {
  const age = getAge(entry, now);
  return age > ttl && age - ttl <= staleTtl;
};

const setEntry = <T>(store: CacheStore, key: CacheKey, value: T): void => {
  store.set(key, { value, updatedAt: Date.now() });
};

const beginWrite = (coordinator: StoreCoordinator, key: CacheKey): number => {
  const activeWrite = coordinator.writes.get(key);
  if (!activeWrite) {
    coordinator.writes.set(key, { latestId: 1, count: 1 });
    return 1;
  }

  activeWrite.latestId += 1;
  activeWrite.count += 1;
  return activeWrite.latestId;
};

const isLatestWrite = (
  coordinator: StoreCoordinator,
  key: CacheKey,
  writeId: number,
): boolean => coordinator.writes.get(key)?.latestId === writeId;

const finishWrite = (coordinator: StoreCoordinator, key: CacheKey): void => {
  const activeWrite = coordinator.writes.get(key);
  if (!activeWrite || activeWrite.count === 1) {
    coordinator.writes.delete(key);
    return;
  }
  activeWrite.count -= 1;
};

const invoke = <T, Args extends unknown[]>(
  taskFn: TaskFn<T, Args>,
  args: Args,
): Promise<T> => Promise.resolve().then(() => taskFn(...args));

const reportAsyncError = (error: unknown): void => {
  queueMicrotask(() => {
    if (typeof globalThis.reportError === "function") {
      globalThis.reportError(error);
      return;
    }
    throw error;
  });
};

const resolveWithDedupe = <T, Args extends unknown[]>(
  key: CacheKey,
  store: CacheStore,
  taskFn: TaskFn<T, Args>,
  args: Args,
  dedupe: boolean,
): Promise<T> => {
  const coordinator = getCoordinator(store);
  if (dedupe) {
    const inFlight = coordinator.pending.get(key) as Promise<T> | undefined;
    if (inFlight) return inFlight;
  }

  const writeId = beginWrite(coordinator, key);
  const promise = invoke(taskFn, args)
    .then((value) => {
      if (isLatestWrite(coordinator, key, writeId)) {
        setEntry(store, key, value);
      }
      return value;
    })
    .finally(() => {
      if (coordinator.pending.get(key) === promise) {
        coordinator.pending.delete(key);
      }
      finishWrite(coordinator, key);
    });

  if (dedupe) coordinator.pending.set(key, promise);
  return promise;
};

const revalidateInBackground = <T, Args extends unknown[]>(
  key: CacheKey,
  store: CacheStore,
  taskFn: TaskFn<T, Args>,
  args: Args,
  options: ResolvedStaleWhileRevalidateOptions,
): void => {
  void resolveWithDedupe(key, store, taskFn, args, options.dedupe)
    .catch(async (error) => {
      await options.onRevalidateError?.(error, key);
    })
    .catch(reportAsyncError);
};

/** Cache successful results with optional TTL and in-flight deduplication. */
export const cache =
  <T, Args extends unknown[] = []>(
    key: CacheKeyResolver<Args>,
    store: CacheStore,
    options?: CacheOptions,
  ): TaskOperator<T, T, Args> =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> => {
    const getKey = createKeyResolver(key);
    const resolvedOptions = resolveCacheOptions(options);

    return async (...args: Args) => {
      const resolvedKey = getKey(args);
      const entry = store.get<T>(resolvedKey);
      if (entry && isFresh(entry, resolvedOptions.ttl, Date.now())) {
        return entry.value;
      }
      return resolveWithDedupe(
        resolvedKey,
        store,
        taskFn,
        args,
        resolvedOptions.dedupe,
      );
    };
  };

/**
 * Return values within a stale window and revalidate them in the background.
 * Entries outside the stale window block on a new successful result.
 */
export const staleWhileRevalidate =
  <T, Args extends unknown[] = []>(
    key: CacheKeyResolver<Args>,
    store: CacheStore,
    options: StaleWhileRevalidateOptions,
  ): TaskOperator<T, T, Args> =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> => {
    const getKey = createKeyResolver(key);
    const resolvedOptions = resolveStaleWhileRevalidateOptions(options);

    return async (...args: Args) => {
      const resolvedKey = getKey(args);
      const entry = store.get<T>(resolvedKey);
      const now = Date.now();
      if (entry && isFresh(entry, resolvedOptions.ttl, now)) {
        return entry.value;
      }

      if (
        entry &&
        isWithinStale(entry, resolvedOptions.ttl, resolvedOptions.staleTtl, now)
      ) {
        revalidateInBackground(
          resolvedKey,
          store,
          taskFn,
          args,
          resolvedOptions,
        );
        return entry.value;
      }

      return resolveWithDedupe(
        resolvedKey,
        store,
        taskFn,
        args,
        resolvedOptions.dedupe,
      );
    };
  };
