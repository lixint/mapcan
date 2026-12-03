// Context actions depend on the visual node, not only its YAML path.
import { getAt, isLink, type Data, type TreeNode } from "./model";
import type { Path, ResolvedFrame } from "./types";
import { frameHasAssociations } from "./frameDetach";

export type TreeAction = "addBus" | "addDevice" | "addFrame" | "addSignal" | "addSdo" |
  "deleteDevice" | "deleteFrame" | "deleteSignal" | "openOriginal" | "openNode" | "stopReceiving" | "detachSending" | "detachAll";
export function treeActions(node: TreeNode, data: Data, writable: boolean, rf?:ResolvedFrame): TreeAction[] {
  if (isLink(node)) {
    const actions: TreeAction[] = ["openOriginal"];
    if (writable && node.receiver) {
      const receivers = getAt(data,[...node.path,"receivers"]);
      if ((Array.isArray(receivers) && receivers.includes(node.receiver)) || rf?.receivers.includes(node.receiver)) actions.push("stopReceiving");
    }
    if (writable && node.sender) actions.push("detachSending");
    return actions;
  }
  if (node.folder === "rx") return ["openNode"];
  if (!writable) return [];
  if (node.folder === "frames") return ["addFrame"];
  if (node.folder === "devices") return ["addDevice"];
  if (node.folder === "tx") return ["addFrame","openNode"];
  switch (node.kind) {
    case "document": return ["addBus"];
    case "bus": return ["addFrame","addDevice"];
    case "device": return ["addFrame","deleteDevice"];
    case "frame": {
      const f = getAt(data,node.path);
      return [["sdo_rx","sdo_tx"].includes(f?.canopen) ? "addSdo" : "addSignal","addFrame",frameHasAssociations(data,node.path,rf)?"detachAll":"deleteFrame"];
    }
    case "signal": return ["addSignal","deleteSignal"];
    default: return [];
  }
}
export function treeActionPath(action: TreeAction, node: TreeNode): Path {
  if (action === "addFrame" && node.kind === "frame") return node.path.slice(0,2);
  if (action === "addSignal" && node.kind === "signal") return node.path.slice(0,-2);
  return node.path;
}
export const destructiveTreeAction = (action: TreeAction) =>
  action === "deleteDevice" || action === "deleteFrame" || action === "deleteSignal" || action === "stopReceiving" || action === "detachSending" || action === "detachAll";
