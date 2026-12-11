import { afterEach, describe, expect, it, vi } from "vitest";
import { SetEditQueue, projectEdits, type SetEdit, type EditStamp } from "../src/editQueue";

const stamp = { session: 1, version: 0 };
const op = (key: string, value: unknown): SetEdit => ({ op: "set", path: ["structures", key], value });

afterEach(() => vi.useRealTimers());

describe("shared value edit queue", () => {
  it("shows edits immediately, merges repeated paths, and debounces the request", async () => {
    vi.useFakeTimers();
    const send = vi.fn(async (s: EditStamp, _ops: SetEdit[]) => ({ ...s, version: s.version + 1 }));
    let overlay: SetEdit[] = [];
    const q = new SetEditQueue(send, ops => { overlay = ops; }, vi.fn());
    const a = q.enqueue(stamp, [op("VCU", [1])]);
    const b = q.enqueue(stamp, [op("HCU", [2])]);
    const c = q.enqueue(stamp, [op("VCU", [1, 3])]);
    const original = { structures: { VCU: [], HCU: [] } };
    expect(projectEdits(original, overlay)).toEqual({ structures: { VCU: [1, 3], HCU: [2] } });
    expect(original.structures.VCU).toEqual([]);
    await vi.advanceTimersByTimeAsync(199);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await Promise.all([a, b, c])).toEqual([true, true, true]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(stamp, [op("VCU", [1, 3]), op("HCU", [2])]);
    expect(overlay).toEqual([]);
  });

  it("accepts clicks while sending and flush waits for the second batch", async () => {
    let release!: (s: EditStamp) => void;
    const send = vi.fn()
      .mockImplementationOnce(() => new Promise<EditStamp>(r => { release = r; }))
      .mockImplementationOnce(async (s: EditStamp) => ({ ...s, version: s.version + 1 }));
    const q = new SetEditQueue(send, vi.fn(), vi.fn());
    const a = q.enqueue(stamp, [op("VCU", [1])]);
    const done = q.flush();
    await Promise.resolve();
    const b = q.enqueue(stamp, [op("VCU", [1, 2])]);
    release({ session: 1, version: 1 });
    expect(await done).toBe(true);
    expect(await Promise.all([a, b])).toEqual([true, true]);
    expect(send.mock.calls[1]).toEqual([{ session: 1, version: 1 }, [op("VCU", [1, 2])]]);
  });

  it("rolls back the failed batch and edits that depend on it", async () => {
    let reject!: (e: Error) => void;
    const send = vi.fn(() => new Promise<EditStamp>((_r, fail) => { reject = fail; }));
    const failed = vi.fn();
    let overlay: SetEdit[] = [];
    const q = new SetEditQueue(send, ops => { overlay = ops; }, failed);
    const a = q.enqueue(stamp, [op("VCU", [1])]);
    const done = q.flush();
    await Promise.resolve();
    const b = q.enqueue(stamp, [op("HCU", [2])]);
    reject(new Error("offline"));
    expect(await done).toBe(false);
    expect(await Promise.all([a, b])).toEqual([false, false]);
    expect(overlay).toEqual([]);
    expect(q.active).toBe(false);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("rejects a different session and stale versions", async () => {
    const send = vi.fn(async (s: EditStamp) => ({ ...s, version: s.version + 1 }));
    const q = new SetEditQueue(send, vi.fn(), vi.fn());
    const a = q.enqueue(stamp, [op("VCU", [1])]);
    expect(await q.enqueue({ session: 2, version: 0 }, [op("VCU", [2])])).toBe(false);
    expect(await q.enqueue({ session: 1, version: 1 }, [op("VCU", [3])])).toBe(false);
    expect(await q.flush()).toBe(true);
    expect(await a).toBe(true);
    expect(send).toHaveBeenCalledWith(stamp, [op("VCU", [1])]);
  });
});
