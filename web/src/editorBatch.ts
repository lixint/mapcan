import type { Path } from "./types";
import type { QueuedEdit } from "./editQueue";

const ordinary = new Set(["title", "description", "comment"]);
const signal = new Set(["factor", "offset", "unit", "min", "max", "initial", "invalid_raw", "value_format", "spn"]);
const frame = new Set(["cycle_ms", "trigger", "inhibit_ms", "timeout_ms", "receivers", "length"]);
/** Keep layout, encoding, name/reference and J1939 identity changes on the original atomic path. */
export function isQueuedProperty(kind: string, key: string): boolean {
  return (kind === "signal" && (ordinary.has(key) || signal.has(key))) ||
    (kind === "frame" && (ordinary.has(key) || frame.has(key)));
}

export function implicitReceiverNames(resolved: readonly string[], confirmed: readonly string[],
                                      rxOwner: string | null): string[] {
  return [...new Set([...resolved.filter(name => !confirmed.includes(name)), ...(rxOwner ? [rxOwner] : [])])];
}
export function visibleReceiverNames(explicit: readonly string[], implicit: readonly string[],
                                     sender: string | null): string[] {
  return [...new Set([...implicit, ...explicit])].filter(name => name !== sender);
}
/** Preserve existing written implicit entries; never invent or remove implicit relationships in a checkbox edit. */
export function receiverSelection(current: readonly string[], chosen: readonly string[],
                                  implicit: readonly string[], sender: string | null): string[] {
  return [...new Set([...current.filter(n => implicit.includes(n)), ...chosen.filter(n => !implicit.includes(n))])]
    .filter(n => n !== sender);
}
export function receiverOps(path: Path, current: readonly string[], chosen: readonly string[],
                            implicit: readonly string[], sender: string | null): QueuedEdit[] {
  const selected = receiverSelection(current, chosen, implicit, sender);
  return [{ op: "set", path: [...path, "receivers"], value: selected.length ? selected : null }];
}

/** Only the current document language changes; an empty edit removes that translation. */
export function editLocalizedText(old: unknown, language: string, text: string): unknown {
  if (old && typeof old === "object" && !Array.isArray(old)) {
    const next = { ...old } as Record<string, unknown>;
    if (text) next[language] = text; else delete next[language];
    return Object.keys(next).length ? next : null;
  }
  return text || null;
}
