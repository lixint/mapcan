// Editor-only J1939 linking. Do not change the serialized map schema.
import { decodeJ1939 } from "./protocolConversion";
import type { Data } from "./model";
import type { Op, Path, ResolvedFrame } from "./types";
import { t } from "./i18n";

const pdu1 = (pgn: number) => ((pgn >>> 8) & 255) < 240;

export function encodeJ1939(pgn: number, priority: number, sa: number, da = 255): number {
  const field = pdu1(pgn) ? (pgn & 0x3ff00) | da : pgn;
  return ((priority << 26) | (field << 8) | sa) >>> 0;
}

function checked(value: unknown, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max)
    throw new Error(t("{field} must be an integer from 0 to {max}.", { field: label, max }));
  return value;
}

export function linkedFrameOps(path: Path, frame: Data, resolved: ResolvedFrame | undefined,
                               key: string, value: unknown, nodeAddress?: number): Op[] {
  const ops: Op[] = [];
  const set = (k: string, v: unknown) => ops.push({ op: "set", path: [...path, k], value: v });
  const remove = (k: string) => { if (frame[k] != null) ops.push({ op: "remove", path: [...path, k] }); };
  const currentId = resolved?.can_id ?? frame.id ?? (nodeAddress != null && typeof frame.pgn === "number" ?
    encodeJ1939(frame.pgn, frame.priority ?? 6, nodeAddress, frame.destination ?? 255) : null);
  const currentExtended = resolved?.extended ?? (frame.id == null || !!frame.extended);
  const standard = (id: number) => {
    set("id", id); set("extended", false);
    for (const k of ["pgn", "priority", "destination"]) remove(k);
    // A standard frame has no J1939 signal SPNs.
    if ((frame.signals ?? []).some((s: Data) => s.spn != null))
      throw new Error(t("Remove the signal SPNs before switching this frame to an 11-bit ID."));
  };
  if (key === "extended" && !value) {
    if (currentId == null || currentId > 0x7ff)
      throw new Error(t("Enter an 11-bit CAN ID (0x000–0x7FF) before clearing the 29-bit flag."));
    standard(currentId);
    return ops;
  }
  let id: number;
  if (key === "id") {
    id = checked(value, 0x1fffffff, "CAN ID");
    // A low ID replacing a high ID is a standard frame unless the user re-enables the extended flag.
    if (id <= 0x7ff && (!currentExtended || currentId == null || currentId > 0x7ff)) {
      standard(id); return ops;
    }
  } else if (key === "extended") {
    id = checked(currentId, 0x1fffffff, "CAN ID");
  } else {
    if (!currentExtended || currentId == null)
      throw new Error(t("Set a valid 29-bit CAN ID before editing J1939 addressing."));
    const old = decodeJ1939(currentId);
    const pgn = key === "pgn" ? checked(value, 0x3ffff, "PGN") : old.pgn;
    if (pdu1(pgn) && (pgn & 255))
      throw new Error(t("A PDU1 PGN must end in 00; enter the destination address separately."));
    const priority = key === "priority" ? checked(value ?? 6, 7, t("Priority")) : old.priority;
    const sa = key === "sa" ? checked(value, 255, "SA") : old.sa;
    const da = key === "destination" ? checked(value ?? 255, 255, "DA") : old.da ?? 255;
    id = encodeJ1939(pgn, priority, sa, da);
  }
  const decoded = decodeJ1939(id);
  if ((key === "id" || key === "sa" || key === "extended") &&
      nodeAddress != null && decoded.sa !== nodeAddress)
    throw new Error(t("The CAN ID source address differs from the sending node. Change the node address or select another sender first."));
  // Computed frames retain computed addressing when the sender address is known.
  // Explicit frames stay explicit, but every edit updates all stored addressing fields.
  if (frame.id == null && nodeAddress != null && decoded.sa === nodeAddress) remove("id");
  else set("id", id);
  set("extended", true);
  set("pgn", decoded.pgn);
  set("priority", decoded.priority);
  if (decoded.da == null) remove("destination"); else set("destination", decoded.da);
  return ops;
}

/** Same integer limits as mapcan.bits.raw_range; physical endpoints ordered for negative factors. */
export function physicalRange(length: number, representation: string, factor: number, offset: number): [number, number] | null {
  if (!Number.isInteger(length) || length < 1 || length > 64 || !Number.isFinite(factor) ||
      factor === 0 || !Number.isFinite(offset) || representation === "float") return null;
  const signed = representation !== "unsigned";
  if (!["unsigned", "twos_complement", "ones_complement", "sign_magnitude"].includes(representation)) return null;
  const hi = signed ? 2 ** (length - 1) - 1 : 2 ** length - 1;
  const lo = signed ? -(2 ** (length - 1)) + (representation === "twos_complement" ? 0 : 1) : 0;
  const a = lo * factor + offset, b = hi * factor + offset;
  return Number.isFinite(a) && Number.isFinite(b) ? [Math.min(a, b), Math.max(a, b)] : null;
}
