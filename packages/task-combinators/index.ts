import type { TaskFn } from "@gantryland/task";

/** Options accepted by `retry()`. */
export type RetryOptions = {
  onRetry?: (err: unknown, attempt: number) => unknown;
};

/** Options accepted by `retryWhen()`. */
export type RetryWhenOptions = {
  maxAttempts?: number;
  delayMs?: (attempt: number, err: unknown) => number;
  onRetry?: (err: unknown, attempt: number) => unknown;
};

/** Options accepted by `backoff()`. */
export type BackoffOptions = {
  attempts: number;
  delayMs: number | ((attempt: number, err: unknown) => number);
  shouldRetry?: (err: unknown, attempt: number) => boolean | Promise<boolean>;
  onRetry?: (err: unknown, attempt: number) => unknown;
};

/** Options accepted by `debounce()`. */
export type DebounceOptions = {
  waitMs: number;
};

/** Options accepted by `throttle()`. */
export type ThrottleOptions = {
  windowMs: number;
};

/** Options accepted by `queue()`. */
export type QueueOptions = {
  concurrency?: number;
};

/** Error returned when execution exceeds a timeout deadline. */
export class TimeoutError extends Error {
  constructor(message = "Timeout") {
    super(message);
    this.name = "TimeoutError";
  }
}

type SideEffect<T> = (value: T) => unknown;
type PendingDebounceRun<T, Args extends unknown[]> = {
  args: Args;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
};
type QueueEntry = {
  start: () => void;
};

const MAX_TIMER_DELAY_MS = 2_147_483_647;

const hasErrorName = (err: unknown, name: string): boolean =>
  typeof err === "object" &&
  err !== null &&
  "name" in err &&
  (err as { name?: unknown }).name === name;

const isAbortError = (err: unknown): boolean => hasErrorName(err, "AbortError");

const isTaskDetachedError = (err: unknown): boolean =>
  hasErrorName(err, "TaskDetachedError");

const isTaskControlError = (err: unknown): boolean =>
  isAbortError(err) || isTaskDetachedError(err);

const toError = (err: unknown): Error => {
  if (err instanceof Error) return err;

  const message =
    typeof err === "object" && err !== null && "message" in err
      ? String((err as { message?: unknown }).message)
      : String(err);
  const error = new Error(message);
  if (isAbortError(err)) error.name = "AbortError";
  return error;
};

const invoke = <T, Args extends unknown[]>(
  taskFn: TaskFn<T, Args>,
  args: Args,
): Promise<T> => Promise.resolve().then(() => taskFn(...args));

const createAbortError = (): Error => {
  if (typeof DOMException !== "undefined") {
    return new DOMException("Aborted", "AbortError");
  }
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const toNonNegativeFiniteInteger = (value: unknown, name: string): number => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isInteger(value)
  ) {
    throw new Error(`${name} must be a non-negative finite integer`);
  }
  return value;
};

const toPositiveFiniteInteger = (value: unknown, name: string): number => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value <= 0 ||
    !Number.isInteger(value)
  ) {
    throw new Error(`${name} must be a positive finite integer`);
  }
  return value;
};

