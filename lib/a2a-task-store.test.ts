/** @jest-environment node */

import { Task, TaskState } from "@a2a-js/sdk";
import { ServerCallContext } from "@a2a-js/sdk/server";
import { UnsupportedOperationError } from "@a2a-js/sdk/errors";
import { ExpiringTaskStore } from "./a2a-task-store";

const TTL = 1_000;

function clock(start = 0): { t: { now: number }; now: () => number } {
  const t = { now: start };
  return { t, now: () => t.now };
}

function ctxFor(userName: string): ServerCallContext {
  return new ServerCallContext({ user: { isAuthenticated: true, userName } });
}

const anonymous = () => new ServerCallContext();

function makeTask(
  id: string,
  state: TaskState,
  opts: { metadata?: Record<string, unknown>; history?: number } = {},
): Task {
  const stateName = ({
    [TaskState.TASK_STATE_WORKING]: "TASK_STATE_WORKING",
    [TaskState.TASK_STATE_SUBMITTED]: "TASK_STATE_SUBMITTED",
    [TaskState.TASK_STATE_COMPLETED]: "TASK_STATE_COMPLETED",
    [TaskState.TASK_STATE_FAILED]: "TASK_STATE_FAILED",
    [TaskState.TASK_STATE_CANCELED]: "TASK_STATE_CANCELED",
  } as Record<number, string>)[state];
  const history = Array.from({ length: opts.history ?? 0 }, (_, i) => ({
    messageId: `${id}-m${i}`,
    role: "ROLE_USER",
    parts: [{ text: `question ${i}` }],
  }));
  return Task.fromJSON({
    id,
    contextId: `ctx-${id}`,
    status: { state: stateName },
    history,
    ...(opts.metadata ? { metadata: opts.metadata } : {}),
  } as never);
}

