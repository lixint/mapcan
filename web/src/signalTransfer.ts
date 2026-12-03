// Pure planning for drag/drop. No data is mutated until the user accepts the plan.
import { getAt, nodeKind, samePath, pathKey, type Data } from "./model";
import { coexist, occupiedBits } from "./bits";
import { assertFrameStructureCompatible } from "./frameAssignment";
import type { Op, Path, ResolvedFrame } from "./types";
import { N_, t } from "./i18n";

export interface TransferOptions {
  copy: boolean;
  name: string;
  start: number;
  extend: boolean;
  // index before removal in the target list, or append if omitted
  before?: number;
}
export interface TransferPlan {
  ops: Op[];
  path: Path;
  length: number;
  start: number;
}
const FD_LENGTHS = [0,1,2,3,4,5,6,7,8,12,16,20,24,32,48,64];
function fail(message: string): never { throw new Error(t(message)); }
function signalNames(f: Data, rf: ResolvedFrame, exclude?: Path): Set<string> {
  const names = new Set<string>();
  for (const s of rf.signals) {
    if (exclude && samePath(s.path,exclude)) continue;
    names.add(s.name);
    for (const flag of s.flags ?? []) names.add(flag.name);
  }
  for (const [i,s] of (f.signals ?? []).entries()) {
    if (exclude && Number(exclude.at(-1)) === i) continue;
    names.add(s.name);
    for (const flag of s.flags ?? []) names.add(flag.name);
  }
  return names;
}
export function transferContext(data: Data, source: Path, target: Path, frames: ReadonlyMap<string,ResolvedFrame>, copy: boolean) {
  if (nodeKind(source)!=="signal" || nodeKind(target)!=="frame" || !samePath(source.slice(0,2),target.slice(0,2)))
    fail(N_("Signals can only be transferred between frames on the same bus."));
  const sfp=source.slice(0,-2);
  const from=frames.get(pathKey(sfp)), to=frames.get(pathKey(target));
  const raw=getAt(data,source), frame=getAt(data,target), srcFrame=getAt(data,sfp);
  const signal=from?.signals.find(s=>!s.synthetic&&samePath(s.path,source));
  if (!raw || !frame || !from || !to || !signal) throw new Error(t("Resolve the signal and target frame before transferring."));
  const same=samePath(sfp,target), reorder=same&&!copy;
  if (!reorder) {
    // Preserve dictionary and mux semantics: never silently rebind a selector or PDO object.
    if (from.type!=="raw" || to.type!=="raw" || srcFrame?.canopen || frame.canopen ||
        raw.index!=null || raw.subindex!=null || to.signals.some(s=>s.synthetic))
      fail(N_("Protocol-specific CANopen signals cannot be transferred automatically."));
    if (signal.multiplexer || signal.mux!==null || (signal.flags ?? []).some(f=>f.multiplexer) || (raw.flags ?? []).some((f:Data)=>f.multiplexer))
      fail(N_("Multiplexed signals and selectors require manual editing before transfer."));
    if (signal.bit_length>64)
      fail(N_("Automatic transfer currently supports signals up to 64 bits."));
    assertFrameStructureCompatible(data,{name:raw.name,signals:[raw]},sfp.slice(0,-2),target.slice(0,-2));
  }
  return {from,to,raw,frame,signal,same,reorder,bus:getAt(data,target.slice(0,2))};
}
function allowedLength(current:number, needed:number, fd:boolean, extend:boolean): number | null {
  if (needed<=current) return current;
  if (!extend) return null;
  // Never turn a normal J1939 frame into a transport-protocol message implicitly.
  if (fd) return FD_LENGTHS.find(n=>n>=needed && n>=current) ?? null;
  return needed<=8 ? needed : null;
}
function layout(c: ReturnType<typeof transferContext>, start:number, extend:boolean): number | null {
  if (!Number.isInteger(start) || start<0 || start>=Math.max(c.to.length, c.bus?.fd?64:8)*8) return null;
  if (c.raw.charset && (start%8!==0 || c.signal.bit_length%8!==0 || c.signal.byte_order==="big_endian")) return null;
  const bits=occupiedBits(start,c.signal.bit_length,c.signal.byte_order==="big_endian");
  if (bits.some(b=>b<0)) return null;
  // A copy is always an additional signal; the source occupies its original bits too.
  const used=new Set(c.to.signals.filter(s=>coexist(s.mux,c.signal.mux)).flatMap(s=>s.occupied));
  if (bits.some(b=>used.has(b))) return null;
  return allowedLength(c.to.length,Math.floor(Math.max(...bits)/8)+1,!!c.bus?.fd,extend);
}
export function firstFreeStart(c:ReturnType<typeof transferContext>, extend:boolean): number | null {
  const max=extend?Math.max(c.to.length,c.bus?.fd?64:8):c.to.length;
  // Use existing capacity first; only then consider a permitted DLC extension.
  for (const step of [8,1]) for(let i=0;i<c.to.length*8;i+=step) if(layout(c,i,false)!=null) return i;
  if(extend) for (const step of [8,1]) for(let i=0;i<max*8;i+=step) if(layout(c,i,true)!=null) return i;
  return null;
}
export function suggestedName(c:ReturnType<typeof transferContext>):string {
  const names=signalNames(c.frame,c.to);
  if (!names.has(c.signal.name)) return c.signal.name;
  const base=c.signal.name+"_copy";
  let n=base,i=2;
  while(names.has(n)) n=base+i++;
  return n;
}
export function planSignalTransfer(data: Data, source: Path, target: Path, frames: ReadonlyMap<string,ResolvedFrame>, options:TransferOptions):TransferPlan {
  const c=transferContext(data,source,target,frames,options.copy);
  const count=(c.frame.signals ?? []).length;
  const before=options.before ?? count;
  if(!Number.isInteger(before)||before<0||before>count) fail(N_("Invalid signal insertion position."));
  const index=before-(c.reorder&&Number(source.at(-1))<before?1:0);
  const path=[...target,"signals",index];
  if(c.reorder) {
    return {ops:samePath(source,path)?[]:[{op:"relocate_signal",path:source,destination:[...target,"signals"],index,copy:false}],path,length:c.to.length,start:c.signal.start_bit};
  }
  const name=options.name.trim();
  if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) fail(N_("Enter a valid signal identifier."));
  const names=signalNames(c.frame,c.to);
  if(names.has(name)) fail(N_("The target frame already has this signal or flag name."));
  for(const flag of c.signal.flags ?? []) if(names.has(flag.name)||flag.name===name)
    fail(N_("A flag name conflicts in the target frame. Rename the flag before transferring."));
  const length=layout(c,options.start,options.extend);
  if(length==null) throw new Error(t(N_("The signal overlaps existing bits or exceeds the allowed frame length. Choose a free start bit or allow length extension.")));
  const ops:Op[]=[];
  if(length!==c.to.length) ops.push({op:"set",path:[...target,"length"],value:length});
  ops.push({op:"relocate_signal",path:source,destination:[...target,"signals"],index,copy:options.copy});
  if(name!==c.signal.name) ops.push({op:"set",path:[...path,"name"],value:name});
  if(options.start!==c.signal.start_bit) ops.push({op:"set_layout",path,start_bit:options.start,bit_length:c.signal.bit_length});
  return {ops,path,length,start:options.start};
}
