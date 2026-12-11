import type { Op, Path } from "./types";

export type SetEdit = Extract<Op, { op: "set" }>;
export type EditStamp = { session: number; version: number };
type Entry = { ops: SetEdit[]; done: (ok: boolean) => void };

/** Complete replacements of the same independent path are merged, using the projected state. */
export function mergeSetEdits(ops: readonly SetEdit[]): SetEdit[] {
  const byPath = new Map<string, SetEdit>();
  for (const op of ops) byPath.set(JSON.stringify(op.path), op);
  return [...byPath.values()];
}

/** Copy only branches along the edited path. */
function setAt(root: any, path: Path, value: unknown): any {
  if (!path.length) return value;
  const [key, ...tail] = path;
  const out: any = Array.isArray(root) ? root.slice() : { ...(root ?? {}) };
  out[key] = setAt(root?.[key], tail, value);
  return out;
}
export function projectEdits<T>(data: T, ops: readonly SetEdit[]): T {
  return ops.reduce((current, op) => setAt(current, op.path, op.value), data);
}

/** One document/version at a time. Never redirect a stale request to another document. */
export class SetEditQueue {
  private pending: Entry[] = [];
  private sending: Entry[] = [];
  private stamp: EditStamp | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private since = 0;
  private draining: Promise<boolean> | null = null;

  constructor(
    private readonly send: (stamp: EditStamp, ops: SetEdit[]) => Promise<EditStamp>,
    private readonly changed: (ops: SetEdit[], stamp: EditStamp | null) => void,
    private readonly failed: (error: unknown) => void,
    private readonly delay = 200,
    private readonly maxWait = 800,
  ) {}

  get active(): boolean { return this.pending.length + this.sending.length > 0; }

  enqueue(stamp: EditStamp, ops: SetEdit[]): Promise<boolean> {
    if (!ops.length) return Promise.resolve(true);
    if (this.stamp && (this.stamp.session !== stamp.session || this.stamp.version !== stamp.version)) {
      this.failed(new Error("stale-edit"));
      return Promise.resolve(false);
    }
    this.stamp ??= { ...stamp };
    const snapshot = JSON.parse(JSON.stringify(ops)) as SetEdit[];
    const result = new Promise<boolean>(done => { this.pending.push({ ops: snapshot, done }); });
    this.publish();
    if (!this.draining) this.schedule();
    return result;
  }

  private publish(): void {
    this.changed(mergeSetEdits([...this.sending, ...this.pending].flatMap(e => e.ops)), this.stamp);
  }

  private schedule(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    const now = Date.now();
    if (!this.since) this.since = now;
    this.timer = setTimeout(() => { void this.flush(); }, Math.max(0, Math.min(this.delay, this.maxWait - (now - this.since))));
  }

  flush(): Promise<boolean> {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.since = 0;
    if (this.draining) return this.draining;
    if (!this.active) return Promise.resolve(true);
    this.draining = Promise.resolve().then(() => this.drain()).finally(() => {
      this.draining = null;
      if (this.pending.length) this.schedule();
    });
    return this.draining;
  }

  private async drain(): Promise<boolean> {
    while (this.pending.length) {
      this.sending = this.pending;
      this.pending = [];
      try {
        const stamp = this.stamp!;
        const next = await this.send(stamp, mergeSetEdits(this.sending.flatMap(e => e.ops)));
        if (next.session !== stamp.session) throw new Error("stale-edit");
        this.stamp = next;
        for (const entry of this.sending) entry.done(true);
        this.sending = [];
        if (!this.pending.length) this.stamp = null;
        this.publish();
      } catch (error) {
        // Later edits depend on the failed optimistic state: roll them back too.
        for (const entry of [...this.sending, ...this.pending]) entry.done(false);
        this.sending = [];
        this.pending = [];
        this.stamp = null;
        this.publish();
        this.failed(error);
        return false;
      }
    }
    return true;
  }
}
