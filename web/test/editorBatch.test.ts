import { describe, expect, it } from "vitest";
import { editLocalizedText, implicitReceiverNames, isQueuedProperty, receiverOps, visibleReceiverNames } from "../src/editorBatch";
import { projectEdits, compactEdits } from "../src/editQueue";
import type { Path } from "../src/types";

describe("receiver and property batching", () => {
  it("keeps implicit RX owner, excludes the sender and preserves other selections during fast clicks", () => {
    const path: Path = ["buses", 0, "frames", 0];
    const source = { buses: [{ frames: [{ receivers: ["HCU"] }] }] };
    const implicit = implicitReceiverNames(["HCU", "ICU"], ["HCU"], "ICU");
    const first = receiverOps(path, ["HCU"], ["HCU", "BMS"], implicit, "VCU");
    const second = receiverOps(path, ["HCU", "BMS"], ["BMS", "MCU", "VCU", "ICU"], implicit, "VCU");
    const combined = projectEdits(source, compactEdits([...first, ...second]));
    expect(combined.buses[0].frames[0].receivers).toEqual(["BMS", "MCU"]);
    expect(visibleReceiverNames(["BMS", "MCU"], implicit, "VCU")).toEqual(["ICU", "BMS", "MCU"]);
    expect(projectEdits(combined, receiverOps(path, ["BMS", "MCU"], [], implicit, "VCU")).buses[0].frames[0])
      .toEqual({});
  });
  it("preserves an explicitly written implicit receiver when clearing editable choices", () => {
    expect(receiverOps(["frame"], ["ICU", "HCU"], [], ["ICU"], "VCU")).toEqual([
      { op: "set", path: ["frame", "receivers"], value: ["ICU"] },
    ]);
  });
  it("does not enqueue protocol identity, layout or encoding changes", () => {
    for (const key of ["id", "pgn", "priority", "destination", "sender", "extended", "name"])
      expect(isQueuedProperty("frame", key)).toBe(false);
    for (const key of ["encoding", "byte_order", "start_bit", "bit_length", "name"])
      expect(isQueuedProperty("signal", key)).toBe(false);
    for (const key of ["factor", "offset", "min", "max", "initial", "unit", "description"])
      expect(isQueuedProperty("signal", key)).toBe(true);
    for (const key of ["cycle_ms", "trigger", "inhibit_ms", "timeout_ms", "receivers", "description", "length"])
      expect(isQueuedProperty("frame", key)).toBe(true);
  });
});

describe("localized table text", () => {
  it("keeps other translations while changing or clearing the current language", () => {
    const old = { en: "Fault", zh: "故障", ru: "Ошибка" };
    expect(editLocalizedText(old, "zh", "报警")).toEqual({ en: "Fault", zh: "报警", ru: "Ошибка" });
    expect(editLocalizedText(old, "zh", "")).toEqual({ en: "Fault", ru: "Ошибка" });
    expect(old.zh).toBe("故障");
    expect(editLocalizedText({ zh: "故障" }, "zh", "")).toBeNull();
  });
});
