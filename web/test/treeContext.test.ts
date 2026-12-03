import { describe, expect, it } from "vitest";
import { treeActions, treeActionPath } from "../src/treeContext";
import type { TreeNode } from "../src/model";
const bp=["buses",0], fp=[...bp,"frames",0], dp=[...bp,"devices",0];
const data={buses:[{frames:[{name:"f",receivers:["b"]}],devices:[{name:"b"}]}]};
const node=(extra:Partial<TreeNode>):TreeNode=>({key:"n",path:fp,kind:"frame",label:"f",sub:"",children:[],search:"",...extra});
describe("navigation context menu",()=>{
  it("creates frames and devices from folders",()=>{
    expect(treeActions(node({folder:"frames",path:bp}),data,true)).toEqual(["addFrame"]);
    expect(treeActions(node({folder:"devices",path:bp}),data,true)).toEqual(["addDevice"]);
    expect(treeActionPath("addFrame",node({folder:"tx",kind:"unknown",path:dp}))).toEqual(dp);
  });
  it("edits only canonical frame and signal definitions",()=>{
    expect(treeActions(node({}),data,true)).toEqual(["addSignal","addFrame","detachAll"]);
    expect(treeActions(node({}),{buses:[{frames:[{name:"f"}]}]},true)).toEqual(["addSignal","addFrame","deleteFrame"]);
    const signal=node({kind:"signal",path:[...fp,"signals",0]});
    expect(treeActions(signal,data,true)).toEqual(["addSignal","deleteSignal"]);
    expect(treeActionPath("addSignal",signal)).toEqual(fp);
  });
  it("does not delete frames via routing links",()=>{
    expect(treeActions(node({to:"b",sender:"a"}),data,true)).toEqual(["openOriginal","detachSending"]);
    expect(treeActions(node({from:"a",receiver:"b"}),data,true)).toEqual(["openOriginal","stopReceiving"]);
    expect(treeActions(node({from:"a",receiver:"c"}),data,true)).toEqual(["openOriginal"]);
  });
  it("respects read-only and SDO frames",()=>{
    expect(treeActions(node({}),data,false)).toEqual([]);
    expect(treeActions(node({from:"a",receiver:"b"}),data,false)).toEqual(["openOriginal"]);
    expect(treeActions(node({}),{buses:[{frames:[{canopen:"sdo_rx"}]}]},true)[0]).toBe("addSdo");
  });
});
