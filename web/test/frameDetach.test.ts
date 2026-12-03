import { describe, expect, it } from "vitest";
import { detachFrameOps, frameHasAssociations, planBatchFrames } from "../src/frameDetach";
import { pathKey } from "../src/model";
import type { Path, ResolvedFrame } from "../src/types";

const bp:Path=["buses",0], dp:Path=[...bp,"devices",0], fp:Path=[...dp,"frames",0], busfp:Path=[...bp,"frames",0];
const data={buses:[{protocol:"j1939",devices:[{name:"VCU",address:0xef,frames:[{name:"msg",pgn:0xffb0,priority:6,receivers:["BMS"],signals:[]}]},{name:"BMS",address:0xf4}],frames:[]}]};
const rf=(extra:Partial<ResolvedFrame>={}):ResolvedFrame=>({path:fp,name:"msg",ref:null,can_id:0x18ffb0ef,extended:true,length:8,type:"raw",direction:"tx",device:"VCU",sender:"VCU",receivers:["BMS"],signals:[],...extra});
const set=(path:Path,k:string,value:unknown)=>({op:"set",path:[...path,k],value});
describe("frame detachment",()=>{
  it("protects owned frames and bus-level frames with explicit associations",()=>{
    expect(frameHasAssociations(data,fp)).toBe(true);
    expect(frameHasAssociations({buses:[{frames:[{name:"f",sender:"VCU"}]}]},busfp)).toBe(true);
    expect(frameHasAssociations({buses:[{frames:[{name:"f",receivers:["BMS"]}]}]},busfp)).toBe(true);
    expect(frameHasAssociations({buses:[{frames:[{name:"f",id:0x123}]}]},busfp)).toBe(false);
  });
  it("detaches TX while preserving CAN ID and remaining receivers",()=>{
    const ops=detachFrameOps(data,fp,rf(),"tx","VCU");
    expect(ops).toContainEqual(set(fp,"id",0x18ffb0ef));
    expect(ops).toContainEqual(set(fp,"receivers",["BMS"]));
    expect(ops.at(-1)).toEqual({op:"relocate_frame",path:fp,destination:[...bp,"frames"]});
    expect(ops.some(o=>o.op==="remove"&&o.path.length===fp.length)).toBe(false);
  });
  it("removes only an explicit RX relationship without moving the frame",()=>{
    expect(detachFrameOps(data,fp,rf(),"rx","BMS")).toEqual([{op:"remove",path:[...fp,"receivers"]}]);
  });
  it("removes all associations while keeping the original frame definition",()=>{
    const ops=detachFrameOps(data,fp,rf(),"all");
    expect(ops).toContainEqual({op:"remove",path:[...fp,"receivers"]});
    expect(ops.at(-1)).toEqual({op:"relocate_frame",path:fp,destination:[...bp,"frames"]});
  });
  it("moves an implicit RX definition to the bus and preserves its sender",()=>{
    const d={buses:[{protocol:"can",devices:[{name:"VCU",frames:[{name:"f",id:0x123,sender:"BMS",receivers:["MCU"]}]}]}]};
    const ops=detachFrameOps(d,fp,rf({sender:"BMS",direction:"rx",receivers:["VCU","MCU"],can_id:0x123,extended:false}),"rx","VCU");
    expect(ops).toContainEqual(set(fp,"sender","BMS"));
    expect(ops).toContainEqual(set(fp,"receivers",["MCU"]));
    expect(ops.at(-1)).toEqual({op:"relocate_frame",path:fp,destination:[...bp,"frames"]});
  });
  it("clears explicit relationships of a bus frame without relocation",()=>{
    const d={buses:[{frames:[{name:"f",id:0x123,sender:"VCU",receivers:["BMS"]}]}]};
    expect(detachFrameOps(d,busfp,rf({path:busfp}),"all")).toEqual([{op:"remove",path:[...busfp,"sender"]},{op:"remove",path:[...busfp,"receivers"]}]);
  });
  it("blocks automatic relocation of special CANopen frames or unresolved IDs",()=>{
    expect(()=>detachFrameOps(data,fp,rf({type:"pdo_tx1"}),"all")).toThrow();
    expect(()=>detachFrameOps(data,fp,rf({can_id:null}),"all")).toThrow();
  });
});


describe("batch frame management",()=>{
  const fp2:Path=[...dp,"frames",1], b2:Path=[...bp,"frames",1], b3:Path=[...bp,"frames",2];
  const setup=()=>({buses:[{protocol:"j1939",devices:[{name:"VCU",address:0xef,frames:[
    {name:"a",receivers:["BMS"]},{name:"b",receivers:["BMS"]}]}],
    frames:[{name:"free",id:0x123}]}]});
  const resolved=new Map([rf({path:fp,name:"a"}),rf({path:fp2,name:"b",can_id:0x18ffb1ef})].map(f=>[pathKey(f.path),f]));
  it("prepares all fields before relocating, sorts siblings descending and remaps selection",()=>{
    const plan=planBatchFrames(setup(),bp,[fp,busfp,fp2],resolved,"detach");
    expect(plan.count).toBe(2);
    expect(plan.ops.slice(-2)).toEqual([
      {op:"relocate_frame",path:fp2,destination:[...bp,"frames"]},
      {op:"relocate_frame",path:fp,destination:[...bp,"frames"]}]);
    expect(plan.ops.slice(0,-2).every(o=>o.op!=="relocate_frame")).toBe(true);
    expect(plan.selection).toEqual([b3,busfp,b2]);
  });
  it("refuses a batch containing any associated definition",()=>{
    expect(()=>planBatchFrames(setup(),bp,[busfp,fp],resolved,"delete")).toThrow();
  });
  it("deletes unassociated definitions in descending order without touching unselected siblings",()=>{
    const d={buses:[{frames:[{name:"a"},{name:"b"},{name:"c"}]}]};
    expect(planBatchFrames(d,bp,[busfp,b3],new Map(),"delete").ops).toEqual([
      {op:"remove",path:b3},{op:"remove",path:busfp}]);
  });
  it("rejects duplicate, cross-bus and missing paths",()=>{
    for(const selected of [[busfp,busfp],[["buses",1,"frames",0]],[b3]] as Path[][])
      expect(()=>planBatchFrames(setup(),bp,selected,resolved,"delete")).toThrow();
  });
  it("does not partially detach a batch when a relocation is unsupported",()=>{
    expect(()=>planBatchFrames(setup(),bp,[fp,fp2],resolved,"detach",[{path:dp}])).toThrow();
    expect(()=>planBatchFrames(setup(),bp,[fp,fp2],new Map([[pathKey(fp),rf()]]),"detach")).toThrow();
  });
});
