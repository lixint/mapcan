// Portable frame clipboard and receiver selection; never mutate a source document.
import { getAt, nodeKind, pathKey, samePath, type Data } from "./model";
import { assignableFrame } from "./frameAssignment";
import type { Op, Path, ResolvedFrame } from "./types";
import { N_, t } from "./i18n";

export interface CopiedFrame { frame:Data; protocol:string; fd:boolean; id:number; extended:boolean }
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
function fail(message:string,args?:Record<string,string|number>):never {throw new Error(t(message,args));}
export function copyFrames(data:Data, paths:Path[], resolved:ReadonlyMap<string,ResolvedFrame>):CopiedFrame[]{
  if(!paths.length) fail(N_("Select at least one frame."));
  return paths.map(p=>{
    const rf=resolved.get(pathKey(p)), raw=getAt(data,p), bus=getAt(data,p.slice(0,2));
    if(!rf||!bus||!assignableFrame(raw,rf)) fail(N_("Frame {name} cannot be copied automatically."),{name:raw?.name??pathKey(p)});
    const f=clone(raw);
    // Copy independent value tables inline so the source document is not required.
    const inline=(s:Data)=>{
      if(typeof s?.values==="string"){
        if(s.values.startsWith("structure:") || !data.value_tables?.[s.values])
          fail(N_("Frame {name} references a value structure or unavailable table. Inline it before copying."),{name:f.name});
        s.values=clone(data.value_tables[s.values]);
      }
      if((typeof s?.structure==="string" && s.structure) || (typeof s?.flags==="string" && s.flags))
        fail(N_("Frame {name} references a value structure or unavailable table. Inline it before copying."),{name:f.name});
      if(Array.isArray(s?.flags)) s.flags.forEach(inline);
    };
    (f.signals??[]).forEach(inline);
    f.id=rf.can_id!; f.extended=rf.extended; f.length=rf.length;
    delete f.sender; delete f.receivers; delete f.direction;
    if(bus.fd) f.brs=f.brs??bus.brs??true;
    return {frame:f,protocol:bus.protocol??"canopen",fd:!!bus.fd,id:rf.can_id!,extended:rf.extended};
  });
}
export function pasteFrames(data:Data,bp:Path,clipboard:readonly CopiedFrame[],resolved:ReadonlyMap<string,ResolvedFrame>):Op[]{
  const bus=getAt(data,bp);
  if(nodeKind(bp)!=="bus"||!bus||!clipboard.length) fail(N_("Select a target bus and copy frames first."));
  const existing=[...resolved.values()].filter(r=>samePath(r.path.slice(0,2),bp));
  if(existing.some(r=>r.can_id==null)) fail(N_("Resolve all target bus CAN IDs before cross-bus assignment."));
  const occupied=new Set(existing.map(r=>r.extended+":"+r.can_id));
  const names=new Set([...(bus.frames??[]),...(bus.devices??[]).flatMap((d:Data)=>d.frames??[])].map(f=>f?.name));
  const count=(bus.frames??[]).length+(bus.devices??[]).reduce((n:number,d:Data)=>n+(d?.frames??[]).length,0);
  if(existing.length<count) fail(N_("Resolve all target bus CAN IDs before cross-bus assignment."));
  const ops:Op[]=[];
  for(const item of clipboard){
    const f=item.frame;
    if(item.protocol!==(bus.protocol??"canopen")||item.fd!==!!bus.fd)
      fail(N_("Frame {name} requires the same protocol and CAN FD mode on the target bus."),{name:f.name});
    const key=item.extended+":"+item.id;
    if(names.has(f.name)) fail(N_("The target bus already has a frame named {name}."),{name:f.name});
    if(occupied.has(key)) fail(N_("Assigning frame {name} would create a duplicate CAN ID."),{name:f.name});
    names.add(f.name);occupied.add(key);
    ops.push({op:"insert",path:[...bp,"frames"],value:clone(f)});
  }
  return ops;
}
export function rxCandidates(data:Data,dp:Path,resolved:ReadonlyMap<string,ResolvedFrame>):ResolvedFrame[]{
  const device=getAt(data,dp)?.name;
  if(nodeKind(dp)!=="device"||!device) return [];
  return [...resolved.values()].filter(f=>samePath(f.path.slice(0,2),dp.slice(0,2))&&f.can_id!=null&&
    f.sender!==device&&!f.receivers.includes(device)&&!!getAt(data,f.path)&&f.type==="raw"&&!f.signals.some(s=>s.synthetic));
}
export function addRxOps(data:Data,dp:Path,paths:Path[],resolved:ReadonlyMap<string,ResolvedFrame>):Op[]{
  const eligible=new Map(rxCandidates(data,dp,resolved).map(f=>[pathKey(f.path),f]));
  const name=getAt(data,dp)?.name;
  if(!paths.length||new Set(paths.map(pathKey)).size!==paths.length||paths.some(p=>!eligible.has(pathKey(p))))
    fail(N_("The frame selection is no longer valid."));
  return paths.map(p=>{
    const raw=getAt(data,p);
    const receivers=Array.isArray(raw.receivers)?raw.receivers:[];
    return {op:"set",path:[...p,"receivers"],value:[...new Set([...receivers,name])]};
  });
}
