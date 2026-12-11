import type { Diagnostic, NameConflict, Op, Path } from "./types";

const key = (path: Path) => JSON.stringify(path.map(String));
export function conflictIndex(groups: NameConflict[]): Map<string, NameConflict> {
  const index = new Map<string, NameConflict>();
  for (const group of groups)
    for (const variant of group.variants)
      for (const occurrence of variant.occurrences) index.set(key(occurrence.node), group);
  return index;
}
export function diagnosticConflict(index: Map<string, NameConflict>, d: Diagnostic): NameConflict | undefined {
  return d.code === "name-inconsistent" ? index.get(key(d.node)) : undefined;
}
export function unifyNameOps(group: NameConflict, target: string): Op[] {
  if (group.unresolved || group.duplicate || !group.variants.some(v => v.name === target && v.valid)) return [];
  const seen = new Set<string>();
  return group.sources.flatMap(source => {
    const id = key(source.node);
    if (source.name === target || seen.has(id)) return [];
    seen.add(id);
    return [{ op: "set" as const, path: source.node, value: target }];
  });
}
