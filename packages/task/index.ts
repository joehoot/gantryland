/** Immutable top-level snapshot of Task state. */
export type TaskState<T> = {
  data: T | undefined;
  error: Error | undefined;
  isLoading: boolean;
  isStale: boolean;
};

/** Async function signature used by `Task.run()`. */
export type TaskFn<T, Args extends unknown[] = []> = (
  ...args: Args
) => Promise<T>;

/** Function wrapper that transforms one task function into another. */
export type TaskOperator<In, Out, Args extends unknown[] = []> = (
  taskFn: TaskFn<In, Args>,
) => TaskFn<Out, Args>;

/** Error returned when a Task run is detached from its execution. */
export class TaskDetachedError extends Error {
  constructor(message = "Task run detached") {
    super(message);
    this.name = "TaskDetachedError";
  }
}

type Listener<T> = (state: TaskState<T>) => void;
type Unsubscribe = () => void;
type ActiveRun = {
  id: number;
  reject: (reason: TaskDetachedError) => void;
};

const isAbortError = (err: unknown): boolean =>
  (err instanceof Error && err.name === "AbortError") ||
  (typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError");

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

const createInitialState = <T>(): TaskState<T> => ({
  data: undefined,
  error: undefined,
  isLoading: false,
  isStale: true,
});

const freezeState = <T>(state: TaskState<T>): TaskState<T> =>
  Object.freeze(state);

const reportListenerError = (error: unknown): void => {
  queueMicrotask(() => {
    if (typeof globalThis.reportError === "function") {
      globalThis.reportError(error);
      return;
    }
    throw error;
  });
};

/** Minimal async primitive with latest-run-wins state. */
export class Task<T, Args extends unknown[] = []> {
  private state: TaskState<T> = freezeState(createInitialState<T>());
  private readonly listeners = new Set<Listener<T>>();
  private runId = 0;
  private activeRun: ActiveRun | null = null;
  private readonly taskFn: TaskFn<T, Args>;

  /** Create a task from an async function. */
  constructor(taskFn: TaskFn<T, Args>) {
    this.taskFn = taskFn;
  }

  private detachActiveRun(): boolean {
    const activeRun = this.activeRun;
    if (!activeRun) return false;

    this.activeRun = null;
    activeRun.reject(new TaskDetachedError());
    return true;
  }

  private replaceState(state: TaskState<T>): void {
    this.state = freezeState(state);
    this.notifyListeners();
  }

  private patchState(partial: Partial<TaskState<T>>): void {
    this.state = freezeState({ ...this.state, ...partial });
    this.notifyListeners();
  }

  private notifyListener(listener: Listener<T>): void {
    try {
      listener(this.state);
    } catch (error) {
      reportListenerError(error);
    }
  }

  private notifyListeners(): void {
    for (const listener of [...this.listeners]) {
      this.notifyListener(listener);
    }
  }

  /** Return the current state snapshot. */
  getState(): TaskState<T> {
    return this.state;
  }

  /** Subscribe to synchronous updates and receive the current state immediately. */
  subscribe(listener: Listener<T>): Unsubscribe {
    this.listeners.add(listener);
    this.notifyListener(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Run the task function and update state. */
  async run(...args: Args): Promise<T> {
    const currentRunId = ++this.runId;
    this.detachActiveRun();

    let rejectRun!: (reason: TaskDetachedError) => void;
    const detachmentPromise = new Promise<T>((_resolve, reject) => {
      rejectRun = reject;
    });
    this.activeRun = {
      id: currentRunId,
      reject: rejectRun,
    };

    this.patchState({ isLoading: true, error: undefined });

    let executionPromise: Promise<T>;
    try {
      executionPromise = Promise.resolve(this.taskFn(...args));
    } catch (error) {
      executionPromise = Promise.reject(error);
    }

    try {
      const data = await Promise.race([executionPromise, detachmentPromise]);
      if (currentRunId !== this.runId) {
        throw new TaskDetachedError();
      }
      if (this.activeRun?.id === currentRunId) {
        this.activeRun = null;
      }
      this.replaceState({
        data,
        error: undefined,
        isLoading: false,
        isStale: false,
      });
      return data;
    } catch (err) {
      if (this.activeRun?.id === currentRunId) {
        this.activeRun = null;
      }
      if (currentRunId !== this.runId) {
        throw err instanceof TaskDetachedError ? err : new TaskDetachedError();
      }

      const error = toError(err);
      if (isAbortError(error)) {
        if (this.state.isLoading) {
          this.patchState({ isLoading: false });
        }
        throw error;
      }

      this.patchState({ error, isLoading: false });
      throw error;
    }
  }

  /**
   * Detach the active run from its execution.
   *
   * The run rejects with `TaskDetachedError`. The underlying task function is
   * not interrupted, and its eventual outcome is ignored.
   */
  detach(): void {
    if (!this.activeRun) return;
    this.runId += 1;
    this.detachActiveRun();
    if (this.state.isLoading) {
      this.patchState({ isLoading: false });
    }
  }

  /** Set successful data immediately and detach any active run. */
  fulfill(data: T): T {
    this.runId += 1;
    this.detachActiveRun();
    this.replaceState({
      data,
      error: undefined,
      isLoading: false,
      isStale: false,
    });
    return data;
  }

  /** Reset state and detach any active run. */
  reset(): void {
    this.runId += 1;
    this.detachActiveRun();
    this.replaceState(createInitialState<T>());
  }

  /** Compose up to ten operators into an independent Task. */
  pipe(): Task<T, Args>;
  pipe<A>(operator1: TaskOperator<T, A, Args>): Task<A, Args>;
  pipe<A, B>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
  ): Task<B, Args>;
  pipe<A, B, C>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
  ): Task<C, Args>;
  pipe<A, B, C, D>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
    operator4: TaskOperator<C, D, Args>,
  ): Task<D, Args>;
  pipe<A, B, C, D, E>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
    operator4: TaskOperator<C, D, Args>,
    operator5: TaskOperator<D, E, Args>,
  ): Task<E, Args>;
  pipe<A, B, C, D, E, F>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
    operator4: TaskOperator<C, D, Args>,
    operator5: TaskOperator<D, E, Args>,
    operator6: TaskOperator<E, F, Args>,
  ): Task<F, Args>;
  pipe<A, B, C, D, E, F, G>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
    operator4: TaskOperator<C, D, Args>,
    operator5: TaskOperator<D, E, Args>,
    operator6: TaskOperator<E, F, Args>,
    operator7: TaskOperator<F, G, Args>,
  ): Task<G, Args>;
  pipe<A, B, C, D, E, F, G, H>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
    operator4: TaskOperator<C, D, Args>,
    operator5: TaskOperator<D, E, Args>,
    operator6: TaskOperator<E, F, Args>,
    operator7: TaskOperator<F, G, Args>,
    operator8: TaskOperator<G, H, Args>,
  ): Task<H, Args>;
  pipe<A, B, C, D, E, F, G, H, I>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
    operator4: TaskOperator<C, D, Args>,
    operator5: TaskOperator<D, E, Args>,
    operator6: TaskOperator<E, F, Args>,
    operator7: TaskOperator<F, G, Args>,
    operator8: TaskOperator<G, H, Args>,
    operator9: TaskOperator<H, I, Args>,
  ): Task<I, Args>;
  pipe<A, B, C, D, E, F, G, H, I, J>(
    operator1: TaskOperator<T, A, Args>,
    operator2: TaskOperator<A, B, Args>,
    operator3: TaskOperator<B, C, Args>,
    operator4: TaskOperator<C, D, Args>,
    operator5: TaskOperator<D, E, Args>,
    operator6: TaskOperator<E, F, Args>,
    operator7: TaskOperator<F, G, Args>,
    operator8: TaskOperator<G, H, Args>,
    operator9: TaskOperator<H, I, Args>,
    operator10: TaskOperator<I, J, Args>,
  ): Task<J, Args>;
  pipe(...operators: Array<TaskOperator<any, any, Args>>): Task<any, Args> {
    let taskFn: TaskFn<any, Args> = this.taskFn as TaskFn<any, Args>;
    for (const operator of operators) {
      taskFn = operator(taskFn);
    }
    return new Task(taskFn);
  }
}
