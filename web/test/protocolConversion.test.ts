import { describe, expect, it } from "vitest";
import { decodeJ1939, protocolConversionOps } from "../src/protocolConversion";
import type { ResolvedFrame } from "../src/types";
const bp = ["buses", 0];
const fp = [...bp, "devices", 0, "frames", 0];
const frame = { name: "status", pgn: 0xffb0, priority: 6, signals: [{ name: "x", spn: 12 }] };
const rf = { path: fp, name: "status", can_id: 0x18ffb0ef, extended: true, length: 8, type: "raw",
  direction: "tx", device: "VCU", sender: "VCU", receivers: ["BMS"], signals: [] } as unknown as ResolvedFrame;
const resolved = (f = rf) => new Map([[fp.join("/"), f]]);
const map = (protocol: string, f = frame) => ({ buses: [{ protocol, devices: [{ name: "VCU", address: 0xef, frames: [f] }] }] });
describe("protocol conversion", () => {
  it("decodes PDU1 and PDU2, including data-page bits", () => {
    expect(decodeJ1939(0x18ea4217)).toEqual({ pgn: 0xea00, priority: 6, sa: 0x17, da: 0x42 });
    expect(decodeJ1939(0x19f23417)).toEqual({ pgn: 0x1f234, priority: 6, sa: 0x17, da: null });
  });
  it("freezes J1939 ID and removes incompatible fields", () => {
    const ops = protocolConversionOps(map("j1939"), bp, "can", resolved());
    expect(ops).toContainEqual({ op: "set", path: [...fp, "id"], value: 0x18ffb0ef });
    expect(ops).toContainEqual({ op: "set", path: [...fp, "extended"], value: true });
    expect(ops).toContainEqual({ op: "remove", path: [...fp, "pgn"] });
    expect(ops).toContainEqual({ op: "remove", path: [...fp, "signals", 0, "spn"] });
    expect(ops).toContainEqual({ op: "remove", path: [...bp, "devices", 0, "address"] });
    expect(ops.at(-1)).toEqual({ op: "set", path: [...bp, "protocol"], value: "can" });
  });
  it("derives J1939 fields without replacing explicit IDs", () => {
    const ops = protocolConversionOps(map("can"), bp, "j1939", resolved());
    expect(ops).toContainEqual({ op: "set", path: [...fp, "pgn"], value: 0xffb0 });
    expect(ops).toContainEqual({ op: "set", path: [...bp, "devices", 0, "address"], value: 0xef });
    expect(ops).toContainEqual({ op: "set", path: [...fp, "id"], value: 0x18ffb0ef });
  });
  it("rejects standard IDs for J1939 and unresolved IDs", () => {
    expect(() => protocolConversionOps(map("can"), bp, "j1939", resolved({ ...rf, extended: false, can_id: 0x123 }))).toThrow();
    expect(() => protocolConversionOps(map("j1939"), bp, "can", resolved({ ...rf, can_id: null }))).toThrow();
  });
  it("does not guess CANopen functions", () => {
    const ops = protocolConversionOps(map("can"), bp, "canopen", resolved());
    expect(ops.some(o => o.path.at(-1) === "canopen" && o.op === "set")).toBe(false);
  });
});
