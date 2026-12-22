import type { ListTasksRequest, ListTasksResponse, Task } from "@a2a-js/sdk";
import { TaskState } from "@a2a-js/sdk";
import { UnsupportedOperationError } from "@a2a-js/sdk/errors";
import type { ServerCallContext, TaskStore } from "@a2a-js/sdk/server";

// ---------------------------------------------------------------------------
// Where A2A tasks live between a message and a later GetTask: server memory,
// nothing else, and not for long. The SDK's own InMemoryTaskStore keeps every
// task whole (the question, a job description, the answer) for as long as the
// instance lives, which contradicts "nothing is remembered". This one:
//   - scopes tasks per key (the caller's name), so one key can't read another's;
//   - drops a task `ttlMs` after it finished (default 10 minutes);
//   - holds at most `maxTasks` (default 200), oldest out first;
//   - keeps no message history for a fit_brief task (the history is the job description).
// It lives in one function instance, so a later GetTask may land on another and miss. Accepted.
// A timer clears a finished task when its ten minutes are up, but a paused Vercel instance runs no timers, so
// clearing can wait until it wakes or is shut down.
// ---------------------------------------------------------------------------

export const TERMINAL = new Set<TaskState>([TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_CANCELED]);

type Options = { ttlMs?: number; maxTasks?: number; now?: () => number };
type Held = { task: Task; finishedAt: number | null };

// A call with no user shares one scope that no named key can reach.
const scopeOf = (context: ServerCallContext) => {
  const name = context.user?.userName;
  return name ? `key:${name}` : "anonymous";
};
const keyOf = (context: ServerCallContext, taskId: string) => `${scopeOf(context)}\u0000${taskId}`;

export class ExpiringTaskStore implements TaskStore {
  private readonly held = new Map<string, Held>();
  private readonly ttlMs: number;
  private readonly maxTasks: number;
  private readonly now: () => number;

  constructor(opts: Options = {}) {
    this.ttlMs = opts.ttlMs ?? 600_000;
    this.maxTasks = opts.maxTasks ?? 200;
    this.now = opts.now ?? Date.now;
  }

  private expire() {
    const now = this.now();
    for (const [key, entry] of this.held) {
      if (entry.finishedAt !== null && now - entry.finishedAt >= this.ttlMs) this.held.delete(key);
    }
  }

  // Clears a finished task even if nothing is saved or loaded again. Only the entry it was started for.
  private expireLater(key: string, finishedAt: number) {
    const timer = setTimeout(() => {
      if (this.held.get(key)?.finishedAt === finishedAt) this.held.delete(key);
    }, this.ttlMs);
    // Never keeps a process open.
    (timer as unknown as { unref?: () => void }).unref?.();
  }

  async save(task: Task, context: ServerCallContext): Promise<void> {
    this.expire();
    const key = keyOf(context, task.id);
    const copy = structuredClone(task);
    if (copy.metadata?.skill === "fit_brief") copy.history = [];
    const previous = this.held.get(key);
    const terminal = copy.status !== undefined && TERMINAL.has(copy.status.state);
    // The clock starts when it first finished and is not extended by saving it again.
    const finishedAt = terminal ? (previous?.finishedAt ?? this.now()) : null;
    this.held.set(key, { task: copy, finishedAt });
    if (finishedAt !== null && (previous?.finishedAt ?? null) === null) this.expireLater(key, finishedAt);
    while (this.held.size > this.maxTasks) {
      const oldest = this.held.keys().next().value;
      if (oldest === undefined) break;
      this.held.delete(oldest);
    }
  }

  async load(taskId: string, context: ServerCallContext): Promise<Task | undefined> {
    this.expire();
    const entry = this.held.get(keyOf(context, taskId));
    return entry ? structuredClone(entry.task) : undefined;
  }

  // ListTasks is not offered (the route answers -32601 before it gets here); this is the backstop.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async list(_params: ListTasksRequest, _context: ServerCallContext): Promise<ListTasksResponse> {
    throw new UnsupportedOperationError("Listing tasks is not supported.");
  }
}
