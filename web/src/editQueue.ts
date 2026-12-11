import type { Op, Path } from "./types";

export type SetEdit = Extract<Op, { op: "set" }>;
export type QueuedEdit = Extract<Op, { op: "set" | "remove" | "insert" | "rename_key" }>;
export type EditStamp = { session: number; version: number };
type Entry<T extends QueuedEdit> = { ops: T[]; done: (ok: boolean) => void };
const keyOf = (path: Path) => JSON.stringify(path.map(String));
const prefix = (a: Path, b: Path) => a.length <= b.length && a.every((p, i) => String(p) === String(b[i]));

/** Structural operations and overlapping parent/child paths are ordering barriers. */
export function compactEdits<T extends QueuedEdit>(ops: readonly T[]): T[] {
  const out: T[] = [];
  const candidates = new Map<string, number>();
  for (const op of ops) {
    if (op.op !== "set") {
      candidates.clear();
      out.push(op);
      continue;
    }
    const key = keyOf(op.path);
    for (const [other, index] of candidates) {
      if (other !== key && (prefix(out[index].path, op.path) || prefix(op.path, out[index].path)))
        candidates.delete(other);
    }
    const index = candidates.get(key);
    if (index === undefined) {
      candidates.set(key, out.length);
      out.push(op);
    } else out[index] = op;
  }
  return out;
}
export function mergeSetEdits(ops: readonly SetEdit[]): SetEdit[] { return compactEdits(ops); }

/** Copy only the changed branches, never mutate the confirmed state. */
function updateAt(root: any, path: Path, update: (value: any) => any): any {
  if (!path.length) return update(root);
  const [key, ...tail] = path;
  const out: any = Array.isArray(root) ? root.slice() : { ...(root ?? {}) };
  out[key] = updateAt(root?.[key], tail, update);
  return out;
}
function at(root: any, path: Path): any {
  return path.reduce((value, key) => value?.[key], root);
}
function removeAt(root: any, path: Path): any {
  const parent = path.slice(0, -1), key = path[path.length - 1];
  if (at(root, parent) == null) return root;
  return updateAt(root, parent, old => {
    if (Array.isArray(old)) {
      const list = old.slice();
      list.splice(Number(key), 1);
      return list;
    }
    const result = { ...old };
    delete result[key];
    return result;
  });
}
export function projectEdits<T>(data: T, ops: readonly QueuedEdit[]): T {
  return ops.reduce((current, op) => {
    switch (op.op) {
      case "set":
        if ((op.value === null || op.value === "") && !Array.isArray(at(current, op.path.slice(0, -1))))
          return removeAt(current, op.path);
        return updateAt(current, op.path, () => op.value);
      case "remove":
        return removeAt(current, op.path);
      case "insert":
        return updateAt(current, op.path, old => {
          const list = Array.isArray(old) ? old.slice() : [];
          list.splice(op.index ?? list.length, 0, op.value);
          return list;
        });
      case "rename_key":
        return updateAt(current, op.path.slice(0, -1), old => {
          const key = String(op.path[op.path.length - 1]), next = String(op.new_key);
          if (key === next || old == null || !Object.hasOwn(old, key)) return old;
          return Object.fromEntries(Object.entries(old).map(([k, value]) => [k === key ? next : k, value]));
        });
    }
  }, data);
}

/** One document/version at a time. Never redirect a stale request to another document. */
export class SetEditQueue<T extends QueuedEdit = SetEdit> {
  private pending: Entry<T>[] = [];
  private sending: Entry<T>[] = [];
  private stamp: EditStamp | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private since = 0;
  private draining: Promise<boolean> | null = null;

  constructor(
    private readonly send: (stamp: EditStamp, ops: T[]) => Promise<EditStamp>,
    private readonly changed: (ops: T[], stamp: EditStamp | null) => void,
    private readonly failed: (error: unknown) => void,
    private readonly delay = 200,
    private readonly maxWait = 800,
  ) {}

  get active(): boolean { return this.pending.length + this.sending.length > 0; }

  enqueue(stamp: EditStamp, ops: T[]): Promise<boolean> {
    if (!ops.length) return Promise.resolve(true);
    if (this.stamp && (this.stamp.session !== stamp.session || this.stamp.version !== stamp.version)) {
      this.failed(new Error("stale-edit"));
      return Promise.resolve(false);
    }
    this.stamp ??= { ...stamp };
    const snapshot = JSON.parse(JSON.stringify(ops)) as T[];
    const result = new Promise<boolean>(done => { this.pending.push({ ops: snapshot, done }); });
    this.publish();
    if (!this.draining) this.schedule();
    return result;
  }

  private publish(): void {
    this.changed(compactEdits([...this.sending, ...this.pending].flatMap(e => e.ops)), this.stamp);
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
        const next = await this.send(stamp, compactEdits(this.sending.flatMap(e => e.ops)));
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
