import { afterEach, describe, expect, it, vi } from "vitest";
import { Task, TaskDetachedError } from "../index";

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Task", () => {
  it("starts stale and idle", () => {
    const task = new Task(async () => "ok");
    expect(task.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
  });

  it("notifies immediately and on state updates", async () => {
    const deferred = createDeferred<string>();
    const task = new Task(() => deferred.promise);
    const states: Array<ReturnType<typeof task.getState>> = [];

    const unsub = task.subscribe((state) => {
      states.push({ ...state });
    });

    const runPromise = task.run();
    deferred.resolve("value");
    await runPromise;

    expect(states).toHaveLength(3);
    expect(states[0]).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
    expect(states[1]?.isLoading).toBe(true);
    expect(states[2]).toEqual({
      data: "value",
      error: undefined,
      isLoading: false,
      isStale: false,
    });

    unsub();
  });

  it("isolates listener errors and continues notifying other listeners", async () => {
    const listenerError = new Error("listener failed");
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const task = new Task(async () => "ok");
    const states: Array<ReturnType<typeof task.getState>> = [];

    task.subscribe((state) => {
      if (state.isLoading) throw listenerError;
    });
    task.subscribe((state) => {
      states.push(state);
    });

    await expect(task.run()).resolves.toBe("ok");
    await Promise.resolve();

    expect(reportError).toHaveBeenCalledOnce();
    expect(reportError).toHaveBeenCalledWith(listenerError);
    expect(states).toHaveLength(3);
    expect(task.getState().data).toBe("ok");
  });

  it("rethrows listener errors asynchronously when reportError is unavailable", () => {
    const listenerError = new Error("listener failed");
    const microtasks: Array<() => void> = [];
    vi.stubGlobal("reportError", undefined);
    vi.stubGlobal("queueMicrotask", (callback: () => void) => {
      microtasks.push(callback);
    });
    const task = new Task(async () => "ok");

    task.subscribe(() => {
      throw listenerError;
    });

    expect(microtasks).toHaveLength(1);
    expect(() => microtasks[0]?.()).toThrow(listenerError);
  });

  it("notifies a listener added during an update exactly once per state", async () => {
    const deferred = createDeferred<string>();
    const task = new Task(() => deferred.promise);
    const nestedStates: Array<ReturnType<typeof task.getState>> = [];
    let subscribed = false;

    task.subscribe((state) => {
      if (state.isLoading && !subscribed) {
        subscribed = true;
        task.subscribe((nestedState) => {
          nestedStates.push(nestedState);
        });
      }
    });

    const runPromise = task.run();
    expect(nestedStates).toHaveLength(1);

    deferred.resolve("ok");
    await runPromise;

    expect(nestedStates).toHaveLength(2);
    expect(nestedStates[0]?.isLoading).toBe(true);
    expect(nestedStates[1]?.data).toBe("ok");
  });

  it("forwards run args to the task function", async () => {
    const task = new Task<string, [number, string]>(async (id, label) =>
      Promise.resolve(`${id}:${label}`),
    );

    await expect(task.run(7, "ok")).resolves.toBe("7:ok");
    expect(task.getState().data).toBe("7:ok");
  });

  it("pipe returns a new task and keeps original behavior", async () => {
    const task = new Task<number, [number]>(async (value) => value + 1);
    const doubled = task.pipe(
      (taskFn) =>
        async (...args) =>
          (await taskFn(...args)) * 2,
    );

    expect(doubled).not.toBe(task);
    await expect(task.run(2)).resolves.toBe(3);
    await expect(doubled.run(2)).resolves.toBe(6);
  });

  it("pipe composes operators left to right", async () => {
    const task = new Task<string, [string]>(async (value) => value);
    const piped = task.pipe(
      (taskFn) =>
        async (...args) =>
          `A(${await taskFn(...args)})`,
      (taskFn) =>
        async (...args) =>
          `B(${await taskFn(...args)})`,
    );

    await expect(piped.run("x")).resolves.toBe("B(A(x))");
  });

  it("pipe composes ten operators", async () => {
    const task = new Task(async () => 0);
    const increment = (taskFn: () => Promise<number>) => async () =>
      (await taskFn()) + 1;
    const piped = task.pipe(
      increment,
      increment,
      increment,
      increment,
      increment,
      increment,
      increment,
      increment,
      increment,
      increment,
    );

    await expect(piped.run()).resolves.toBe(10);
  });

  it("pipe forwards args through operators", async () => {
    const task = new Task<string, [number, string]>(
      async (id, label) => `${id}:${label}`,
    );
    const piped = task.pipe(
      (taskFn) =>
        async (...args) =>
          `value=${await taskFn(...args)}`,
    );

    await expect(piped.run(3, "ok")).resolves.toBe("value=3:ok");
  });

  it("pipe with no operators returns an equivalent independent task", async () => {
    const task = new Task(async () => "ok");
    const cloned = task.pipe();

    expect(cloned).not.toBe(task);
    await expect(task.run()).resolves.toBe("ok");
    expect(cloned.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
    await expect(cloned.run()).resolves.toBe("ok");
  });

  it("preserves data when later runs fail", async () => {
    let fail = false;
    const error = new Error("boom");
    const task = new Task(async () => {
      if (fail) throw error;
      return "initial";
    });

    await task.run();
    fail = true;
    await expect(task.run()).rejects.toBe(error);

    expect(task.getState().data).toBe("initial");
    expect(task.getState().error).toBe(error);
    expect(task.getState().isLoading).toBe(false);
  });

  it("normalizes non-Error failures", async () => {
    const task = new Task(async () => {
      throw "boom";
    });

    await expect(task.run()).rejects.toMatchObject({ message: "boom" });
    expect(task.getState().error).toBeInstanceOf(Error);
    expect(task.getState().error?.message).toBe("boom");
  });

  it("handles synchronous task function throws", async () => {
    const task = new Task<string>(() => {
      throw new Error("sync boom");
    });

    await expect(task.run()).rejects.toThrow("sync boom");
    expect(task.getState().error?.message).toBe("sync boom");
    expect(task.getState().isLoading).toBe(false);
  });

  it("normalizes null failures", async () => {
    const task = new Task(async () => {
      throw null;
    });

    await expect(task.run()).rejects.toMatchObject({ message: "null" });
    expect(task.getState().error?.message).toBe("null");
  });

  it("clears previous errors when a new run starts", async () => {
    let call = 0;
    const deferred = createDeferred<string>();
    const task = new Task(async () => {
      call += 1;
      if (call === 1) throw new Error("boom");
      return deferred.promise;
    });

    await expect(task.run()).rejects.toThrow("boom");
    const runPromise = task.run();
    expect(task.getState().error).toBe(undefined);
    expect(task.getState().isLoading).toBe(true);

    deferred.resolve("ok");
    await runPromise;
  });

  it("detach rejects the active run, clears loading, and leaves its execution running", async () => {
    const deferred = createDeferred<string>();
    let executionCompleted = false;
    const executionPromise = deferred.promise.then((value) => {
      executionCompleted = true;
      return value;
    });
    const task = new Task(() => executionPromise);

    const runPromise = task.run();
    task.detach();

    await expect(runPromise).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState().isLoading).toBe(false);
    expect(task.getState().isStale).toBe(true);
    expect(task.getState().error).toBe(undefined);

    deferred.resolve("detached result");
    await executionPromise;

    expect(executionCompleted).toBe(true);
    expect(task.getState().data).toBe(undefined);
  });

  it("allows a loading subscriber to detach the run it observes", async () => {
    const deferred = createDeferred<string>();
    const task = new Task(() => deferred.promise);
    let detached = false;

    task.subscribe((state) => {
      if (state.isLoading && !detached) {
        detached = true;
        task.detach();
      }
    });

    const runPromise = task.run();

    await expect(runPromise).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState().isLoading).toBe(false);
    expect(task.getState().isStale).toBe(true);

    deferred.resolve("detached result");
    await deferred.promise;
    await Promise.resolve();

    expect(task.getState().data).toBe(undefined);
  });

  it("detaches an immediately resolved execution from a loading subscriber", async () => {
    const task = new Task(async () => "immediate result");
    let detached = false;

    task.subscribe((state) => {
      if (state.isLoading && !detached) {
        detached = true;
        task.detach();
      }
    });

    await expect(task.run()).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
  });

  it("allows a loading subscriber to fulfill the run it observes", async () => {
    const deferred = createDeferred<string>();
    const task = new Task(() => deferred.promise);
    let fulfilled = false;

    task.subscribe((state) => {
      if (state.isLoading && !fulfilled) {
        fulfilled = true;
        task.fulfill("manual");
      }
    });

    const runPromise = task.run();

    await expect(runPromise).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState()).toEqual({
      data: "manual",
      error: undefined,
      isLoading: false,
      isStale: false,
    });

    deferred.resolve("ignored");
    await deferred.promise;
  });

  it("allows a loading subscriber to reset the run it observes", async () => {
    const deferred = createDeferred<string>();
    const task = new Task(() => deferred.promise);
    let reset = false;

    task.subscribe((state) => {
      if (state.isLoading && !reset) {
        reset = true;
        task.reset();
      }
    });

    const runPromise = task.run();

    await expect(runPromise).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });

    deferred.resolve("ignored");
    await deferred.promise;
  });

  it("keeps the latest run when a loading subscriber starts another run", async () => {
    const deferreds = new Map<
      string,
      ReturnType<typeof createDeferred<string>>
    >();
    const task = new Task<string, [string]>((label) => {
      const deferred = createDeferred<string>();
      deferreds.set(label, deferred);
      return deferred.promise;
    });
    let reentered = false;
    let latestRun: Promise<string> | undefined;

    task.subscribe((state) => {
      if (state.isLoading && !reentered) {
        reentered = true;
        latestRun = task.run("latest");
      }
    });

    const firstRun = task.run("first");
    deferreds.get("first")?.resolve("first result");
    deferreds.get("latest")?.resolve("latest result");

    await expect(firstRun).rejects.toBeInstanceOf(TaskDetachedError);
    await expect(latestRun).resolves.toBe("latest result");
    expect(task.getState().data).toBe("latest result");
  });

  it("detach always targets the latest active run", async () => {
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const calls: Array<ReturnType<typeof createDeferred<string>>> = [
      first,
      second,
    ];
    let index = 0;

    const task = new Task(() => {
      const next = calls[index];
      index += 1;
      if (!next) throw new Error("Unexpected run");
      return next.promise;
    });

    const firstRun = task.run();
    void firstRun.catch(() => {});
    await Promise.resolve();

    const secondRun = task.run();
    await expect(firstRun).rejects.toBeInstanceOf(TaskDetachedError);

    task.detach();
    await expect(secondRun).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState().isLoading).toBe(false);
  });

  it("treats AbortError as an abort and does not set error", async () => {
    const task = new Task(async () => {
      throw createAbortError();
    });

    await expect(task.run()).rejects.toMatchObject({ name: "AbortError" });
    expect(task.getState().error).toBe(undefined);
    expect(task.getState().isLoading).toBe(false);
    expect(task.getState().isStale).toBe(true);
  });

  it("preserves structural AbortError identity and message", async () => {
    const task = new Task(async () => {
      throw { name: "AbortError", message: "external abort" };
    });

    await expect(task.run()).rejects.toMatchObject({
      name: "AbortError",
      message: "external abort",
    });
    expect(task.getState().error).toBe(undefined);
    expect(task.getState().isLoading).toBe(false);
    expect(task.getState().isStale).toBe(true);
  });

  it("uses the latest run when multiple runs overlap", async () => {
    const deferreds: Array<ReturnType<typeof createDeferred<string>>> = [];
    const task = new Task(() => {
      const deferred = createDeferred<string>();
      deferreds.push(deferred);
      return deferred.promise;
    });

    const firstRun = task.run();
    void firstRun.catch(() => {});
    const secondRun = task.run();

    deferreds[0].resolve("first");
    deferreds[1].resolve("second");

    await expect(firstRun).rejects.toBeInstanceOf(TaskDetachedError);
    await expect(secondRun).resolves.toBe("second");
    expect(task.getState().data).toBe("second");
  });

  it("reset restores the initial state", async () => {
    const task = new Task(async () => "data");
    await task.run();

    task.reset();
    expect(task.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
  });

  it("detach is a no-op when idle", () => {
    const task = new Task(async () => "data");
    task.detach();
    expect(task.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
  });

  it("fulfill sets data immediately", () => {
    const task = new Task<string>(async () => "ignored");

    const result = task.fulfill("ready");

    expect(result).toBe("ready");
    expect(task.getState()).toEqual({
      data: "ready",
      error: undefined,
      isLoading: false,
      isStale: false,
    });
  });

  it("fulfill clears previous error", async () => {
    const task = new Task<string>(async () => {
      throw new Error("boom");
    });

    await expect(task.run()).rejects.toThrow("boom");
    expect(task.getState().error?.message).toBe("boom");

    task.fulfill("recovered");
    expect(task.getState().error).toBe(undefined);
    expect(task.getState().data).toBe("recovered");
  });

  it("fulfill detaches the active run and keeps fulfilled data", async () => {
    const task = new Task(() => new Promise<string>(() => {}));

    const runPromise = task.run();
    task.fulfill("manual");

    await expect(runPromise).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState()).toEqual({
      data: "manual",
      error: undefined,
      isLoading: false,
      isStale: false,
    });
  });

  it("reset detaches the active run and restores stale state", async () => {
    const task = new Task(() => new Promise<string>(() => {}));

    const runPromise = task.run();
    task.reset();

    await expect(runPromise).rejects.toBeInstanceOf(TaskDetachedError);
    expect(task.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
  });

  it("remains stale until the first successful result", async () => {
    const deferred = createDeferred<string>();
    const task = new Task(() => deferred.promise);

    const runPromise = task.run();
    expect(task.getState().isStale).toBe(true);
    deferred.resolve("value");
    await runPromise;
    expect(task.getState().isStale).toBe(false);
  });

  it("preserves fresh state while refreshing and after refresh failure", async () => {
    const deferred = createDeferred<string>();
    let call = 0;
    const task = new Task(async () => {
      call += 1;
      if (call === 1) return "initial";
      return deferred.promise;
    });

    await task.run();
    const refreshPromise = task.run();

    expect(task.getState().isStale).toBe(false);
    deferred.reject(new Error("refresh failed"));
    await expect(refreshPromise).rejects.toThrow("refresh failed");
    expect(task.getState().isStale).toBe(false);
  });

  it("does not allow older failures to overwrite newer success", async () => {
    const deferreds: Array<ReturnType<typeof createDeferred<string>>> = [];
    const task = new Task(() => {
      const deferred = createDeferred<string>();
      deferreds.push(deferred);
      return deferred.promise;
    });

    const firstRun = task.run();
    void firstRun.catch(() => {});
    const secondRun = task.run();

    deferreds[1].resolve("second");
    deferreds[0].reject(new Error("older"));

    await expect(secondRun).resolves.toBe("second");
    await expect(firstRun).rejects.toBeInstanceOf(TaskDetachedError);

    expect(task.getState().data).toBe("second");
    expect(task.getState().error).toBe(undefined);
  });

  it("does not allow mutating internal state through getState", async () => {
    const task = new Task(async () => "value");
    const snapshot = task.getState();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(() => {
      snapshot.isLoading = true;
    }).toThrow();

    expect(task.getState()).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });

    await expect(task.run()).resolves.toBe("value");
    expect(task.getState().data).toBe("value");
  });

  it("freezes snapshots shallowly without freezing data", () => {
    const data = { count: 1 };
    const task = new Task(async () => data);

    task.fulfill(data);
    data.count = 2;

    expect(Object.isFrozen(task.getState())).toBe(true);
    expect(Object.isFrozen(task.getState().data)).toBe(false);
    expect(task.getState().data?.count).toBe(2);
  });

  it("subscriber snapshots cannot mutate internal state", async () => {
    const task = new Task(async () => "ok");
    const seen: Array<ReturnType<typeof task.getState>> = [];

    const unsubscribe = task.subscribe((state) => {
      seen.push(state);
    });

    await task.run();
    unsubscribe();

    expect(seen).toHaveLength(3);
    expect(Object.isFrozen(seen[0])).toBe(true);
    expect(Object.isFrozen(seen[1])).toBe(true);
    expect(Object.isFrozen(seen[2])).toBe(true);
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[1]).not.toBe(seen[2]);
    expect(task.getState()).toEqual({
      data: "ok",
      error: undefined,
      isLoading: false,
      isStale: false,
    });
  });
});
