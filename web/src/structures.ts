import { getAt, isCanopen, type Data } from "./model";
import type { Op, Path } from "./types";

export interface ValueStructure {
  title?: string;
  kind?: "enum" | "bitmask";
  enabled?: boolean;
  values?: Record<string, string | { name: string; description?: string }>;
  locked?: number[];
  excluded?: number[];
}

// States of the device (device_state of its status byte, not the NMT states) and generic EMCY classes/codes of
// CiA 301. Profile-specific codes are user additions.
// Source of the codes: can-cia.org/can-knowledge/special-function-protocols.
export const TEMPLATES: Record<string, ValueStructure> = {
  states: { title: "States", kind: "enum", values: {
    0: "INIT", 1: "DISABLED", 2: "READY", 3: "STARTING", 4: "STANDBY", 5: "RUN", 6: "STOPPING", 7: "FAULT",
  } },
  eec: { title: "EEC", kind: "enum", values: {
    0x0000: "ERROR_RESET", 0x1000: "GENERIC_ERROR", 0x2000: "CURRENT", 0x2100: "CURRENT_INPUT",
    0x2200: "CURRENT_INTERNAL", 0x2300: "CURRENT_OUTPUT", 0x3000: "VOLTAGE", 0x3100: "VOLTAGE_MAINS",
    0x3200: "VOLTAGE_INTERNAL", 0x3300: "VOLTAGE_OUTPUT", 0x4000: "TEMPERATURE", 0x4100: "TEMPERATURE_AMBIENT",
    0x4200: "TEMPERATURE_DEVICE", 0x5000: "HARDWARE", 0x6000: "SOFTWARE", 0x6100: "SOFTWARE_INTERNAL",
    0x6200: "SOFTWARE_USER", 0x6300: "DATA_SET", 0x7000: "ADDITIONAL_MODULES", 0x8000: "MONITORING",
    0x8100: "COMMUNICATION", 0x8110: "CAN_OVERRUN", 0x8120: "CAN_ERROR_PASSIVE", 0x8130: "LIFE_GUARD_OR_HEARTBEAT",
    0x8140: "BUS_OFF_RECOVERY", 0x8150: "CAN_ID_COLLISION", 0x8200: "PROTOCOL", 0x8210: "PDO_LENGTH",
    0x8220: "PDO_LENGTH_EXCEEDED", 0x8230: "DAM_MPDO_DESTINATION", 0x8240: "UNEXPECTED_SYNC_LENGTH",
    0x8250: "RPDO_TIMEOUT", 0x9000: "EXTERNAL_ERROR", 0xf000: "ADDITIONAL_FUNCTIONS", 0xff00: "DEVICE_SPECIFIC",
  } },
};

export function structureNames(data: Data, owner: Path, includeDisabled = false): string[] {
  const bus = getAt(data, owner.slice(0, 2));
  const own = getAt(data, owner);
  const names = new Set([...isCanopen(bus) ? Object.keys(TEMPLATES) : [],
    ...Object.keys(bus?.structures ?? {}), ...Object.keys(own?.structures ?? {}),
    ...(owner.length === 2 ? (bus?.devices ?? []).flatMap((d: Data) => Object.keys(d?.structures ?? {})) : [])]);
  return [...names].filter((name) => includeDisabled || (effectiveStructure(data, owner, name) !== null && !isOrphanOverride(data, owner, name)));
}

export function effectiveStructure(data: Data, owner: Path, name: string): ValueStructure | null {
  const bus = getAt(data, owner.slice(0, 2));
  const base: ValueStructure | undefined = bus?.structures?.[name]?.enabled === false ? undefined : bus?.structures?.[name];
  const own: ValueStructure | undefined = owner.length === 4 ? getAt(data, owner)?.structures?.[name] : undefined;
  const locked = base?.locked ?? [];
  const template = isCanopen(bus) && bus?.structures?.[name]?.enabled !== false && Object.hasOwn(TEMPLATES, name) ? TEMPLATES[name] : undefined;
  if (own?.enabled === false && !locked.length) return null;
  if (owner.length === 2 && bus?.structures?.[name]?.enabled === false) return null;
  const deviceExample = owner.length === 2 ? (bus?.devices ?? []).find((d: Data, i: number) => d?.structures?.[name]?.enabled !== false && d?.structures?.[name] && !isOrphanOverride(data, [...owner, "devices", i], name))?.structures[name] : undefined;
  if (!base && !own && !template && !deviceExample) return null;
  // A template offers choices; it does not select them automatically.
  const values = { ...(base?.values ?? {}) };
  if (own) {
    for (const key of Object.keys(values)) {
      if (!locked.includes(Number(key)) && (own.enabled === false || own.excluded?.includes(Number(key)))) delete values[key];
    }
    if (own.enabled !== false) for (const [key, value] of Object.entries(own.values ?? {})) {
      if (!locked.includes(Number(key)) && !own.excluded?.includes(Number(key))) values[key] = value;
    }
  }
  return { title: deviceExample?.title, ...template, ...base, ...own, kind: base?.kind ?? own?.kind ?? template?.kind ?? deviceExample?.kind ?? "enum", values, locked };
}

