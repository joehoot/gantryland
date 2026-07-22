import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { Task, type TaskOperator, type TaskState } from "../../task/index";
import {
  type TaskLike,
  type TaskStateSource,
  useTask,
  useTaskState,
} from "../index";

describe("task-react", () => {
  it("useTask works with a task derived via Task.pipe", async () => {
    const baseTask = new Task<string, [string]>(
      async (value: string): Promise<string> => value,
    );
    const uppercase: TaskOperator<string, string, [string]> =
      (taskFn) => async (value: string) => {
        const result = await taskFn(value);
        return result.toUpperCase();
      };
    const task = baseTask.pipe(uppercase);
    let latest: ReturnType<typeof useTask<string, [string]>> | undefined;

    const Harness = () => {
      latest = useTask(task);
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;

    await act(async () => {
      renderer = create(createElement(Harness));
    });

    await act(async () => {
      await latest?.run("hello");
    });

    expect(latest?.data).toBe("HELLO");
    renderer?.unmount();
  });

  it("useTaskState mirrors task state updates", async () => {
    const task = new Task<string, [string]>(
      async (value: string): Promise<string> => value,
    );
    let firstSnapshot: ReturnType<typeof task.getState> | undefined;
    let latestSnapshot: ReturnType<typeof task.getState> | undefined;

    const Harness = () => {
      const state = useTaskState(task);
      if (!firstSnapshot) {
        firstSnapshot = state;
      }
      latestSnapshot = state;
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;

    await act(async () => {
      renderer = create(createElement(Harness));
    });

    await act(async () => {
      await task.run("ok");
    });

    expect(firstSnapshot).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
    expect(latestSnapshot).toEqual({
      data: "ok",
      error: undefined,
      isLoading: false,
      isStale: false,
    });

    renderer?.unmount();
  });

  it("useTaskState accepts a read-only state source", async () => {
    let state: TaskState<string> = Object.freeze({
      data: undefined as string | undefined,
      error: undefined,
      isLoading: false,
      isStale: true,
    });
    const listeners = new Set<(next: TaskState<string>) => void>();
    const unsubscribe = vi.fn();
    const source: TaskStateSource<string> = {
      getState: () => state,
      subscribe: (listener) => {
        listeners.add(listener);
        listener(state);
        return () => {
          listeners.delete(listener);
          unsubscribe();
        };
      },
    };
    let latest: typeof state | undefined;

    const Harness = () => {
      latest = useTaskState(source);
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;
    await act(async () => {
      renderer = create(createElement(Harness));
    });

    await act(async () => {
      state = Object.freeze({
        data: "updated",
        error: undefined,
        isLoading: false,
        isStale: false,
      });
      for (const listener of listeners) listener(state);
    });

    expect(latest?.data).toBe("updated");
    await act(async () => {
      renderer?.unmount();
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  });

  it("useTask preserves its result across unrelated renders", async () => {
    const task = new Task(async () => "value");
    let latest: ReturnType<typeof useTask<string>> | undefined;
    let renderCount = 0;

    const Harness = ({ version }: { version: number }) => {
      void version;
      renderCount += 1;
      latest = useTask(task);
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;
    await act(async () => {
      renderer = create(createElement(Harness, { version: 0 }));
    });
    const first = latest;

    await act(async () => {
      renderer?.update(createElement(Harness, { version: 1 }));
    });

    expect(renderCount).toBe(2);
    expect(latest).toBe(first);
    renderer?.unmount();
  });

  it("useTask switches subscriptions and controls with the task instance", async () => {
    const firstTask = new Task(async () => "first");
    const secondTask = new Task(async () => "second");
    let latest: ReturnType<typeof useTask<string>> | undefined;

    const Harness = ({ task }: { task: Task<string> }) => {
      latest = useTask(task);
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;
    await act(async () => {
      renderer = create(createElement(Harness, { task: firstTask }));
    });
    await act(async () => {
      firstTask.fulfill("first state");
    });
    expect(latest?.data).toBe("first state");

    await act(async () => {
      renderer?.update(createElement(Harness, { task: secondTask }));
    });
    expect(latest?.data).toBeUndefined();

    await act(async () => {
      firstTask.fulfill("ignored");
    });
    expect(latest?.data).toBeUndefined();

    await act(async () => {
      await latest?.run();
    });
    expect(latest?.data).toBe("second");
    renderer?.unmount();
  });

  it("useTask exposes run fulfill detach and reset", async () => {
    const task = new Task<string, [string]>(
      async (value: string): Promise<string> => value,
    );
    let latest: ReturnType<typeof useTask<string, [string]>> | undefined;

    const Harness = () => {
      latest = useTask(task);
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;

    await act(async () => {
      renderer = create(createElement(Harness));
    });

    await act(async () => {
      await latest?.run("hello");
    });

    expect(latest?.data).toBe("hello");

    await act(async () => {
      latest?.fulfill("manual");
    });

    expect(latest?.data).toBe("manual");

    await act(async () => {
      latest?.reset();
    });

    expect(latest?.isStale).toBe(true);

    await act(async () => {
      latest?.detach();
    });

    expect(latest?.isLoading).toBe(false);

    renderer?.unmount();
  });

  it("useTask run rejects on task failure", async () => {
    const task = new Task<string, [string]>(async () => {
      throw new Error("boom");
    });
    let latest: ReturnType<typeof useTask<string, [string]>> | undefined;

    const Harness = () => {
      latest = useTask(task);
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;

    await act(async () => {
      renderer = create(createElement(Harness));
    });

    await act(async () => {
      await expect(latest?.run("x")).rejects.toThrow("boom");
    });

    expect(latest?.error?.message).toBe("boom");
    renderer?.unmount();
  });

  it("useTask run preserves a promise boundary for synchronous throws", async () => {
    const task = new Task(async () => "unused");
    const taskLike: TaskLike<string> = {
      getState: () => task.getState(),
      subscribe: (listener) => task.subscribe(listener),
      run: () => {
        throw new Error("sync boom");
      },
      fulfill: (data) => task.fulfill(data),
      detach: () => task.detach(),
      reset: () => task.reset(),
    };
    let latest: ReturnType<typeof useTask<string>> | undefined;

    const Harness = () => {
      latest = useTask(taskLike);
      return null;
    };

    let renderer: ReturnType<typeof create> | undefined;
    await act(async () => {
      renderer = create(createElement(Harness));
    });

    const promise = latest?.run();
    expect(promise).toBeInstanceOf(Promise);
    await expect(promise).rejects.toThrow("sync boom");
    renderer?.unmount();
  });
});
