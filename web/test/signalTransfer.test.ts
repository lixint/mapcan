import { describe, expect, it } from "vitest";
import { firstFreeStart, planSignalTransfer, suggestedName, transferContext } from "../src/signalTransfer";
import { pathKey } from "../src/model";
import { occupiedBits } from "../src/bits";
import type { Path, ResolvedFrame, ResolvedSignal } from "../src/types";
const bp:Path=["buses",0], f1:Path=[...bp,"frames",0], f2:Path=[...bp,"frames",1], s1:Path=[...f1,"signals",0];
const raw=(name:string,start_bit=0)=>({name,encoding:"number",start_bit,bit_length:8,factor:0.5});
const model=(fd=false)=>({buses:[{protocol:"can",fd,frames:[{name:"msg1",signals:[raw("sg1"),raw("sg2",8)]},{name:"msg2",signals:[raw("sg3")]}]}]});
const sig=(p:Path,name:string,start=0,width=8,be=false):ResolvedSignal=>({index:null,path:p,name,ref:null,encoding:"number",start_bit:start,bit_length:width,byte_order:be?"big_endian":"little_endian",signed:false,multiplexer:false,mux:null,occupied:occupiedBits(start,width,be),flags:[],values:[],synthetic:false});
const frame=(p:Path,signals:ResolvedSignal[],length=8):ResolvedFrame=>({path:p,name:"msg",ref:null,can_id:0x123,extended:false,length,type:"raw",direction:null,device:null,sender:null,receivers:[],signals});
const r1=frame(f1,[sig(s1,"sg1"),sig([...f1,"signals",1],"sg2",8)]);
const r2=frame(f2,[sig([...f2,"signals",0],"sg3")]);
const rs=(a=r1,b=r2)=>new Map([a,b].map(f=>[pathKey(f.path),f]));
const options={copy:false,name:"sg1",start:16,extend:false};
describe("signal transfer",()=>{
  it("moves without deleting or recreating signal properties",()=>{
    const plan=planSignalTransfer(model(),s1,f2,rs(),options);
    expect(plan.path).toEqual([...f2,"signals",1]);
    expect(plan.ops).toEqual([{op:"relocate_signal",path:s1,destination:[...f2,"signals"],index:1,copy:false},
      {op:"set_layout",path:plan.path,start_bit:16,bit_length:8}]);
  });
  it("keeps original start if it fits, detects overlap, and finds a free position",()=>{
    const c=transferContext(model(),s1,f2,rs(),false);
    expect(firstFreeStart(c,false)).toBe(8);
    expect(()=>planSignalTransfer(model(),s1,f2,rs(),{...options,start:0})).toThrow();
    expect(planSignalTransfer(model(),s1,f2,rs(r1,frame(f2,[])),{...options,start:0}).ops).toHaveLength(1);
  });
  it("copies independently and suggests a new same-frame name",()=>{
    const c=transferContext(model(),s1,f1,rs(),true);
    expect(suggestedName(c)).toBe("sg1_copy");
    expect(()=>planSignalTransfer(model(),s1,f1,rs(),{...options,copy:true})).toThrow();
    const plan=planSignalTransfer(model(),s1,f1,rs(),{...options,copy:true,name:"sg1_copy"});
    expect(plan.ops[0]).toMatchObject({op:"relocate_signal",copy:true,index:2});
  });
  it("reorders only the list, not the bit layout",()=>{
    const plan=planSignalTransfer(model(),s1,f1,rs(),{...options,before:2});
    expect(plan.ops).toEqual([{op:"relocate_signal",path:s1,destination:[...f1,"signals"],index:1,copy:false}]);
    expect(plan.start).toBe(0);
  });
  it("calculates Motorola occupied bits and refuses negative positions",()=>{
    const a=frame(f1,[sig(s1,"sg1",8,16,true)]);
    const c=transferContext(model(),s1,f2,rs(a,r2),false);
    expect(firstFreeStart(c,false)).toBe(16);
    expect(()=>planSignalTransfer(model(),s1,f2,rs(a,r2),{...options,start:0})).toThrow();
  });
  it("requires explicit extension and uses valid CAN FD data lengths",()=>{
    const a=frame(f1,[sig(s1,"sg1")]), b=frame(f2,[],8);
    expect(()=>planSignalTransfer(model(true),s1,f2,rs(a,b),{...options,start:64})).toThrow();
    expect(planSignalTransfer(model(true),s1,f2,rs(a,b),{...options,start:64,extend:true}).length).toBe(12);
    expect(()=>planSignalTransfer(model(),s1,f2,rs(a,b),{...options,start:64,extend:true})).toThrow();
  });
  it("blocks cross-bus transfers and dependent mux signals",()=>{
    expect(()=>transferContext(model(),s1,["buses",1,"frames",0],rs(),false)).toThrow();
    const a=frame(f1,[{...sig(s1,"sg1"),mux:[1]}]);
    expect(()=>transferContext(model(),s1,f2,rs(a,r2),false)).toThrow();
  });
});
