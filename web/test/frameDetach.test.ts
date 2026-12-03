import { describe, expect, it } from "vitest";
import { detachFrameOps, frameHasAssociations } from "../src/frameDetach";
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
