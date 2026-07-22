import { describe, expect, it, vi } from "vitest";
import { Task, TaskDetachedError } from "../../task/index";
import {
  TimeoutError,
  backoff,
  catchError,
  catchErrorValue,
  debounce,
  flatMap,
  map,
  mapError,
  queue,
  race,
  retry,
  retryWhen,
  sequence,
  tap,
  tapAbort,
  tapError,
  throttle,
  timeout,
  timeoutWith,
  zip,
} from "../index";

const createDeferred = <T>() => {
  let resolve: (value: T) => void = (_value) => {
    throw new Error("Deferred resolve before initialization");
  };
  let reject: (reason?: unknown) => void = (_reason) => {
    throw new Error("Deferred reject before initialization");
  };
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const createAbortError = () =>
  Object.assign(new Error("Aborted"), { name: "AbortError" });

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("task-combinators", () => {
  it("operators compose through Task.pipe", async () => {
    const baseTask = new Task<number, [number]>(async (value) => value);
    const task = baseTask.pipe(
      map<number, number, [number]>((value) => value + 1),
      map<number, number, [number]>((value) => value * 3),
    );

    await expect(task.run(2)).resolves.toBe(9);
  });

  it("map transforms resolved data", async () => {
    const taskFn = map((value: number) => value * 2)(async () => 2);
    await expect(taskFn()).resolves.toBe(4);
  });

  it("operators preserve a promise boundary for synchronous throws", async () => {
    const syncError = new Error("sync boom");
    const throwing = () => {
      throw syncError;
    };
    const taskFns: Array<() => Promise<unknown>> = [
      map((value: unknown) => value)(throwing),
      flatMap((value: unknown) => Promise.resolve(value))(throwing),
      tap(() => {})(throwing),
      tapError(() => {})(throwing),
      tapAbort(() => {})(throwing),
      mapError(() => new Error("mapped"))(throwing),
      zip(throwing),
      race(throwing),
    ];

    for (const taskFn of taskFns) {
      const promise = taskFn();
      expect(promise).toBeInstanceOf(Promise);
      await expect(promise).rejects.toBeInstanceOf(Error);
    }
  });

  it("flatMap chains async work", async () => {
    const taskFn = flatMap((value: string) =>
      Promise.resolve(value.toUpperCase()),
    )(async () => "ok");
    await expect(taskFn()).resolves.toBe("OK");
  });

  it("tap runs side effects and returns original data", async () => {
    const values: number[] = [];
    const taskFn = tap((value: number) => values.push(value))(async () => 3);
    await expect(taskFn()).resolves.toBe(3);
    expect(values).toEqual([3]);
  });

  it("tap awaits async side effects", async () => {
    const sideEffect = createDeferred<void>();
    let completed = false;
    const taskFn = tap(async () => {
      await sideEffect.promise;
      completed = true;
    })(async () => 3);

    const promise = taskFn();
    await flushMicrotasks();
    expect(completed).toBe(false);

    sideEffect.resolve();
    await expect(promise).resolves.toBe(3);
    expect(completed).toBe(true);
  });

  it("tapError runs on ordinary errors and rethrows", async () => {
    const errors: unknown[] = [];
    const err = new Error("boom");
    const taskFn = tapError((error) => errors.push(error))(async () => {
      throw err;
    });

    await expect(taskFn()).rejects.toBe(err);
    expect(errors).toEqual([err]);
  });

  it("tapError awaits async side effects", async () => {
    const sideEffect = createDeferred<void>();
    const error = new Error("boom");
    let completed = false;
    const taskFn = tapError(async () => {
      await sideEffect.promise;
      completed = true;
    })(async () => {
      throw error;
    });

    const promise = taskFn();
    await flushMicrotasks();
    expect(completed).toBe(false);

    sideEffect.resolve();
    await expect(promise).rejects.toBe(error);
    expect(completed).toBe(true);
  });

  it("tapError normalizes non-Error throws", async () => {
    const taskFn = tapError(() => {})(async () => {
      throw "boom";
    });

    await expect(taskFn()).rejects.toMatchObject({ message: "boom" });
  });

  it("tapAbort runs only on AbortError", async () => {
    const errors: unknown[] = [];
    const taskFn = tapAbort((error) => errors.push(error))(async () => {
      throw createAbortError();
    });

    await expect(taskFn()).rejects.toMatchObject({ name: "AbortError" });
    expect(errors).toHaveLength(1);
  });

  it("tapAbort does not run on non-AbortError", async () => {
    const onAbort = vi.fn();
    const taskFn = tapAbort(onAbort)(async () => {
      throw new Error("boom");
    });

    await expect(taskFn()).rejects.toThrow("boom");
    expect(onAbort).not.toHaveBeenCalled();
  });

  it("mapError transforms ordinary errors", async () => {
    const taskFn = mapError(() => new Error("wrapped"))(async () => {
      throw new Error("boom");
    });

    await expect(taskFn()).rejects.toMatchObject({ message: "wrapped" });
  });

  it("mapError passes AbortError through", async () => {
    const taskFn = mapError(() => new Error("wrapped"))(async () => {
      throw createAbortError();
    });

    await expect(taskFn()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("catchError returns fallback", async () => {
    const taskFn = catchError((err) => `fallback:${(err as Error).message}`)(
      async () => {
        throw new Error("boom");
      },
    );

    await expect(taskFn()).resolves.toBe("fallback:boom");
  });

  it("catchError supports async fallback", async () => {
    const taskFn = catchError(async () => "fallback")(async () => {
      throw new Error("boom");
    });

    await expect(taskFn()).resolves.toBe("fallback");
  });

  it("catchErrorValue supports function-valued results", async () => {
    const fallback = () => "function result";
    const taskFn = catchErrorValue(fallback)(async () => {
      throw new Error("boom");
    });

    await expect(taskFn()).resolves.toBe(fallback);
  });

  it("catchError does not swallow AbortError", async () => {
    const taskFn = catchError(() => "fallback")(async () => {
      throw createAbortError();
    });

    await expect(taskFn()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("error policies pass TaskDetachedError through", async () => {
    const detachedError = new TaskDetachedError();
    const taskFn = vi.fn(async () => {
      throw detachedError;
    });
    const onError = vi.fn();
    const mapFailure = vi.fn(() => new Error("mapped"));
    const recover = vi.fn(() => "fallback");

    await expect(tapError(onError)(taskFn)()).rejects.toBe(detachedError);
    await expect(mapError(mapFailure)(taskFn)()).rejects.toBe(detachedError);
    await expect(catchError(recover)(taskFn)()).rejects.toBe(detachedError);
    await expect(retry(2)(taskFn)()).rejects.toBe(detachedError);

    expect(onError).not.toHaveBeenCalled();
    expect(mapFailure).not.toHaveBeenCalled();
    expect(recover).not.toHaveBeenCalled();
    expect(taskFn).toHaveBeenCalledTimes(4);
  });

  it("retry retries failures and succeeds", async () => {
    let attempts = 0;
    const taskFn = retry(2)(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("fail");
      return "ok";
    });

    await expect(taskFn()).resolves.toBe("ok");
    expect(attempts).toBe(3);
  });

  it("retry calls onRetry for actual retries only", async () => {
    const onRetry = vi.fn();
    const taskFn = retry(1, { onRetry })(async () => {
      throw new Error("boom");
    });

    await expect(taskFn()).rejects.toThrow("boom");
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("retry awaits onRetry before the next execution", async () => {
    const retryReady = createDeferred<void>();
    let attempts = 0;
    const taskFn = retry(1, {
      onRetry: async () => {
        await retryReady.promise;
      },
    })(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("boom");
      return "ok";
    });

    const promise = taskFn();
    await flushMicrotasks();
    expect(attempts).toBe(1);

    retryReady.resolve();
    await expect(promise).resolves.toBe("ok");
    expect(attempts).toBe(2);
  });

  it("retry rejects negative attempts", () => {
    expect(() => retry(-5)(async () => "ok")).toThrow(
      "retry attempts must be a non-negative finite integer",
    );
  });

  it("retry rejects NaN attempts", () => {
    expect(() => retry(Number.NaN)(async () => "ok")).toThrow(
      "retry attempts must be a non-negative finite integer",
    );
  });

  it("retry rejects infinite attempts", () => {
    expect(() => retry(Number.POSITIVE_INFINITY)(async () => "ok")).toThrow(
      "retry attempts must be a non-negative finite integer",
    );
  });

  it("retry normalizes non-Error terminal throw", async () => {
    const taskFn = retry(0)(async () => {
      throw "boom";
    });

    await expect(taskFn()).rejects.toMatchObject({ message: "boom" });
  });

  it("retry preserves message from object-shaped failures", async () => {
    const taskFn = retry(0)(async () => {
      throw { message: "object boom" };
    });

    await expect(taskFn()).rejects.toMatchObject({ message: "object boom" });
  });

  it("timeout resolves before deadline", async () => {
    vi.useFakeTimers();
    const taskFn = timeout(20)(async () => "ok");
    const promise = taskFn();
    await vi.advanceTimersByTimeAsync(5);
    await expect(promise).resolves.toBe("ok");
    vi.useRealTimers();
  });

  it("timeout rejects with TimeoutError", async () => {
    vi.useFakeTimers();
    const taskFn = timeout(20)(async () => new Promise(() => {}));
    const promise = taskFn();
    const rejection = expect(promise).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(20);
    await rejection;
    vi.useRealTimers();
  });

  it("timeout rejects negative ms", () => {
    expect(() => timeout(-1)(async () => "ok")).toThrow(
      "timeout ms must be a non-negative finite number",
    );
  });

  it("timeout rejects NaN ms", () => {
    expect(() => timeout(Number.NaN)(async () => "ok")).toThrow(
      "timeout ms must be a non-negative finite number",
    );
  });

  it("timeout rejects infinite ms", () => {
    expect(() => timeout(Number.POSITIVE_INFINITY)(async () => "ok")).toThrow(
      "timeout ms must be a non-negative finite number",
    );
  });

  it("timeout rejects delays beyond the runtime timer limit", () => {
    expect(() => timeout(2_147_483_648)(async () => "ok")).toThrow(
      "timeout ms must not exceed 2147483647",
    );
  });

  it("timeout normalizes non-Error throws", async () => {
    const taskFn = timeout(20)(async () => {
      throw "boom";
    });

    await expect(taskFn()).rejects.toMatchObject({ message: "boom" });
  });

  it("timeout handles synchronous throws", async () => {
    const taskFn = timeout(20)(() => {
      throw new Error("sync boom");
    });

    await expect(taskFn()).rejects.toThrow("sync boom");
  });

  it("timeout passes AbortError through", async () => {
    const taskFn = timeout(20)(async () => {
      throw createAbortError();
    });

    await expect(taskFn()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("timeout passes TaskDetachedError through", async () => {
    const detachedError = new TaskDetachedError();
    const taskFn = timeout(20)(async () => {
      throw detachedError;
    });

    await expect(taskFn()).rejects.toBe(detachedError);
  });

  it("timeout does not cancel underlying operation", async () => {
    vi.useFakeTimers();
    const deferred = createDeferred<string>();
    const taskFn = timeout(10)(() => deferred.promise);
    const promise = taskFn();

    const rejection = expect(promise).rejects.toBeInstanceOf(TimeoutError);
    await vi.advanceTimersByTimeAsync(10);
    await rejection;

    deferred.resolve("late");
    await deferred.promise;
    vi.useRealTimers();
  });

  it("timeoutWith runs fallback only on timeout", async () => {
    vi.useFakeTimers();
    const taskFn = timeoutWith(
      10,
      async () => "fallback",
    )(async () => new Promise(() => {}));

    const promise = taskFn();
    await vi.advanceTimersByTimeAsync(10);
    await expect(promise).resolves.toBe("fallback");
    vi.useRealTimers();
  });

  it("timeoutWith rethrows non-timeout errors", async () => {
    const taskFn = timeoutWith(
      10,
      async () => "fallback",
    )(async () => {
      throw new Error("boom");
    });

    await expect(taskFn()).rejects.toThrow("boom");
  });

  it("zip runs in parallel and preserves order", async () => {
    const taskFn = zip(
      async () => 1,
      async () => "two",
      async () => true,
    );

    await expect(taskFn()).resolves.toEqual([1, "two", true]);
  });

  it("race settles with first settled task", async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const taskFn = race(
      () => first.promise,
      () => second.promise,
    );

    const promise = taskFn();
    second.resolve("second");
    await expect(promise).resolves.toBe("second");
  });

  it("sequence runs in order", async () => {
    const calls: string[] = [];
    const taskFn = sequence(
      async () => {
        calls.push("first");
        return 1;
      },
      async () => {
        calls.push("second");
        return 2;
      },
    );

    await expect(taskFn()).resolves.toEqual([1, 2]);
    expect(calls).toEqual(["first", "second"]);
  });

  it("retryWhen honors predicate and maxAttempts", async () => {
    let attempts = 0;
    const taskFn = retryWhen(() => true, { maxAttempts: 2 })(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("fail");
      return "ok";
    });

    await expect(taskFn()).resolves.toBe("ok");
    expect(attempts).toBe(3);
  });

  it("retryWhen stops when predicate returns false", async () => {
    const taskFn = retryWhen(() => false)(async () => {
      throw new Error("boom");
    });

    await expect(taskFn()).rejects.toThrow("boom");
  });

  it("retryWhen normalizes non-Error failures", async () => {
    const taskFn = retryWhen(() => false)(async () => {
      throw "boom";
    });

    await expect(taskFn()).rejects.toMatchObject({ message: "boom" });
  });

  it("retryWhen rejects NaN maxAttempts", () => {
    expect(() =>
      retryWhen(() => true, { maxAttempts: Number.NaN })(async () => "ok"),
    ).toThrow("retryWhen maxAttempts must be a non-negative finite integer");
  });

  it("retryWhen rejects invalid delayMs", async () => {
    const taskFn = retryWhen(() => true, {
      maxAttempts: 1,
      delayMs: () => Number.NaN,
    })(async () => {
      throw new Error("boom");
    });
    await expect(taskFn()).rejects.toThrow(
      "retryWhen delayMs must be a non-negative finite number",
    );
  });

  it("retryWhen rejects delays beyond the runtime timer limit", async () => {
    const taskFn = retryWhen(() => true, {
      maxAttempts: 1,
      delayMs: () => 2_147_483_648,
    })(async () => {
      throw new Error("boom");
    });
    await expect(taskFn()).rejects.toThrow(
      "retryWhen delayMs must not exceed 2147483647",
    );
  });

  it("backoff applies delays", async () => {
    vi.useFakeTimers();
    const delays: number[] = [];
    let attempts = 0;

    const taskFn = backoff({
      attempts: 2,
      delayMs: (attempt) => {
        delays.push(attempt);
        return 10;
      },
    })(async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("boom");
      return "ok";
    });

    const promise = taskFn();
    await vi.advanceTimersByTimeAsync(20);
    await expect(promise).resolves.toBe("ok");
    expect(delays).toEqual([1, 2]);
    vi.useRealTimers();
  });

  it("backoff supports numeric delayMs", async () => {
    vi.useFakeTimers();
    let attempts = 0;

    const taskFn = backoff({ attempts: 1, delayMs: 15 })(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("boom");
      return "ok";
    });

    const promise = taskFn();
    await vi.advanceTimersByTimeAsync(15);
    await expect(promise).resolves.toBe("ok");
    expect(attempts).toBe(2);
    vi.useRealTimers();
  });

  it("backoff awaits async policy hooks", async () => {
    const shouldRetryReady = createDeferred<void>();
    const onRetryReady = createDeferred<void>();
    let attempts = 0;
    const taskFn = backoff({
      attempts: 1,
      delayMs: 0,
      shouldRetry: async (_err, attempt) => {
        expect(attempt).toBe(1);
        await shouldRetryReady.promise;
        return true;
      },
      onRetry: async () => {
        await onRetryReady.promise;
      },
    })(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("boom");
      return "ok";
    });

    const promise = taskFn();
    await flushMicrotasks();
    expect(attempts).toBe(1);

    shouldRetryReady.resolve();
    await flushMicrotasks();
    expect(attempts).toBe(1);

    onRetryReady.resolve();
    await expect(promise).resolves.toBe("ok");
    expect(attempts).toBe(2);
  });

  it("backoff rejects invalid attempts", () => {
    expect(() =>
      backoff({ attempts: Number.NaN, delayMs: 1 })(async () => "ok"),
    ).toThrow("backoff attempts must be a non-negative finite integer");
  });

  it("backoff rejects invalid delayMs", async () => {
    const taskFn = backoff({ attempts: 1, delayMs: Number.POSITIVE_INFINITY })(
      async () => {
        throw new Error("boom");
      },
    );
    await expect(taskFn()).rejects.toThrow(
      "backoff delayMs must be a non-negative finite number",
    );
  });

  it("debounce runs latest call and rejects superseded ones", async () => {
    vi.useFakeTimers();
    const taskFn = vi.fn(async () => "ok");
    const debounced = debounce<string>({ waitMs: 30 })(taskFn);

    const first = debounced();
    const second = debounced();

    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(30);
    await expect(second).resolves.toBe("ok");
    expect(taskFn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("debounce rejects if latest run throws synchronously", async () => {
    vi.useFakeTimers();
    const taskFn = vi.fn(() => {
      throw new Error("boom");
    });
    const debounced = debounce<string>({ waitMs: 10 })(taskFn);

    const promise = debounced();
    const rejection = expect(promise).rejects.toThrow("boom");
    await vi.advanceTimersByTimeAsync(10);
    await rejection;
    vi.useRealTimers();
  });

  it("debounce does not reject an already-started prior execution", async () => {
    vi.useFakeTimers();
    const firstDeferred = createDeferred<string>();
    const secondDeferred = createDeferred<string>();
    const runs = [firstDeferred.promise, secondDeferred.promise];
    let runIndex = 0;
    const taskFn = vi.fn(() => {
      const next = runs[runIndex++];
      if (!next) throw new Error("Unexpected debounced run");
      return next;
    });
    const debounced = debounce<string>({ waitMs: 10 })(taskFn);

    const first = debounced();
    await vi.advanceTimersByTimeAsync(10);

    const second = debounced();

    firstDeferred.resolve("first");
    await expect(first).resolves.toBe("first");

    await vi.advanceTimersByTimeAsync(10);
    secondDeferred.resolve("second");
    await expect(second).resolves.toBe("second");

    expect(taskFn).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("debounce rejects invalid waitMs", () => {
    expect(() =>
      debounce<string>({ waitMs: Number.NaN })(async () => "ok"),
    ).toThrow("debounce waitMs must be a non-negative finite number");
  });

  it("debounce rejects delays beyond the runtime timer limit", () => {
    expect(() =>
      debounce<string>({ waitMs: 2_147_483_648 })(async () => "ok"),
    ).toThrow("debounce waitMs must not exceed 2147483647");
  });

  it("throttle reuses in-flight promise within window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00.000Z"));

    const deferred = createDeferred<string>();
    const taskFn = vi.fn(() => deferred.promise);
    const throttled = throttle<string>({ windowMs: 100 })(taskFn);

    const first = throttled();
    const second = throttled();
    await flushMicrotasks();

    expect(first).toBe(second);
    expect(taskFn).toHaveBeenCalledTimes(1);

    deferred.resolve("ok");
    await first;

    vi.setSystemTime(new Date("2024-01-01T00:00:00.200Z"));
    const third = throttled();
    await flushMicrotasks();
    expect(taskFn).toHaveBeenCalledTimes(2);
    await third;
    vi.useRealTimers();
  });

  it("throttle keeps a newer in-flight execution after an older one settles", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const firstRun = createDeferred<string>();
    const secondRun = createDeferred<string>();
    const taskFn = vi
      .fn<() => Promise<string>>()
      .mockReturnValueOnce(firstRun.promise)
      .mockReturnValueOnce(secondRun.promise);
    const throttled = throttle<string>({ windowMs: 100 })(taskFn);

    const first = throttled();
    await flushMicrotasks();

    vi.setSystemTime(101);
    const second = throttled();
    await flushMicrotasks();

    firstRun.resolve("first");
    await expect(first).resolves.toBe("first");

    vi.setSystemTime(110);
    const coalesced = throttled();
    expect(coalesced).toBe(second);
    expect(taskFn).toHaveBeenCalledTimes(2);

    secondRun.resolve("second");
    await expect(second).resolves.toBe("second");
    vi.useRealTimers();
  });

  it("throttle rejects invalid windowMs", () => {
    expect(() =>
      throttle<string>({ windowMs: Number.POSITIVE_INFINITY })(
        async () => "ok",
      ),
    ).toThrow("throttle windowMs must be a non-negative finite number");
  });

  it("queue runs tasks in order with default concurrency", async () => {
    const deferreds = [createDeferred<string>(), createDeferred<string>()];
    const started: number[] = [];
    let index = 0;
    const taskFn = vi.fn(async () => {
      const current = index;
      started.push(current);
      index += 1;
      return deferreds[current].promise;
    });

    const queued = queue<string>()(taskFn);
    const first = queued();
    const second = queued();

    await Promise.resolve();
    expect(started).toEqual([0]);

    deferreds[0].resolve("first");
    await first;
    await flushMicrotasks();
    expect(started).toEqual([0, 1]);

    deferreds[1].resolve("second");
    await expect(second).resolves.toBe("second");
  });

  it("queue respects concurrency", async () => {
    const deferreds = [
      createDeferred<string>(),
      createDeferred<string>(),
      createDeferred<string>(),
    ];
    const started: number[] = [];
    let index = 0;

    const taskFn = vi.fn(async () => {
      const current = index;
      started.push(current);
      index += 1;
      return deferreds[current].promise;
    });

    const queued = queue<string>({ concurrency: 2 })(taskFn);
    const first = queued();
    const second = queued();
    const third = queued();

    await Promise.resolve();
    expect(started).toEqual([0, 1]);

    deferreds[0].resolve("one");
    await first;
    await flushMicrotasks();
    expect(started).toEqual([0, 1, 2]);

    deferreds[1].resolve("two");
    deferreds[2].resolve("three");
    await expect(Promise.all([second, third])).resolves.toEqual([
      "two",
      "three",
    ]);
  });

  it("queue rejects invalid concurrency", () => {
    expect(() =>
      queue<string>({ concurrency: Number.NaN })(async () => "ok"),
    ).toThrow("queue concurrency must be a positive finite integer");
  });
});
