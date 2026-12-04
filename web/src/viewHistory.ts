// Navigation history is independent of the document's edit/undo history.
import { getAt, isCanopen, nodeKind, samePath, type Data } from "./model";
import type { Path, ResolvedFrame } from "./types";

type Step = { key: string } | { index: number; name?: string; snapshot?: string };
export interface ViewEntry {
  steps: Step[];
  path: Path;
  via: string | null;
  sender: string | null;
  scroll: number;
}
export interface ViewSelection { path: Path; via: string | null; sender: string | null; scroll: number }
export const HISTORY_LIMIT = 100;

function exists(data:Data,path:Path):boolean {
  if(nodeKind(path)==="unknown") return false;
  if(nodeKind(path)==="history") return !!data?.document;
  if(nodeKind(path)==="objects") return isCanopen(getAt(data,path.slice(0,2))) && !!getAt(data,path.slice(0,-1));
  return getAt(data,path)!=null;
}
function named(item:Data):string|undefined {
  return typeof item?.name==="string" && item.name ? item.name : undefined;
}
function snapshot(item:Data):string { return JSON.stringify(item) ?? ""; }

/** Use names rather than changing YAML array indices. Ambiguous/unnamed items use an
 * exact snapshot; if that is not unique, the history entry is intentionally skipped. */
export function captureView(data:Data,path:Path,via:string|null,sender:string|null,scroll=0):ViewEntry|null {
  if(!exists(data,path)) return null;
  const steps:Step[]=[];
  let parent=data;
  for(const part of path){
    if(typeof part==="string") {
      steps.push({key:part}); parent=parent?.[part]; continue;
    }
    if(!Array.isArray(parent) || parent[part]==null) return null;
    const item=parent[part],name=named(item);
    if(name && parent.filter(v=>named(v)===name).length===1) steps.push({index:part,name});
    else {
      const value=snapshot(item);
      if(parent.filter(v=>snapshot(v)===value).length!==1) return null;
      steps.push({index:part,snapshot:value});
    }
    parent=item;
  }
  return {steps,path:[...path],via,sender,scroll:Math.max(0,scroll)};
}

export function resolveView(data:Data,entry:ViewEntry):ViewSelection|null {
  let parent=data;
  const path:Path=[];
  for(const step of entry.steps){
    if("key" in step){path.push(step.key);parent=parent?.[step.key];continue;}
    if(!Array.isArray(parent)) return null;
    const matches=parent.map((v,i)=>({v,i})).filter(({v})=>step.name!==undefined
      ? named(v)===step.name : snapshot(v)===step.snapshot);
    if(matches.length!==1) return null;
    const match=matches[0]; path.push(match.i); parent=match.v;
  }
  if(!exists(data,path)) return null;
  return {path,via:entry.via,sender:entry.sender,scroll:entry.scroll};
}

/** A restored TX/RX reference must still exist. Otherwise restore the canonical frame. */
export function restoreRoute(view:ViewSelection,frame:ResolvedFrame|undefined):ViewSelection {
  return {...view,via:view.via && frame?.receivers.includes(view.via)?view.via:null,
    sender:view.sender && frame?.sender===view.sender?view.sender:null};
}
export function sameView(a:Pick<ViewSelection,"path"|"via"|"sender">,b:Pick<ViewSelection,"path"|"via"|"sender">):boolean {
  return samePath(a.path,b.path)&&a.via===b.via&&a.sender===b.sender;
}
export function previousView(data:Data,history:readonly ViewEntry[],current:Pick<ViewSelection,"path"|"via"|"sender">,
  frames:ReadonlyMap<string,ResolvedFrame>,key:(p:Path)=>string):{index:number;view:ViewSelection}|null {
  for(let i=history.length-1;i>=0;i--){
    const v=resolveView(data,history[i]);
    if(!v) continue;
    const view=restoreRoute(v,frames.get(key(v.path)));
    if(!sameView(view,current)) return {index:i,view};
  }
  return null;
}
