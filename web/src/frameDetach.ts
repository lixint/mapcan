// A frame definition and its node associations are separate editing operations.
import { getAt, nodeKind, pathKey, samePath, startsWith, type Data } from "./model";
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


export type BatchFrameMode = "detach" | "delete";
export interface BatchFramePlan {
  ops: Op[];
  count: number;
  /** Paths after relocation; keeps the checkboxes selected for the next delete step. */
  selection: Path[];
}

/** Validate the entire batch against the same snapshot. Never delete an associated frame,
 * or issue field edits through indices already shifted by a preceding relocation. */
export function planBatchFrames(data: Data, bp: Path, selected: Path[],
  resolved: ReadonlyMap<string, ResolvedFrame>, mode: BatchFrameMode,
  included: readonly {path: Path}[] = []): BatchFramePlan {
  if (nodeKind(bp)!=="bus" || !getAt(data,bp) || !selected.length)
    throw new Error(t(N_("Select at least one frame.")));
  const keys=new Set<string>();
  const fields:Op[]=[], moves:Extract<Op,{op:"relocate_frame"}>[]=[], deletes:Extract<Op,{op:"remove"}>[]=[];
  let count=0;
  for(const p of selected){
    const key=pathKey(p);
    if(keys.has(key) || !samePath(p.slice(0,2),bp) || nodeKind(p)!=="frame" || !getAt(data,p))
      throw new Error(t(N_("The frame selection is no longer valid.")));
    keys.add(key);
    const rf=resolved.get(key);
    const associated=frameHasAssociations(data,p,rf);
    if(mode==="delete"){
      if(associated) throw new Error(t(N_("Detach all selected frames before batch deletion.")));
      deletes.push({op:"remove",path:p}); count++;
    }else if(associated){
      const ops=detachFrameOps(data,p,rf,"all");
      if(!ops.length) throw new Error(t(N_("The selected frame cannot be reassigned automatically.")));
      for(const op of ops){
        if(op.op==="relocate_frame") moves.push(op); else fields.push(op);
      }
      count++;
    }
  }
  // Every field edit runs before moving anything; within each source list, process high
  // indices first. For deletion, the same ordering prevents deleting the wrong sibling.
  const descending=(a:{path:Path},b:{path:Path})=>pathKey(a.path.slice(0,-1)).localeCompare(pathKey(b.path.slice(0,-1))) ||
    Number(b.path.at(-1))-Number(a.path.at(-1));
  moves.sort(descending); deletes.sort(descending);
  if(moves.length && included.some(part=>startsWith(part.path,bp)||startsWith(bp,part.path)))
    throw new Error(t(N_("Frame reassignment on a bus with included files is not supported yet.")));
  const newPaths=new Map<string,Path>();
  const start=(getAt(data,[...bp,"frames"]) ?? []).length;
  moves.forEach((op,i)=>newPaths.set(pathKey(op.path),[...bp,"frames",start+i]));
  return {ops:mode==="detach"?[...fields,...moves]:deletes,count,
    selection:mode==="detach"?selected.map(p=>newPaths.get(pathKey(p))??p):[]};
}