export function structureOwner(path: Path): Path {
  return path[2] === "devices" ? path.slice(0, 4) : path.slice(0, 2);
}

/** Create a value and, for a bus definition, exclude it from each existing node in one undo step. */
export function addStructureValueOps(data: Data, owner: Path, name: string, code: number,
                                     value: NonNullable<ValueStructure["values"]>[string]): Op[] {
  const kind = effectiveStructure(data, owner, name)?.kind ?? "enum";
  const path: Path = [...owner, "structures", name];
  const previous: ValueStructure = getAt(data, path) ?? {};
  const ops: Op[] = [{ op: "set", path, value: { kind, ...previous, values: { ...previous.values, [code]: value } } }];
  if (owner.length === 2) {
    const devices = getAt(data, owner)?.devices ?? [];
    for (let i = 0; i < devices.length; i++) {
      const devicePath: Path = [...owner, "devices", i, "structures", name];
      const local: ValueStructure = getAt(data, devicePath) ?? {};
      ops.push({ op: "set", path: devicePath, value: { kind, values: {}, ...local,
        excluded: [...new Set([...(local.excluded ?? []), code])] } });
    }
  }
  return ops;
}

/** Exclusion-only entries left by older editors are not independently defined value tables. */
function isOrphanOverride(data: Data, owner: Path, name: string): boolean {
  if (owner.length !== 4) return false;
  const base = getAt(data, [...owner.slice(0, 2), "structures", name]) as ValueStructure | undefined;
  const own = getAt(data, [...owner, "structures", name]) as ValueStructure | undefined;
  if (!own || (base && base.enabled !== false) || Object.keys(own.values ?? {}).length || own.title) return false;
  // Older node records can have excluded: [] when every bus value was selected.
  // Do not let that empty inheritance record become a new definition after bus removal.
  return base?.enabled === false || Array.isArray(own.excluded);
}

/** Actual YAML resolution, without UI-only CANopen presets or device examples.
 * Mirrors src/mapcan/structures.py, including an empty but explicitly defined table.
 */
export function referenceStructure(data: Data, owner: Path, name: string): ValueStructure | null {
  const written = getAt(data, [...owner.slice(0, 2), "structures", name]) as ValueStructure | undefined;
  const base = written?.enabled === false ? undefined : written;
  const own = owner.length === 4
    ? getAt(data, [...owner, "structures", name]) as ValueStructure | undefined : undefined;
  const locked = base?.locked ?? [];
  if (own?.enabled === false && !locked.length) return null;
  if (!base && !own) return null;
  const values = { ...base?.values };
  if (own) {
    for (const key of Object.keys(values))
      if (!locked.includes(Number(key)) && (own.enabled === false || own.excluded?.includes(Number(key)))) delete values[key];
    if (own.enabled !== false)
      for (const [key, value] of Object.entries(own.values ?? {}))
        if (!locked.includes(Number(key)) && !own.excluded?.includes(Number(key))) values[key] = value;
  }
  return { ...base, ...own, kind: base ? base.kind ?? "enum" : own?.kind ?? "enum", values, locked };
}

/** Bind only real definitions; a CANopen preset must first be added in the structures tab. */
export function bindingStructureNames(data: Data, owner: Path): string[] {
  return structureNames(data, owner).filter(name =>
    referenceStructure(data, owner, name) !== null && !isOrphanOverride(data, owner, name));
}

export type StructureRemovalMode = "independent" | "clear";
export interface StructureReference {
  path: Path;
  owner: Path;
  name: string;
  kind: "signal" | "flag" | "sdo";
  structure: ValueStructure | null;
  encoding: string | undefined;
}
export interface StructureRemoval {
  references: StructureReference[];
  definitionOps: Op[];
  nodeCount: number;
  canConvert: boolean;
}

/** Positive single-bit masks, including keys beyond JS's safe integer range. */
function maskBit(key: string): number | null {
  try {
    let n = BigInt(key);
    if (n <= 0n || (n & (n - 1n)) !== 0n) return null;
    let bit = 0;
    while (n > 1n) { n >>= 1n; bit++; }
    return bit;
  } catch { return null; }
}