describe("ExpiringTaskStore", () => {
  describe("user scoping", () => {
    it("does not load a task saved by another user under the same id", async () => {
      const store = new ExpiringTaskStore();
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctxFor("alice"));
      expect(await store.load("t1", ctxFor("bob"))).toBeUndefined();
      expect(await store.load("t1", ctxFor("alice"))).toBeDefined();
    });

    it("does not let another user overwrite a task with the same id", async () => {
      const store = new ExpiringTaskStore();
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctxFor("alice"));
      await store.save(makeTask("t1", TaskState.TASK_STATE_FAILED), ctxFor("bob"));
      const alice = await store.load("t1", ctxFor("alice"));
      expect(alice?.status?.state).toBe(TaskState.TASK_STATE_WORKING);
      const bob = await store.load("t1", ctxFor("bob"));
      expect(bob?.status?.state).toBe(TaskState.TASK_STATE_FAILED);
    });

    it("returns undefined for an unknown task id", async () => {
      const store = new ExpiringTaskStore();
      expect(await store.load("missing", ctxFor("alice"))).toBeUndefined();
    });

    it("treats a context with no user as one shared anonymous scope", async () => {
      const store = new ExpiringTaskStore();
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), anonymous());
      expect(await store.load("t1", anonymous())).toBeDefined();
      expect(await store.load("t1", ctxFor("alice"))).toBeUndefined();
    });

    it("an anonymous context cannot see a named user's task", async () => {
      const store = new ExpiringTaskStore();
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctxFor("alice"));
      expect(await store.load("t1", anonymous())).toBeUndefined();
    });

    it("a user literally named 'anonymous' does not share the no-user scope", async () => {
      const store = new ExpiringTaskStore();
      await store.save(makeTask("anon", TaskState.TASK_STATE_WORKING), anonymous());
      expect(await store.load("anon", ctxFor("anonymous"))).toBeUndefined();

      await store.save(makeTask("named", TaskState.TASK_STATE_WORKING), ctxFor("anonymous"));
      expect(await store.load("named", anonymous())).toBeUndefined();
      expect(await store.load("named", ctxFor("anonymous"))).toBeDefined();
    });
  });

  describe("expiry of terminal tasks", () => {
    it.each([
      ["COMPLETED", TaskState.TASK_STATE_COMPLETED],
      ["FAILED", TaskState.TASK_STATE_FAILED],
      ["CANCELED", TaskState.TASK_STATE_CANCELED],
    ])("expires a %s task ttlMs after it was saved", async (_label, state) => {
      const { t, now } = clock(5_000);
      const store = new ExpiringTaskStore({ ttlMs: TTL, now });
      await store.save(makeTask("t1", state), ctxFor("alice"));

      t.now = 5_000 + TTL - 1;
      expect(await store.load("t1", ctxFor("alice"))).toBeDefined();

      t.now = 5_000 + TTL + 1;
      expect(await store.load("t1", ctxFor("alice"))).toBeUndefined();
    });

    it("never expires a WORKING or SUBMITTED task", async () => {
      const { t, now } = clock(0);
      const store = new ExpiringTaskStore({ ttlMs: TTL, now });
      await store.save(makeTask("w", TaskState.TASK_STATE_WORKING), ctxFor("alice"));
      await store.save(makeTask("s", TaskState.TASK_STATE_SUBMITTED), ctxFor("alice"));

      t.now = TTL * 100;
      expect(await store.load("w", ctxFor("alice"))).toBeDefined();
      expect(await store.load("s", ctxFor("alice"))).toBeDefined();
    });

    it("starts the expiry clock when a WORKING task first reaches a terminal state", async () => {
      const { t, now } = clock(0);
      const store = new ExpiringTaskStore({ ttlMs: TTL, now });
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctxFor("alice"));

      t.now = 5_000;
      await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));

      t.now = 5_000 + TTL - 1;
      expect(await store.load("t1", ctxFor("alice"))).toBeDefined();

      t.now = 5_000 + TTL + 1;
      expect(await store.load("t1", ctxFor("alice"))).toBeUndefined();
    });

    it("does not extend expiry when a terminal task is re-saved in a terminal state", async () => {
      const { t, now } = clock(0);
      const store = new ExpiringTaskStore({ ttlMs: TTL, now });
      await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));

      t.now = TTL - 100;
      await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));

      t.now = TTL + 1;
      expect(await store.load("t1", ctxFor("alice"))).toBeUndefined();
    });

    it("uses the default ttl of 600000 ms when none is given", async () => {
      const { t, now } = clock(0);
      const store = new ExpiringTaskStore({ now });
      await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));

      t.now = 600_000 - 1;
      expect(await store.load("t1", ctxFor("alice"))).toBeDefined();

      t.now = 600_000 + 1;
      expect(await store.load("t1", ctxFor("alice"))).toBeUndefined();
    });
  });

  describe("maxTasks", () => {
    it("evicts the oldest-saved task when the (max+1)th distinct task is saved", async () => {
      const { now } = clock(0);
      const store = new ExpiringTaskStore({ maxTasks: 3, now });
      const ctx = ctxFor("alice");
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctx);
      await store.save(makeTask("t2", TaskState.TASK_STATE_WORKING), ctx);
      await store.save(makeTask("t3", TaskState.TASK_STATE_WORKING), ctx);
      await store.save(makeTask("t4", TaskState.TASK_STATE_WORKING), ctx);

      expect(await store.load("t1", ctx)).toBeUndefined();
      expect(await store.load("t2", ctx)).toBeDefined();
      expect(await store.load("t3", ctx)).toBeDefined();
      expect(await store.load("t4", ctx)).toBeDefined();
    });

    it("does not count re-saving an existing task as a new one", async () => {
      const { now } = clock(0);
      const store = new ExpiringTaskStore({ maxTasks: 3, now });
      const ctx = ctxFor("alice");
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctx);
      await store.save(makeTask("t2", TaskState.TASK_STATE_WORKING), ctx);
      await store.save(makeTask("t3", TaskState.TASK_STATE_WORKING), ctx);
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctx);

      expect(await store.load("t1", ctx)).toBeDefined();
      expect(await store.load("t2", ctx)).toBeDefined();
      expect(await store.load("t3", ctx)).toBeDefined();
    });
  });

  describe("history and metadata", () => {
    it("keeps history for an ask task", async () => {
      const store = new ExpiringTaskStore();
      const ctx = ctxFor("alice");
      await store.save(makeTask("a1", TaskState.TASK_STATE_WORKING, { history: 2, metadata: { skill: "ask" } }), ctx);
      const loaded = await store.load("a1", ctx);
      expect(loaded?.history).toHaveLength(2);
    });

    it("loads a fit_brief task with empty history even when saved with history", async () => {
      const store = new ExpiringTaskStore();
      const ctx = ctxFor("alice");
      await store.save(
        makeTask("f1", TaskState.TASK_STATE_COMPLETED, { history: 3, metadata: { skill: "fit_brief" } }),
        ctx,
      );
      const loaded = await store.load("f1", ctx);
      expect(loaded).toBeDefined();
      expect(loaded?.history).toEqual([]);
    });
  });

  describe("copy semantics", () => {
    it("does not change the stored task when the saved object is mutated afterwards", async () => {
      const store = new ExpiringTaskStore();
      const ctx = ctxFor("alice");
      const task = makeTask("t1", TaskState.TASK_STATE_WORKING);
      await store.save(task, ctx);

      task.status!.state = TaskState.TASK_STATE_CANCELED;

      const loaded = await store.load("t1", ctx);
      expect(loaded?.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    });

    it("does not change the stored task when the loaded object is mutated", async () => {
      const store = new ExpiringTaskStore();
      const ctx = ctxFor("alice");
      await store.save(makeTask("t1", TaskState.TASK_STATE_WORKING), ctx);

      const first = await store.load("t1", ctx);
      first!.status!.state = TaskState.TASK_STATE_CANCELED;

      const second = await store.load("t1", ctx);
      expect(second?.status?.state).toBe(TaskState.TASK_STATE_WORKING);
    });
  });

  describe("list", () => {
    it("rejects with UnsupportedOperationError", async () => {
      const store = new ExpiringTaskStore();
      await expect(
        Promise.resolve().then(() => store.list({} as never, ctxFor("alice"))),
      ).rejects.toBeInstanceOf(UnsupportedOperationError);
    });
  });
});

