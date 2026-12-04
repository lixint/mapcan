// Reassign a frame without duplicating its definition.
import { getAt, pathKey, samePath, type Data } from "./model";
import { effectiveStructure } from "./structures";
import { decodeJ1939 } from "./protocolConversion";
import { encodeJ1939 } from "./linkedFrame";
import type { Op, Path, ResolvedFrame } from "./types";
import { N_, t } from "./i18n";

export interface AssignmentPlan {
  ops: Op[];
  changes: { name: string; from: number; to: number }[];
  inferredAddress: number | null;
  transfers: {name:string;from:string;to:string;receivers:string[];protocolChanged:boolean}[];
}
function fail(message: string, args?: Record<string, string | number>): never { throw new Error(t(message, args)); }
export function assignableFrame(f: Data, rf: ResolvedFrame): boolean {
  return !!f && rf.can_id != null && rf.type === "raw" && !f.canopen && (!f.type || f.type === "raw")
    && !f.sdo?.length && !rf.signals.some(s => s.synthetic)
    && !(f.signals ?? []).some((s: Data) => s.index != null || s.subindex != null);
}
function refs(value: unknown, out = new Set<string>()): Set<string> {
  if (typeof value === "string" && value.startsWith("structure:")) out.add(value.slice(10));
  else if (Array.isArray(value)) value.forEach(v => refs(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach(v => refs(v, out));
  return out;
}
function signature(data: Data, owner: Path, name: string): string {
  const s = effectiveStructure(data, owner, name);
  return s ? JSON.stringify([s.kind ?? "enum", Object.entries(s.values ?? {}).sort(([a],[b]) => a.localeCompare(b))]) : "";
}
export function assertFrameStructureCompatible(data: Data, frame: Data, owner: Path, target: Path): void {
  if (!samePath(owner,target)) for (const name of refs(frame.signals ?? []))
    if (signature(data,owner,name) !== signature(data,target,name))
      fail(N_("Frame {name} uses a different value structure at the destination: {structure}."),{name:frame.name,structure:name});
}
export function planAssignment(data: Data, bp: Path, selected: Path[], target: Path,
                               resolved: ReadonlyMap<string, ResolvedFrame>, rewriteSA = false): AssignmentPlan {
  const targetBus=target.slice(0,2), bus=getAt(data,targetBus);
  if (!getAt(data,bp) || !bus || !selected.length || target[0] !== "buses" ||
      (target.length !== 2 && (target.length !== 4 || target[2] !== "devices")))
    fail(N_("Choose frames and a valid target sender."));
  const dev = target.length === 4 ? getAt(data,target) : null;
  if (target.length === 4 && !dev?.name) fail(N_("The selected sender is unavailable."));
  const sender = dev?.name ?? null;
  const chosen = new Set(selected.map(pathKey));
  if (chosen.size !== selected.length) fail(N_("Choose each frame only once."));
  const records = selected.map(path => {
    const f = getAt(data,path), rf = resolved.get(pathKey(path));
    if (path[0]!=="buses" || !rf || !assignableFrame(f,rf))
      fail(N_("Frame {name} cannot be reassigned automatically."), {name:f?.name ?? pathKey(path)});
    const owner = path.slice(0,-2), sourceBus=getAt(data,path.slice(0,2));
    const cross=!samePath(path.slice(0,2),targetBus);
    const sourceProtocol=sourceBus?.protocol ?? "canopen", targetProtocol=bus.protocol ?? "canopen";
    const protocolChanged=sourceProtocol!==targetProtocol;
    if (cross) {
      if (!sourceBus || (protocolChanged && ![sourceProtocol,targetProtocol].every(p=>p==="can"||p==="j1939")))
        fail(N_("Cross-bus assignment between these protocols is not supported."));
      if (!!sourceBus.fd!==!!bus.fd)
        fail(N_("Source and target buses must both use Classical CAN or both use CAN FD."));
      const limit=bus.fd?64:8;
      const sourceTP=sourceProtocol==="j1939" && rf.extended && rf.length>limit;
      const targetTP=targetProtocol==="j1939" && rf.extended && rf.length>limit;
      if(sourceTP!==targetTP || (!targetTP && (bus.fd ? ![0,1,2,3,4,5,6,7,8,12,16,20,24,32,48,64].includes(rf.length) : rf.length>8)))
        fail(N_("Frame {name} has an incompatible data length or transport mode on the target bus."),{name:f.name});
      if(protocolChanged && targetProtocol==="j1939" && rf.extended && rf.signals.some(s=>s.byte_order==="big_endian"&&s.encoding!=="bytes"&&new Set(s.occupied.map(b=>Math.floor(b/8))).size>1))
        fail(N_("Frame {name} contains Motorola signals incompatible with J1939."),{name:f.name});
      if(protocolChanged && targetProtocol!=="j1939" && (f.signals??[]).some((s:Data)=>s.spn!=null))
        fail(N_("Frame {name} has SPN definitions. Remove them explicitly before moving to a non-J1939 bus."),{name:f.name});
    }
    assertFrameStructureCompatible(data,f,owner,target);
    return {path,f,rf,owner,cross,sourceBus,protocolChanged};
  });
  const other = [...resolved.values()].filter(r => samePath(r.path.slice(0,2),targetBus) && !chosen.has(pathKey(r.path)));
  const j1939 = bus.protocol === "j1939";
  let address: number | null = dev?.address ?? null;
  let inferredAddress: number | null = null;
  const ext = records.filter(r => r.rf.extended);
  if (j1939 && dev && ext.length) {
    if (address == null) {
      const sas = new Set(ext.map(r => decodeJ1939(r.rf.can_id!).sa));
      for (const r of other.filter(r => r.sender === sender && r.extended)) {
        if (r.can_id == null) fail(N_("Resolve the target node's existing frames before assigning its source address."));
        sas.add(decodeJ1939(r.can_id!).sa);
      }
      if (sas.size !== 1 || [...sas][0] > 253) fail(N_("Set the node address first: the frames do not share one valid SA."));
      address = [...sas][0]; inferredAddress = address;
    }
    if (address == null || !Number.isInteger(address) || address < 0 || address > 253) fail(N_("The selected sender has an invalid J1939 source address."));
    if ((bus.devices ?? []).some((d: Data) => d.name !== sender && d.address === address))
      fail(N_("This J1939 source address is already used by another node."));
  }
  if (records.some(r=>r.cross) && other.some(r=>r.can_id==null))
    fail(N_("Resolve all target bus CAN IDs before cross-bus assignment."));
  const occupied = new Set(other.filter(r=>r.can_id!=null).map(r=>r.extended+":"+r.can_id));
  const ops: Op[] = [], moves: {op:"relocate_frame";path:Path;destination:Path}[] = [];
  const changes: AssignmentPlan["changes"] = [];
  const transfers: AssignmentPlan["transfers"] = [];
  // Include unresolved definitions too: names must be unique on the target bus.
  const names=new Set<string>();
  const collect=(list:Data[],parent:Path)=>list.forEach((f,i)=>{if(f?.name&&!chosen.has(pathKey([...parent,i]))) names.add(f.name);});
  collect(bus.frames??[],[...targetBus,"frames"]);
  (bus.devices??[]).forEach((d:Data,i:number)=>collect(d.frames??[],[...targetBus,"devices",i,"frames"]));
  for(const r of records) {
    if(!r.cross) names.add(r.f.name);
    if(samePath(r.owner,target)&&r.rf.sender===sender) occupied.add(r.rf.extended+":"+r.rf.can_id);
  }
  if (inferredAddress != null) ops.push({op:"set",path:[...target,"address"],value:inferredAddress});
  for (const {path,f,rf,owner,cross,sourceBus,protocolChanged} of records) {
    if (samePath(owner,target) && rf.sender === sender) {
      names.add(f.name); occupied.add(rf.extended+":"+rf.can_id); continue;
    }
    if (cross && names.has(f.name)) fail(N_("The target bus already has a frame named {name}."),{name:f.name});
    names.add(f.name);
    let id = rf.can_id!;
    if (j1939 && rf.extended && sender && address != null) {
      const d = decodeJ1939(id);
      if (d.sa !== address) {
        if (!rewriteSA) fail(N_("Frame {name} has a different SA. Allow CAN ID changes or choose a matching node."),{name:f.name});
        id = encodeJ1939(d.pgn,d.priority,address,d.da ?? 255);
      }
    }
    const key = rf.extended+":"+id;
    if (occupied.has(key)) fail(N_("Assigning frame {name} would create a duplicate CAN ID."),{name:f.name});
    occupied.add(key);
    if (id !== rf.can_id) changes.push({name:f.name,from:rf.can_id!,to:id});
    const set = (k:string,value:unknown) => ops.push({op:"set",path:[...path,k],value});
    const remove = (k:string) => { if (Object.prototype.hasOwnProperty.call(f,k)) ops.push({op:"set",path:[...path,k],value:null}); };
    set("id",id); set("extended",rf.extended); set("length",rf.length);
    remove("sender"); remove("direction");
    // A receiver name is local to its bus. Never silently bind a same-named node on another bus.
    const receivers = cross ? [] : [...new Set(rf.receivers)].filter(n=>n!==sender);
    if(cross) {
      transfers.push({name:f.name,from:sourceBus.name??pathKey(path.slice(0,2)),to:bus.name??pathKey(targetBus),receivers:[...new Set(rf.receivers)],protocolChanged});
      if(bus.fd) set("brs",f.brs ?? sourceBus.brs ?? false);
    }
    if (receivers.length) set("receivers",receivers); else remove("receivers");
    if (j1939 && rf.extended) {
      const d=decodeJ1939(id);
      set("pgn",d.pgn); set("priority",d.priority);
      if (d.da != null) set("destination",d.da); else remove("destination");
    } else if(cross && protocolChanged) { remove("pgn"); remove("priority"); remove("destination"); }
    if (!samePath(owner,target)) moves.push({op:"relocate_frame",path,destination:[...target,"frames"]});
  }
  moves.sort((a,b)=>pathKey(a.path.slice(0,-1)).localeCompare(pathKey(b.path.slice(0,-1))) ||
    Number(b.path.at(-1))-Number(a.path.at(-1)));
  return {ops:[...ops,...moves],changes,inferredAddress,transfers};
}
