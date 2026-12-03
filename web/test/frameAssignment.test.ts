import { describe, expect, it } from "vitest";
import { planAssignment } from "../src/frameAssignment";
import type { Path, ResolvedFrame } from "../src/types";

const bp: Path = ["buses",0], dp: Path = [...bp,"devices",0];
const fp = (i:number):Path => [...bp,"frames",i];
const f = (id:number, name:string) => ({name,id,extended:true,pgn:0xffb0,priority:6,signals:[]});
const map = (address?:number, protocol="j1939") => ({buses:[{protocol,devices:[{name:"VCU",address},{name:"BMS",address:0xf4}],
  frames:[f(0x18ffb0ef,"a"),f(0x18ffb1ef,"b")]}]});
const rf = (i:number,id:number,extended=true):ResolvedFrame => ({
  path:fp(i), name:i===0?"a":"b", ref:null, can_id:id, extended, length:8, type:"raw", direction:null,
  device:null, sender:null, receivers:["VCU","BMS"], signals:[],
});
const resolved = (frames:ResolvedFrame[]) => new Map(frames.map(f=>[f.path.join("/"),f]));
const rs = resolved([rf(0,0x18ffb0ef),rf(1,0x18ffb1ef)]);
describe("existing frame assignment",()=>{
  it("moves matching frames in descending source-index order and preserves receivers",()=>{
    const plan=planAssignment(map(0xef),bp,[fp(0),fp(1)],dp,rs);
    expect(plan.changes).toEqual([]);
    expect(plan.ops.filter(o=>o.op==="relocate_frame").map(o=>o.path)).toEqual([fp(1),fp(0)]);
    expect(plan.ops).toContainEqual({op:"set",path:[...fp(0),"receivers"],value:["BMS"]});
  });
  it("infers one common SA for a new node",()=>{
    const plan=planAssignment(map(),bp,[fp(0),fp(1)],dp,rs);
    expect(plan.inferredAddress).toBe(0xef);
    expect(plan.ops).toContainEqual({op:"set",path:[...dp,"address"],value:0xef});
  });
  it("requires opt-in to rewrite SA, prevents duplicate IDs",()=>{
    expect(()=>planAssignment(map(0x23),bp,[fp(0)],dp,rs)).toThrow();
    expect(planAssignment(map(0x23),bp,[fp(0)],dp,rs,true).changes).toEqual([{name:"a",from:0x18ffb0ef,to:0x18ffb023}]);
    expect(()=>planAssignment(map(0x23),bp,[fp(0)],dp,resolved([rf(0,0x18ffb0ef),rf(1,0x18ffb023)]),true)).toThrow();
  });
  it("keeps a standard frame ID on a J1939 bus",()=>{
    const plan=planAssignment(map(0xef),bp,[fp(0)],dp,resolved([rf(0,0x180,false)]));
    expect(plan.ops).toContainEqual({op:"set",path:[...fp(0),"id"],value:0x180});
    expect(plan.ops).toContainEqual({op:"set",path:[...fp(0),"extended"],value:false});
  });
  it("moves an existing node frame back to the bus without changing its ID",()=>{
    const src=[...dp,"frames",0], m=map(0xef);
    const frame=m.buses[0].frames.shift()!;
    const dev=m.buses[0].devices[0] as {name:string;address?:number;frames?:typeof frame[]};
    dev.frames=[frame];
    const r={...rf(0,0x18ffb0ef),path:src,sender:"VCU",device:"VCU",direction:"tx",receivers:["BMS"]};
    const plan=planAssignment(m,bp,[src],bp,resolved([r]));
    expect(plan.ops).toContainEqual({op:"relocate_frame",path:src,destination:[...bp,"frames"]});
    expect(plan.changes).toEqual([]);
  });
});