/** A bus tab owns all same-name definitions in that bus (including per-node overrides).
 * A device tab affects only that device. Preserve other buses and other names.
 */
export function planStructureRemoval(data: Data, owner: Path, name: string): StructureRemoval {
  const bp = owner.slice(0, 2);
  const bus = getAt(data, bp);
  if (!bus || (owner.length !== 2 && owner.length !== 4) || !getAt(data, owner))
    throw new Error("invalid structure owner");
  const base = bus.structures?.[name] as ValueStructure | undefined;
  if (base?.enabled !== false && base?.locked?.length) throw new Error("locked structure");
  const preset = isCanopen(bus) && Object.hasOwn(TEMPLATES, name);
  const owners: Path[] = owner.length === 2
    ? [bp, ...(bus.devices ?? []).map((_: Data, i: number) => [...bp, "devices", i] as Path)]
    : [owner.slice()];
  const references: StructureReference[] = [];
  const definitionOps: Op[] = [];
  let nodeCount = 0;
  const ref = `structure:${name}`;
  for (const op of owners) {
    const item = getAt(data, op);
    const structure = referenceStructure(data, op, name);
    const inspect = (value: Data, path: Path, kind: StructureReference["kind"], frame: Data) => {
      if (value?.values === ref) references.push({
        path, owner: op, kind, structure, encoding: value.encoding,
        name: [item.name, frame.name, value.name].filter(Boolean).join(" / "),
      });
    };
    for (const [fi, frame] of (item.frames ?? []).entries()) {
      const fp = [...op, "frames", fi];
      for (const [si, sig] of (frame.signals ?? []).entries()) {
        const sp = [...fp, "signals", si];
        inspect(sig, sp, "signal", frame);
        // The backend replaces the entire flags list when the parent resolves a bit mask.
        // Clearing or materializing that parent already removes these shadowed flags.
        if (!(sig.values === ref && (structure?.kind === "bitmask" || (!structure && sig.encoding === "bitfield"))))
          for (const [i, flag] of (sig.flags ?? []).entries()) inspect(flag, [...sp, "flags", i], "flag", frame);
      }
      for (const [ei, exchange] of (frame.sdo ?? []).entries())
        inspect(exchange.value, [...fp, "sdo", ei, "value"], "sdo", frame);
    }
    const local = item.structures?.[name] as ValueStructure | undefined;
    const p = [...op, "structures", name];
    if (op.length === 4 && local) nodeCount++;
    // A device inheriting a bus definition needs a minimal opt-out marker, otherwise
    // deleting its local override would immediately make the inherited definition reappear.
    const marker = owner.length === 4 && ((base && base.enabled !== false) || preset)
      || owner.length === 2 && op.length === 2 && preset;
    if (marker) definitionOps.push({ op: "set", path: p,
      value: { kind: local?.kind ?? base?.kind ?? TEMPLATES[name]?.kind ?? "enum", enabled: false, values: {} } });
    else if (local) definitionOps.push({ op: "remove", path: p });
  }
  const canConvert = references.every(r => r.structure !== null && (r.structure.kind !== "bitmask" ||
    Object.keys(r.structure.values ?? {}).every(key => maskBit(key) !== null)));
  return { references, definitionOps, nodeCount, canConvert };
}

/** Materialize the effective values before deleting their source; all ops form one transaction. */
export function structureRemovalOps(plan: StructureRemoval, mode: StructureRemovalMode): Op[] {
  if (mode === "independent" && !plan.canConvert) throw new Error("unresolved structure");
  const ops: Op[] = [];
  for (const r of plan.references) {
    const values = r.structure?.values ?? {};
    const maskSignal = r.kind === "signal" &&
      (r.structure?.kind === "bitmask" || (!r.structure && r.encoding === "bitfield"));
    const set = (key: string, value: unknown) => ops.push({ op: "set", path: [...r.path, key], value });
    if (maskSignal) {
      set("values", null);
      if (mode === "independent") {
        set("encoding", "bitfield");
        set("flags", Object.entries(values).map(([key, v]) => ({
          bit: maskBit(key)!, ...(typeof v === "string" ? { name: v } : {
            name: v.name, ...(v.description != null ? { description: v.description } : {}),
          }),
        })).sort((a, b) => a.bit - b.bit));
      } else set("flags", null);
    } else {
      set("values", mode === "independent" ? values : null);
      if (mode === "independent" && r.kind !== "flag") set("encoding", "enum");
    }
  }
  return [...ops, ...plan.definitionOps];
}
