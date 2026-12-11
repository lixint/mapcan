import { describe, expect, it } from "vitest";
import { addStructureValueOps, effectiveStructure } from "../src/structures";
import type { Path } from "../src/types";

const bus: Path = ["buses", 0];
const device = (i: number): Path => [...bus, "devices", i];
const name = "mode";

describe("new shared values", () => {
  it("excludes the new bus value from existing nodes without changing existing values or locks", () => {
    const data = { buses: [{ structures: { mode: { kind: "enum", values: { 0: "OFF", 1: "ON" }, locked: [0] } },
      devices: [{ name: "VCU" }, { name: "HCU", structures: { mode: { enabled: false, excluded: [1], values: { 3: "LOCAL" } } } }] }] };
    const ops = addStructureValueOps(data, bus, name, 2, "FAULT");
    expect(ops).toEqual([
      { op: "set", path: [...bus, "structures", name], value: { kind: "enum", values: { 0: "OFF", 1: "ON", 2: "FAULT" }, locked: [0] } },
      { op: "set", path: [...device(0), "structures", name], value: { kind: "enum", values: {}, excluded: [2] } },
      { op: "set", path: [...device(1), "structures", name], value: { kind: "enum", enabled: false, values: { 3: "LOCAL" }, excluded: [1, 2] } },
    ]);
    expect(data.buses[0].structures.mode.values).toEqual({ 0: "OFF", 1: "ON" });
  });
  it("leaves other nodes unchanged when adding a device-local value", () => {
    const data = { buses: [{ structures: { mode: { kind: "enum", values: { 0: "OFF" } } }, devices: [{ name: "VCU" }, { name: "HCU" }] }] };
    expect(addStructureValueOps(data, device(0), name, 2, "FAULT")).toEqual([
      { op: "set", path: [...device(0), "structures", name], value: { kind: "enum", values: { 2: "FAULT" } } },
    ]);
  });
  it("forces a locked value on excluded nodes and restores the exclusion when unlocked", () => {
    const data = { buses: [{ structures: { mode: { kind: "enum", values: { 2: "FAULT" }, locked: [2] } }, devices: [{ structures: { mode: { excluded: [2] } } }] }] };
    expect(effectiveStructure(data, device(0), name)?.values).toEqual({ 2: "FAULT" });
    data.buses[0].structures.mode.locked = [];
    expect(effectiveStructure(data, device(0), name)?.values).toEqual({});
  });
});
