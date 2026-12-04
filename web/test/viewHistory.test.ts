import { describe, expect, it } from "vitest";
import { captureView, previousView, resolveView, restoreRoute, sameView } from "../src/viewHistory";
import { pathKey } from "../src/model";
import type { Path, ResolvedFrame } from "../src/types";
const bus:Path=["buses",0], frame:Path=[...bus,"devices",0,"frames",0], signal:Path=[...frame,"signals",0];
const data=()=>({document:{title:"Map"},buses:[{name:"can0",devices:[{name:"vcu",frames:[{name:"msg1",signals:[{name:"sg1"},{name:"sg2"}]}]}],frames:[{name:"msg2"}]}]});
describe("editor navigation history",()=>{
  it("returns from a frame to the bus list with scroll position",()=>{
    const d=data(),entry=captureView(d,bus,null,null,420)!;
    const result=previousView(d,[entry],{path:frame,via:null,sender:null},new Map(),pathKey);
    expect(result?.view).toEqual({path:bus,via:null,sender:null,scroll:420});
  });
  it("supports consecutive back operations without recording the page left",()=>{
    const d=data(),history=[captureView(d,bus,null,null)!,captureView(d,frame,null,null)!];
    const first=previousView(d,history,{path:signal,via:null,sender:null},new Map(),pathKey)!;
    expect(first.view.path).toEqual(frame);
    const second=previousView(d,history.slice(0,first.index),first.view,new Map(),pathKey);
    expect(second?.view.path).toEqual(bus);
  });
  it("resolves names after index changes and skips deleted pages",()=>{
    const d=data(),entry=captureView(d,signal,null,null)!;
    d.buses[0].devices[0].frames[0].signals.reverse();
    expect(resolveView(d,entry)?.path).toEqual([...frame,"signals",1]);
    d.buses[0].devices[0].frames[0].signals.pop();
    expect(resolveView(d,entry)).toBeNull();
  });
  it("keeps valid TX/RX contexts and clears removed associations",()=>{
    const v={path:frame,via:"bms",sender:null,scroll:0};
    const rf={sender:"vcu",receivers:["bms"]} as ResolvedFrame;
    expect(restoreRoute(v,rf).via).toBe("bms");
    expect(restoreRoute(v,{...rf,receivers:[]}).via).toBeNull();
    expect(restoreRoute({...v,via:null,sender:"vcu"},rf).sender).toBe("vcu");
    expect(sameView(v,{...v,via:null})).toBe(false);
  });
  it("does not fall back to an unrelated sibling when a named page was deleted",()=>{
    const d=data(),entry=captureView(d,frame,null,null)!;
    d.buses[0].devices[0].frames[0].name="different";
    expect(resolveView(d,entry)).toBeNull();
  });
  it("distinguishes multiple visits to the same frame from different routes",()=>{
    const d=data(),entry=captureView(d,frame,"bms",null,50)!;
    const rf={sender:"vcu",receivers:["bms"]} as ResolvedFrame;
    const result=previousView(d,[entry],{path:frame,via:null,sender:"vcu"},new Map([[pathKey(frame),rf]]),pathKey);
    expect(result?.view).toEqual({path:frame,via:"bms",sender:null,scroll:50});
  });
  it("skips duplicates and unavailable entries",()=>{
    const d=data(),history=[captureView(d,bus,null,null)!,captureView(d,signal,null,null)!];
    d.buses[0].devices[0].frames[0].signals=[];
    expect(previousView(d,history,{path:frame,via:null,sender:null},new Map(),pathKey)?.view.path).toEqual(bus);
    expect(previousView(d,history,{path:bus,via:null,sender:null},new Map(),pathKey)).toBeNull();
  });
});