const toNonNegativeFiniteDelay = (value: unknown, name: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number`);
  }
  return value;
};

const toTimerDelay = (value: unknown, name: string): number => {
  const delay = toNonNegativeFiniteDelay(value, name);
  if (delay > MAX_TIMER_DELAY_MS) {
    throw new Error(`${name} must not exceed ${MAX_TIMER_DELAY_MS}`);
  }
  return delay;
};

/** Transform a successful value while preserving arguments and failures. */
export const map =
  <T, U, Args extends unknown[] = []>(fn: (data: T) => U) =>
  (taskFn: TaskFn<T, Args>): TaskFn<U, Args> =>
  (...args: Args) =>
    invoke(taskFn, args).then(fn);

/** Chain a successful value into a sync or async step. */
export const flatMap =
  <T, U, Args extends unknown[] = []>(fn: (data: T) => U | PromiseLike<U>) =>
  (taskFn: TaskFn<T, Args>): TaskFn<U, Args> =>
  (...args: Args) =>
    invoke(taskFn, args).then(fn);

/** Await a success-side effect and return the value unchanged. */
export const tap =
  <T, Args extends unknown[] = []>(fn: SideEffect<T>) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
  async (...args: Args) => {
    const data = await invoke(taskFn, args);
    await fn(data);
    return data;
  };

/** Await an ordinary-error side effect and rethrow the failure. */
export const tapError =
  <T, Args extends unknown[] = []>(fn: SideEffect<unknown>) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
  async (...args: Args) => {
    try {
      return await invoke(taskFn, args);
    } catch (err) {
      if (isTaskControlError(err)) throw err;
      await fn(err);
      throw toError(err);
    }
  };

/** Await an `AbortError` side effect and rethrow the abort. */
export const tapAbort =
  <T, Args extends unknown[] = []>(fn: SideEffect<unknown>) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
  async (...args: Args) => {
    try {
      return await invoke(taskFn, args);
    } catch (err) {
      if (isAbortError(err)) {
        await fn(err);
        throw err;
      }
      if (isTaskDetachedError(err)) throw err;
      throw toError(err);
    }
  };

/** Transform an ordinary failure into a new error. */
export const mapError =
  <T, Args extends unknown[] = []>(fn: (error: unknown) => Error) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
  async (...args: Args) => {
    try {
      return await invoke(taskFn, args);
    } catch (err) {
      if (isTaskControlError(err)) throw err;
      throw fn(err);
    }
  };

/** Recover from an ordinary failure with a lazy sync or async fallback. */
export const catchError =
  <T, Args extends unknown[] = []>(
    fallback: (err: unknown) => T | PromiseLike<T>,
  ) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
  async (...args: Args) => {
    try {
      return await invoke(taskFn, args);
    } catch (err) {
      if (isTaskControlError(err)) throw err;
      return await fallback(err);
    }
  };

/** Recover from an ordinary failure with a static value. */
export const catchErrorValue =
  <T, Args extends unknown[] = []>(fallback: T) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
    catchError<T, Args>(() => fallback)(taskFn);

/** Retry ordinary failures while `shouldRetry` resolves to `true`. */
export const retryWhen =
  <T, Args extends unknown[] = []>(
    shouldRetry: (err: unknown, attempt: number) => boolean | Promise<boolean>,
    options: RetryWhenOptions = {},
  ) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> => {
    const maxAttempts =
      options.maxAttempts === undefined
        ? Number.POSITIVE_INFINITY
        : toNonNegativeFiniteInteger(
            options.maxAttempts,
            "retryWhen maxAttempts",
          );

    return async (...args: Args) => {
      let attempt = 0;

      while (true) {
        try {
          return await invoke(taskFn, args);
        } catch (err) {
          if (isTaskControlError(err)) throw err;
          attempt += 1;
          if (attempt > maxAttempts) throw toError(err);
          if (!(await shouldRetry(err, attempt))) throw toError(err);
          await options.onRetry?.(err, attempt);
          const delay = toTimerDelay(
            options.delayMs?.(attempt, err) ?? 0,
            "retryWhen delayMs",
          );
          if (delay > 0) await sleep(delay);
        }
      }
    };
  };

/** Retry ordinary failures a fixed number of times. */
export const retry =
  <T, Args extends unknown[] = []>(
    attempts: number,
    options: RetryOptions = {},
  ) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
    retryWhen<T, Args>(() => true, {
      maxAttempts: toNonNegativeFiniteInteger(attempts, "retry attempts"),
      onRetry: options.onRetry,
    })(taskFn);

/** Retry ordinary failures with a fixed or computed delay. */
export const backoff =
  <T, Args extends unknown[] = []>(options: BackoffOptions) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
    retryWhen<T, Args>(
      (err, attempt) =>
        options.shouldRetry ? options.shouldRetry(err, attempt) : true,
      {
        maxAttempts: toNonNegativeFiniteInteger(
          options.attempts,
          "backoff attempts",
        ),
        delayMs: (attempt, err) =>
          toTimerDelay(
            typeof options.delayMs === "function"
              ? options.delayMs(attempt, err)
              : options.delayMs,
            "backoff delayMs",
          ),
        onRetry: options.onRetry,
      },
    )(taskFn);

/**
 * Reject with `TimeoutError` if execution exceeds `ms`.
 * This controls the returned promise boundary and does not abort transport.
 */
export const timeout =
  <T, Args extends unknown[] = []>(ms: number) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> => {
    const delayMs = toTimerDelay(ms, "timeout ms");
    return (...args: Args) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new TimeoutError());
        }, delayMs);

        void invoke(taskFn, args)
          .then(resolve)
          .catch((err) => {
            reject(isTaskControlError(err) ? err : toError(err));
          })
          .finally(() => {
            clearTimeout(timer);
          });
      });
  };

/** Run fallback only on timeout. Other failures are rethrown. */
export const timeoutWith =
  <T, Args extends unknown[] = []>(ms: number, fallback: TaskFn<T, Args>) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> =>
  (...args: Args) =>
    timeout<T, Args>(ms)(taskFn)(...args).catch((err) => {
      if (isTaskControlError(err)) throw err;
      if (err instanceof TimeoutError) return invoke(fallback, args);
      throw toError(err);
    });

/** Run task functions in parallel and return results as a tuple. */
export const zip =
  <T extends unknown[], Args extends unknown[] = []>(
    ...taskFns: { [K in keyof T]: TaskFn<T[K], Args> }
  ): TaskFn<T, Args> =>
  (...args: Args) =>
    Promise.all(taskFns.map((fn) => invoke(fn, args))) as Promise<T>;

/** Settle with the first task function to settle. Losers keep running. */
export function race<T extends unknown[], Args extends unknown[] = []>(
  ...taskFns: { [K in keyof T]: TaskFn<T[K], Args> }
): TaskFn<T[number], Args>;
export function race<Args extends unknown[]>(
  ...taskFns: TaskFn<unknown, Args>[]
): TaskFn<unknown, Args> {
  return (...args: Args) => Promise.race(taskFns.map((fn) => invoke(fn, args)));
}

/** Run task functions sequentially and return results as a tuple. */
export const sequence =
  <T extends unknown[], Args extends unknown[] = []>(
    ...taskFns: { [K in keyof T]: TaskFn<T[K], Args> }
  ): TaskFn<T, Args> =>
  async (...args: Args) => {
    const results: unknown[] = [];
    for (const fn of taskFns) {
      results.push(await invoke(fn, args));
    }
    return results as T;
  };

/**
 * Debounce pending calls so only the latest executes after the wait window.
 * Superseded pending callers reject with `AbortError`; started work continues.
 */
export const debounce =
  <T, Args extends unknown[] = []>(options: DebounceOptions) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> => {
    const waitMs = toTimerDelay(options.waitMs, "debounce waitMs");
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pending: PendingDebounceRun<T, Args> | null = null;

    return (...args: Args) => {
      if (timer !== null) clearTimeout(timer);
      pending?.reject(createAbortError());
      pending = null;

      return new Promise<T>((resolve, reject) => {
        pending = { args, resolve, reject };

        timer = setTimeout(() => {
          const run = pending;
          if (!run) return;

          pending = null;
          timer = null;

          void invoke(taskFn, run.args).then(run.resolve).catch(run.reject);
        }, waitMs);
      });
    };
  };

/**
 * Reuse the first in-window in-flight execution.
 * Settled executions are not cached for the remainder of the window.
 */
export const throttle =
  <T, Args extends unknown[] = []>(options: ThrottleOptions) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> => {
    const windowMs = toNonNegativeFiniteDelay(
      options.windowMs,
      "throttle windowMs",
    );
    let lastRun = 0;
    let inFlight: Promise<T> | null = null;

    return (...args: Args) => {
      const now = Date.now();
      if (inFlight && now - lastRun < windowMs) return inFlight;

      lastRun = now;
      const run = invoke(taskFn, args).finally(() => {
        if (inFlight === run) inFlight = null;
      });
      inFlight = run;
      return run;
    };
  };

/** Queue executions with configurable concurrency (default `1`). */
export const queue =
  <T, Args extends unknown[] = []>(options: QueueOptions = {}) =>
  (taskFn: TaskFn<T, Args>): TaskFn<T, Args> => {
    const concurrency = toPositiveFiniteInteger(
      options.concurrency ?? 1,
      "queue concurrency",
    );
    const pending: QueueEntry[] = [];
    let active = 0;

    const runNext = () => {
      if (active >= concurrency) return;
      const next = pending.shift();
      if (!next) return;
      next.start();
    };

    return (...args: Args) =>
      new Promise<T>((resolve, reject) => {
        pending.push({
          start: () => {
            active += 1;
            void invoke(taskFn, args)
              .then(resolve)
              .catch(reject)
              .finally(() => {
                active -= 1;
                runNext();
              });
          },
        });
        runNext();
      });
  };
