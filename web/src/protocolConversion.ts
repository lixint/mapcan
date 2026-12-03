// Protocol changes are explicit, atomic migrations, never just a change to bus.protocol.
import { getAt, pathKey, type Data } from "./model";
import type { Op, Path, ResolvedFrame } from "./types";
import { t } from "./i18n";

export type BusProtocol = "can" | "j1939" | "canopen";

/** J1939: EDP/DP/PF/PS, with PS excluded for PDU1. */
export function decodeJ1939(id: number) {
  const field = (id >>> 8) & 0x3ffff;
  const pdu1 = ((field >>> 8) & 0xff) < 240;
  return { pgn: pdu1 ? field & 0x3ff00 : field, priority: (id >>> 26) & 7,
    sa: id & 0xff, da: pdu1 ? field & 0xff : null };
}

export function protocolConversionOps(data: Data, bp: Path, target: BusProtocol,
                                      resolved: ReadonlyMap<string, ResolvedFrame>): Op[] {
  const bus = getAt(data, bp);
  if (!bus) throw new Error(t("The selected bus is unavailable."));
  const source = bus.protocol ?? "canopen";
  if (source === target) return [];
  if (source !== "can" && target !== "can")
    throw new Error(t("Convert to CAN (explicit IDs) first before switching between J1939 and CANopen."));
  const ops: Op[] = [];
  const set = (path: Path, key: string, value: unknown) => ops.push({ op: "set", path: [...path, key], value });
  const remove = (path: Path, node: Data, ...keys: string[]) => {
    for (const key of keys) if (Object.prototype.hasOwnProperty.call(node, key))
      ops.push({ op: "remove", path: [...path, key] });
  };
  const devices: Data[] = bus.devices ?? [];
  if (source === "canopen" && (bus.objects?.length || devices.some(d => d.objects?.length || d.excluded_objects?.length)))
    throw new Error(t("CANopen object dictionaries cannot be converted automatically. Keep the original bus or remove its dictionary explicitly."));
  const frames: { path: Path; frame: Data; owner: string | null }[] = [];
  (bus.frames ?? []).forEach((frame: Data, i: number) => frames.push({ path: [...bp, "frames", i], frame, owner: null }));
  devices.forEach((device, di) => (device.frames ?? []).forEach((frame: Data, fi: number) =>
    frames.push({ path: [...bp, "devices", di, "frames", fi], frame, owner: device.name })));
  const addresses = new Map<string, Set<number>>();
  for (const { path, frame, owner } of frames) {
    const rf = resolved.get(pathKey(path));
    if (!rf || rf.can_id == null)
      throw new Error(t("Frame {name} has no resolved CAN ID. Fix it before changing the protocol.", { name: frame.name }));
    if (frame.sdo?.length || rf.signals.some(s => s.synthetic) || ["sdo_rx", "sdo_tx"].includes(rf.type))
      throw new Error(t("Frame {name} contains SDO data that cannot be converted automatically.", { name: frame.name }));
    if (rf.length > 8 && (source === "j1939" || target !== "can"))
      throw new Error(t("Frame {name} exceeds 8 bytes. Transport or CAN FD semantics must be reviewed before conversion.", { name: frame.name }));
    if (target === "j1939" && !rf.extended)
      throw new Error(t("Frame {name} uses an 11-bit ID. J1939 requires 29-bit IDs.", { name: frame.name }));
    if (target !== "can" && rf.signals.some(s => s.byte_order === "big_endian"))
      throw new Error(t("Frame {name} contains Motorola signals. Changing the protocol would violate its byte-order rules.", { name: frame.name }));
    // Do not turn an external RX frame into a TX frame of its owner by removing its CANopen function.
    if (owner && rf.direction === "rx" && !rf.sender)
      throw new Error(t("Frame {name} is received from outside the map. Move it to the bus and set its receivers before conversion.", { name: frame.name }));
    // Freeze the resolved wire identifier (including the 29-bit flag), DLC and routing.
    set(path, "id", rf.can_id);
    set(path, "extended", rf.extended);
    set(path, "length", rf.length);
    if (owner && rf.sender && rf.sender !== owner) set(path, "sender", rf.sender);
    else if (owner && rf.sender === owner) remove(path, frame, "sender");
    if (rf.receivers.length) set(path, "receivers", rf.receivers);
    else remove(path, frame, "receivers");
    remove(path, frame, "direction");
    if (target !== "canopen") remove(path, frame, "canopen", "type");
    if (target === "j1939") {
      const decoded = decodeJ1939(rf.can_id);
      set(path, "pgn", decoded.pgn);
      set(path, "priority", decoded.priority);
      if (decoded.da !== null) set(path, "destination", decoded.da);
      else remove(path, frame, "destination");
      if (rf.sender) {
        const list = addresses.get(rf.sender) ?? new Set<number>();
        list.add(decoded.sa);
        addresses.set(rf.sender, list);
      }
    } else remove(path, frame, "pgn", "priority", "destination");
    (frame.signals ?? []).forEach((s: Data, si: number) => {
      const sp = [...path, "signals", si];
      if (target !== "j1939") remove(sp, s, "spn");
      if (target !== "canopen") remove(sp, s, "index", "subindex");
    });
  }
  // Infer a node address only if it has one unambiguous non-reserved source address,
  // and that address is not shared by any other known transmitting node. IDs stay explicit.
  const counts = new Map<number, number>();
  for (const list of addresses.values()) for (const sa of list) counts.set(sa, (counts.get(sa) ?? 0) + 1);
  devices.forEach((device, di) => {
    const dp = [...bp, "devices", di];
    if (target !== "canopen") remove(dp, device, "node_id", "objects_enabled", "excluded_objects");
    if (target !== "j1939") remove(dp, device, "address");
    else {
      const list = addresses.get(device.name);
      const sa = list?.size === 1 ? [...list][0] : undefined;
      if (sa !== undefined && sa <= 253 && counts.get(sa) === 1) set(dp, "address", sa);
      else remove(dp, device, "address");
    }
  });
  if (target !== "canopen") remove(bp, bus, "objects_enabled");
  set(bp, "protocol", target);
  return ops;
}