describe("ExpiringTaskStore: clearing on a timer", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** A store on a clock the test moves. advance() moves both the clock and the fake timers together. */
  function timed(maxTasks?: number) {
    const c = clock(0);
    const store = new ExpiringTaskStore({ ttlMs: TTL, maxTasks, now: c.now });
    const advance = (ms: number) => {
      c.t.now += ms;
      jest.advanceTimersByTime(ms);
    };
    return { store, advance };
  }

  /** The store's own map, read directly: load() expires entries by itself, which would hide a timer that did not run. */
  const heldOf = (store: ExpiringTaskStore) => (store as unknown as { held: Map<string, { finishedAt: number | null }> }).held;

  it.each([
    ["COMPLETED", TaskState.TASK_STATE_COMPLETED],
    ["FAILED", TaskState.TASK_STATE_FAILED],
    ["CANCELED", TaskState.TASK_STATE_CANCELED],
  ])("clears a %s task at ttlMs by the timer alone, with no further save or load", async (_label, state) => {
    const { store, advance } = timed();
    await store.save(makeTask("t1", state), ctxFor("alice"));

    advance(TTL - 1);
    expect(heldOf(store).size).toBe(1);

    advance(1);
    expect(heldOf(store).size).toBe(0);
  });

  it("does not extend a finished task's deadline when it is saved again in a terminal state", async () => {
    const { store, advance } = timed();
    await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));

    advance(TTL - 100);
    await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));

    advance(99);
    expect(heldOf(store).size).toBe(1);

    advance(1);
    expect(heldOf(store).size).toBe(0);
  });

  it("never clears an unfinished task by timer", async () => {
    const { store, advance } = timed();
    await store.save(makeTask("w", TaskState.TASK_STATE_WORKING), ctxFor("alice"));

    advance(TTL * 5);
    expect(heldOf(store).size).toBe(1);
    expect(await store.load("w", ctxFor("alice"))).toBeDefined();
  });

  it("a timer left by an evicted entry does not delete a newer entry saved under the same key", async () => {
    // maxTasks 1: saving t2 evicts t1, and saving t1 again evicts t2. The new t1 finishes later than the old one.
    const { store, advance } = timed(1);
    await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));
    await store.save(makeTask("t2", TaskState.TASK_STATE_WORKING), ctxFor("alice"));
    expect(heldOf(store).size).toBe(1);

    advance(500);
    await store.save(makeTask("t1", TaskState.TASK_STATE_COMPLETED), ctxFor("alice"));
    expect(heldOf(store).size).toBe(1);

    // The old t1 timer fires here (its entry was finished at 0); the newer entry was finished at 500.
    advance(TTL - 500);
    expect([...heldOf(store).values()].map((e) => e.finishedAt)).toEqual([500]);

    advance(500);
    expect(heldOf(store).size).toBe(0);
  });
});
