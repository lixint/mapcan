import { describe, expect, it } from "vitest";
import { copyFrames, pasteFrames, addRxOps, rxCandidates } from "../src/frameClipboard";
import { pathKey } from "../src/model";
import type { Path, ResolvedFrame } from "../src/types";
const bus:Path=["buses",0], dev:Path=[...bus,"devices",0], fp:Path=[...bus,"frames",0];
const data=()=>({buses:[{name:"can0",protocol:"can",devices:[{name:"VCU"},{name:"BMS"}],
  frames:[{name:"msg",id:0x123,sender:"BMS",receivers:["other"],signals:[{name:"speed",factor:0.5,values:"v"}]}]}],
  value_tables:{v:{0:"OFF",1:"ON"}}});
const rf=(extra:Partial<ResolvedFrame>={}):ResolvedFrame=>({path:fp,name:"msg",ref:null,can_id:0x123,extended:false,length:8,type:"raw",direction:null,device:null,sender:"BMS",receivers:["other"],signals:[],...extra});
const rs=(...frames:ResolvedFrame[])=>new Map(frames.map(f=>[pathKey(f.path),f]));
describe("frame clipboard",()=>{
  it("freezes resolved ID and independently copies inline values, not node associations",()=>{
    const d=data(),c=copyFrames(d,[fp],rs(rf()));
    expect(c[0].frame).toMatchObject({id:0x123,length:8,signals:[{name:"speed",factor:0.5,values:{0:"OFF",1:"ON"}}]});
    expect(c[0].frame.sender).toBeUndefined();
    expect(c[0].frame.receivers).toBeUndefined();
    expect(d.buses[0].frames[0].signals[0].values).toBe("v");
    const target={buses:[{name:"can1",protocol:"can",frames:[]}]};
    expect(pasteFrames(target,bus,c,new Map())[0]).toMatchObject({op:"insert",path:[...bus,"frames"],value:{name:"msg"}});
    expect(()=>pasteFrames(d,bus,c,rs(rf()))).toThrow();
    expect(()=>pasteFrames({buses:[{protocol:"j1939"}]},bus,c,new Map())).toThrow();
  });
  it("keeps existing receivers and does not include self-TX, already subscribed or another bus",()=>{
    const d=data();
    expect(rxCandidates(d,dev,rs(rf()))).toHaveLength(1);
    expect(addRxOps(d,dev,[fp],rs(rf()))).toEqual([{op:"set",path:[...fp,"receivers"],value:["other","VCU"]}]);
    expect(rxCandidates(d,dev,rs(rf({sender:"VCU"})))).toHaveLength(0);
    expect(rxCandidates(d,dev,rs(rf({receivers:["VCU"]})))).toHaveLength(0);
    expect(rxCandidates(d,dev,rs(rf({path:["buses",1,"frames",0]})))).toHaveLength(0);
  });
});
