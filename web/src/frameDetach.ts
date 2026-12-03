// A frame definition and its node associations are separate editing operations.
import { getAt, samePath, type Data } from "./model";
import type { Op, Path, ResolvedFrame } from "./types";
import { assignableFrame, assertFrameStructureCompatible } from "./frameAssignment";
import { N_, t } from "./i18n";

export type DetachMode = "all" | "tx" | "rx";

export function frameHasAssociations(data: Data, path: Path, rf?: ResolvedFrame): boolean {
  const f = getAt(data,path);
  // The owning device implicitly sends or receives this frame, even if validation cannot resolve it.
  return path[2] === "devices" || !!f?.sender ||
    (Array.isArray(f?.receivers) && f.receivers.length > 0) || !!rf?.sender || !!rf?.receivers.length;
}

export function detachFrameOps(data: Data, path: Path, rf: ResolvedFrame | undefined,
                               mode: DetachMode, device?: string): Op[] {
  const f = getAt(data,path);
  if (!f || !rf) throw new Error(t(N_("Resolve the frame before changing its node associations.")));
  const bp = path.slice(0,2);
  const ownerPath = path.slice(0,-2);
  const owner = path[2] === "devices" ? getAt(data,ownerPath)?.name : null;
  const sender = rf.sender ?? null;
  const receivers = [...new Set(rf.receivers)];
  if (mode === "tx" && (!device || sender !== device)) return [];
  if (mode === "rx" && (!device || !receivers.includes(device))) return [];
  if (mode === "all" && !frameHasAssociations(data,path,rf)) return [];

  const nextSender = mode === "rx" ? sender : null;
  const nextReceivers = mode === "all" ? [] : mode === "rx" ? receivers.filter(r=>r!==device) : receivers;
  // A TX owner cannot remain when its sender is detached. An RX owner cannot remain when
  // its receiver is detached, or when removing the sender would turn an implicit RX into TX.
  const move = !!owner && (mode === "all" || (mode === "tx" && (owner === sender || rf.direction === "rx")) ||
    (mode === "rx" && owner === device && rf.direction === "rx"));
  if (move) {
    if (!assignableFrame(f,rf))
      throw new Error(t(N_("This protocol-specific frame cannot be detached from its owning node automatically.")));
    assertFrameStructureCompatible(data,f,ownerPath,bp);
  }
  const ops: Op[] = [];
  const set = (key:string,value:unknown) => ops.push({op:"set",path:[...path,key],value});
  const remove = (key:string) => { if (Object.prototype.hasOwnProperty.call(f,key)) ops.push({op:"remove",path:[...path,key]}); };
  if (move) {
    // Freeze the resolved identifier before removing the implicit node address.
    set("id",rf.can_id); set("extended",rf.extended); set("length",rf.length);
    remove("direction");
    if (nextSender) set("sender",nextSender); else remove("sender");
    if (nextReceivers.length) set("receivers",nextReceivers); else remove("receivers");
    ops.push({op:"relocate_frame",path,destination:[...bp,"frames"]});
  } else {
    if (mode !== "rx") remove("sender");
    if (mode !== "tx") {
      // Keep only explicit receivers when the implicit RX owner stays in place.
      const explicit = Array.isArray(f.receivers) ? f.receivers : [];
      const rest = mode === "all" ? [] : explicit.filter((r:string)=>r!==device);
      if (rest.length) set("receivers",rest); else remove("receivers");
    }
  }
  return ops;
}
