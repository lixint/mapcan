import { describe, expect, it } from "vitest";
import { conflictIndex, diagnosticConflict, unifyNameOps } from "../src/nameConflicts";
import type { Diagnostic, NameConflict } from "../src/types";

const group: NameConflict = {
  key: "OFF", preferred: "OFF", unresolved: 0, duplicate: false,
  variants: [
    { name: "OFF", valid: true, occurrences: [{ node: ["buses", 0, "frames", 0, "signals", 0, "values", 2], label: "A", value: "2", source_id: "0" }] },
    { name: "Off", valid: true, occurrences: [
      { node: ["buses", 0, "frames", 1, "signals", 0, "values", 1], label: "B", value: "1", source_id: "1" },
      { node: ["buses", 0, "frames", 2, "signals", 0, "values", 1], label: "C", value: "1", source_id: "1" },
    ] },
  ],
  sources: [
    { id: "0", name: "OFF", node: ["value_tables", "a", 2], label: "a", value: "2", file: null, line: 1 },
    { id: "1", name: "Off", node: ["buses", 0, "structures", "b", "values", 1, "name"], label: "b", value: "1", file: "b.yaml", line: 2 },
  ],
};
describe("enum name conflicts", () => {
  it("finds the group by diagnostic path, not translated message text", () => {
    const diagnostic: Diagnostic = {
      code: "name-inconsistent", level: "warning", message: "translated", node: group.variants[1].occurrences[0].node,
      file: null, line: null, column: null, path: "",
    };
    expect(diagnosticConflict(conflictIndex([group]), diagnostic)).toBe(group);
    expect(diagnosticConflict(conflictIndex([group]), { ...diagnostic, code: "name-style" })).toBeUndefined();
  });
  it("renames a shared source only once, without modifying numeric keys or descriptions", () => {
    expect(unifyNameOps(group, "OFF")).toEqual([{ op: "set", path: group.sources[1].node, value: "OFF" }]);
    expect(unifyNameOps(group, "Off")).toEqual([{ op: "set", path: group.sources[0].node, value: "Off" }]);
    expect(unifyNameOps({ ...group, sources: [...group.sources, group.sources[1]] }, "OFF")).toHaveLength(1);
  });
  it("blocks unsafe or nonexistent target spellings and ambiguous sources", () => {
    expect(unifyNameOps(group, "arbitrary")).toEqual([]);
    expect(unifyNameOps({ ...group, unresolved: 1 }, "OFF")).toEqual([]);
    expect(unifyNameOps({ ...group, duplicate: true }, "OFF")).toEqual([]);
  });
});
