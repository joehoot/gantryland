import type { TaskState } from "@gantryland/task";
import { useCallback, useMemo, useSyncExternalStore } from "react";

/** Read-only Task state contract consumed by `useTaskState()`. */
export type TaskStateSource<T> = {
  getState: () => TaskState<T>;
  subscribe: (listener: (state: TaskState<T>) => void) => () => void;
};

/** Structural Task contract consumed by `useTask()`. */
export type TaskLike<T, Args extends unknown[] = []> = TaskStateSource<T> & {
  run: (...args: Args) => Promise<T>;
  fulfill: (data: T) => T;
  detach: () => void;
  reset: () => void;
};

/** Server-rendering options accepted by Task hooks. */
export type TaskSubscriptionOptions<T> = {
  getServerSnapshot?: () => TaskState<T>;
};

/** Task state and imperative controls returned by `useTask()`. */
export type UseTaskResult<T, Args extends unknown[] = []> = TaskState<T> & {
  run: (...args: Args) => Promise<T>;
  fulfill: (data: T) => T;
  detach: () => void;
  reset: () => void;
};

const invokeRun = <T, Args extends unknown[]>(
  task: TaskLike<T, Args>,
  args: Args,
): Promise<T> => {
  try {
    return Promise.resolve(task.run(...args));
  } catch (error) {
    return Promise.reject(error);
  }
};

/** Subscribe React to a Task state source. */
export const useTaskState = <T>(
  task: TaskStateSource<T>,
  options: TaskSubscriptionOptions<T> = {},
): TaskState<T> => {
  const subscribe = useCallback(
    (onStoreChange: () => void) => task.subscribe(onStoreChange),
    [task],
  );
  const getSnapshot = useCallback(() => task.getState(), [task]);
  const getServerSnapshot = options.getServerSnapshot ?? getSnapshot;

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
};

/** Subscribe React to a Task and bind its imperative controls. */
export const useTask = <T, Args extends unknown[] = []>(
  task: TaskLike<T, Args>,
  options: TaskSubscriptionOptions<T> = {},
): UseTaskResult<T, Args> => {
  const state = useTaskState(task, options);
  const run = useCallback((...args: Args) => invokeRun(task, args), [task]);
  const fulfill = useCallback((data: T) => task.fulfill(data), [task]);
  const detach = useCallback(() => task.detach(), [task]);
  const reset = useCallback(() => task.reset(), [task]);

  return useMemo(
    () => ({ ...state, run, fulfill, detach, reset }),
    [state, run, fulfill, detach, reset],
  );
};
