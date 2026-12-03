import { describe, expect, it } from "vitest";
import { encodeJ1939, linkedFrameOps, physicalRange } from "../src/linkedFrame";
import type { ResolvedFrame } from "../src/types";
const fp = ["buses", 0, "frames", 0];
const rf = { can_id: 0x18ffb0ef, extended: true } as ResolvedFrame;
const f = { id: 0x18ffb0ef, extended: true, pgn: 0xffb0, priority: 6 };
const set = (key: string, value: unknown) => ({ op: "set", path: [...fp, key], value });
describe("linked J1939 fields", () => {
  it("updates ID and PGN in both directions", () => {
    expect(linkedFrameOps(fp, f, rf, "pgn", 0xffa1)).toContainEqual(set("id", 0x18ffa1ef));
    const ops = linkedFrameOps(fp, f, rf, "id", 0x0cea42ef);
    expect(ops).toContainEqual(set("pgn", 0xea00));
    expect(ops).toContainEqual(set("priority", 3));
    expect(ops).toContainEqual(set("destination", 0x42));
  });
  it("preserves source and calculates priority, PDU1 DA and standalone SA", () => {
    expect(linkedFrameOps(fp, f, rf, "priority", 3)).toContainEqual(set("id", 0x0cffb0ef));
    expect(linkedFrameOps(fp, f, rf, "pgn", 0xea00)).toContainEqual(set("id", 0x18eaffef));
    expect(linkedFrameOps(fp, f, rf, "sa", 0xf4)).toContainEqual(set("id", 0x18ffb0f4));
    expect(encodeJ1939(0xea00, 6, 0xef, 0x42)).toBe(0x18ea42ef);
    expect(() => linkedFrameOps(fp, f, rf, "pgn", 0xea42)).toThrow();
  });
  it("keeps computed addressing and rejects a mismatched node SA", () => {
    const computed = { pgn: 0xffb0, priority: 6 };
    expect(linkedFrameOps(fp, computed, rf, "priority", 3, 0xef).some(o => o.path.at(-1) === "id")).toBe(false);
    expect(() => linkedFrameOps(fp, computed, rf, "id", 0x18ffb0f4, 0xef)).toThrow();
  });
  it("does not allow a high ID to be marked standard", () => {
    expect(() => linkedFrameOps(fp, f, rf, "extended", false)).toThrow();
    const ops = linkedFrameOps(fp, f, rf, "id", 0x123);
    expect(ops).toContainEqual(set("extended", false));
    expect(ops).toContainEqual({ op: "remove", path: [...fp, "pgn"] });
    expect(linkedFrameOps(fp, { id: 0x123, extended: true }, { ...rf, can_id: 0x123 }, "extended", false)).toContainEqual(set("extended", false));
  });
});
describe("physical range", () => {
  it("handles signed representations and negative scaling", () => {
    expect(physicalRange(8, "unsigned", 0.5, -10)).toEqual([-10, 117.5]);
    expect(physicalRange(8, "twos_complement", 1, 0)).toEqual([-128, 127]);
    expect(physicalRange(8, "ones_complement", 1, 0)).toEqual([-127, 127]);
    expect(physicalRange(8, "sign_magnitude", -2, 10)).toEqual([-244, 264]);
    expect(physicalRange(32, "float", 1, 0)).toBeNull();
    expect(physicalRange(8, "unsigned", 0, 0)).toBeNull();
  });
});
