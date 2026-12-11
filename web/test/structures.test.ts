import { describe, expect, it } from "vitest";
import { addStructureValueOps, bindingStructureNames, effectiveStructure, planStructureRemoval, structureNames, structureRemovalOps } from "../src/structures";
import { projectEdits, type QueuedEdit } from "../src/editQueue";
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

describe("delete shared definitions", () => {
  const p = ["buses", 0] as Path;
  const signal = { name: "status", encoding: "enum", byte: 0, bit_length: 8, values: "structure:mode" };
  function example() {
    return { buses: [{ protocol: "can", name: "CAN1", structures: { mode: { kind: "enum", values: { 0: "OFF", 1: "ON", 2: "FAULT" } } },
      frames: [{ name: "Global", signals: [signal] }],
      devices: [{ name: "VCU", structures: { mode: { excluded: [2], values: { 1: { name: "RUN", description: "running" } } } },
        frames: [{ name: "Status", signals: [signal] }] },
        { name: "HCU", structures: { mode: { values: {}, excluded: [0, 1] } },
          frames: [{ name: "Status", signals: [signal] }] }] },
      { protocol: "can", name: "CAN2", structures: { mode: { values: { 9: "OTHER" } } },
        frames: [{ name: "Other", signals: [signal] }] }] };
  }
  const run = (data: any, owner: Path, name: string, mode: "independent" | "clear") =>
    projectEdits(data, structureRemovalOps(planStructureRemoval(data, owner, name), mode) as QueuedEdit[]);
  it("materializes different effective values for each owner and removes all same-name definitions only on the bus", () => {
    const original = example();
    const plan = planStructureRemoval(original, p, "mode");
    expect(plan.references).toHaveLength(3);
    expect(plan.nodeCount).toBe(2);
    const next = run(original, p, "mode", "independent");
    const b = next.buses[0];
    expect(b.frames[0].signals[0].values).toEqual({ 0: "OFF", 1: "ON", 2: "FAULT" });
    expect(b.devices[0].frames[0].signals[0].values).toEqual({ 0: "OFF", 1: { name: "RUN", description: "running" } });
    expect(b.devices[1].frames[0].signals[0].values).toEqual({ 2: "FAULT" });
    expect(b.structures.mode).toBeUndefined();
    expect(b.devices.every((d: any) => !d.structures.mode)).toBe(true);
    expect(bindingStructureNames(next, device(0))).not.toContain("mode");
    expect(next.buses[1]).toEqual(original.buses[1]);
    expect(original.buses[0].structures.mode).toBeDefined();
  });
  it("clears the reference and keeps the signal and layout", () => {
    const next = run(example(), p, "mode", "clear");
    expect(next.buses[0].frames[0].signals[0]).toEqual({ name: "status", encoding: "enum", byte: 0, bit_length: 8 });
  });
  it("deleting a device definition opts out of inheritance without touching siblings", () => {
    const original = example(), next = run(original, device(0), "mode", "independent");
    expect(bindingStructureNames(next, device(0))).not.toContain("mode");
    expect(next.buses[0].devices[0].structures.mode).toEqual({ kind: "enum", enabled: false, values: {} });
    const originalSibling = original.buses[0].devices?.[1];
    expect(originalSibling).toBeDefined();
    expect(next.buses[0].devices[1]).toEqual(originalSibling);
    expect(next.buses[0].structures).toEqual(original.buses[0].structures);
  });
  it("converts bit masks to flags, including descriptions and node exclusions", () => {
    const data = { buses: [{ protocol: "can", structures: { faults: { kind: "bitmask", values: { 1: "A", 4: { name: "C", description: { zh: "故障" } }, 8: "D" } } },
      devices: [{ name: "VCU", structures: { faults: { excluded: [8] } }, frames: [{ name: "Status", signals: [
        { name: "word", encoding: "bitfield", start_bit: 8, bit_length: 16, values: "structure:faults" }
      ] }] }] }] };
    const next = run(data, p, "faults", "independent");
    expect(next.buses[0].devices[0].frames[0].signals[0]).toEqual({
      name: "word", encoding: "bitfield", start_bit: 8, bit_length: 16,
      flags: [{ bit: 0, name: "A" }, { bit: 2, name: "C", description: { zh: "故障" } }],
    });
    const clear = run(data, p, "faults", "clear");
    expect(clear.buses[0].devices[0].frames[0].signals[0]).toEqual({
      name: "word", encoding: "bitfield", start_bit: 8, bit_length: 16,
    });
  });
  it("hides legacy exclusion-only remnants, disabled presets and device-only bus examples from binding", () => {
    const data = { buses: [{ protocol: "canopen", structures: { mode: { enabled: false, values: { 1: "ON" } },
      states: { enabled: false } }, devices: [{ structures: { mode: { values: {}, excluded: [1] }, local: { values: { 1: "LOCAL" } } } }] }] };
    expect(bindingStructureNames(data, device(0))).toEqual(["local"]);
    expect(bindingStructureNames(data, p)).toEqual([]);
    expect(structureNames(data, device(0))).not.toContain("mode");
    expect(structureNames(data, device(0))).not.toContain("states");
  });
  it("hides old empty inherited node entries even when every bus value had been selected", () => {
    const data = { buses: [{ protocol: "can", structures: { mode: { enabled: false, values: { 1: "ON" } } },
      devices: [{ structures: { mode: { values: {}, excluded: [], enabled: true }, fresh: { values: {}, enabled: true } } }] }] };
    expect(bindingStructureNames(data, device(0))).toEqual(["fresh"]);
    expect(structureNames(data, device(0))).not.toContain("mode");
  });
  it("does not revive a deleted custom definition or a built-in preset", () => {
    const data = { buses: [{ protocol: "canopen", structures: { states: { values: { 5: "RUN" } } },
      devices: [{ structures: { states: { excluded: [5] } } }] }] };
    const next = run(data, p, "states", "clear");
    expect(bindingStructureNames(next, p)).not.toContain("states");
    expect(bindingStructureNames(next, device(0))).not.toContain("states");
    expect(structureNames(next, device(0))).not.toContain("states");
    expect(next.buses[0].structures.states).toEqual({ kind: "enum", enabled: false, values: {} });
    expect(next.buses[0].devices[0].structures.states).toBeUndefined();
  });
  it("finds references in flag values and SDO values; protects locks and unresolved conversion", () => {
    const data = { buses: [{ protocol: "can", structures: { mode: { values: { 1: "ON" } } },
      frames: [{ name: "Status", signals: [{ name: "word", encoding: "bitfield", flags: [{ bit: 0, name: "flag", values: "structure:mode" }] }],
        sdo: [{ name: "read", value: { name: "object", encoding: "enum", values: "structure:mode" } }] }] }] };
    expect(planStructureRemoval(data, p, "mode").references.map(r => r.kind)).toEqual(["flag", "sdo"]);
    const next = run(data, p, "mode", "independent");
    expect(next.buses[0].frames[0].signals[0].flags[0].values).toEqual({ 1: "ON" });
    expect(next.buses[0].frames[0].sdo[0].value.values).toEqual({ 1: "ON" });
    const locked = { ...data, buses: [{ ...data.buses[0], structures: { mode: { values: { 1: "ON" }, locked: [1] } } }] };
    expect(() => planStructureRemoval(locked, p, "mode")).toThrow("locked structure");
    const disabled = { ...data, buses: [{ ...data.buses[0], structures: { mode: { enabled: false } } }] };
    const plan = planStructureRemoval(disabled, p, "mode");
    expect(plan.canConvert).toBe(false);
    expect(() => structureRemovalOps(plan, "independent")).toThrow("unresolved structure");
    expect(structureRemovalOps(plan, "clear")).toHaveLength(3);
  });
});
