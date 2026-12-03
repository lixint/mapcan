<script setup lang="ts">
// Tree "document → history; bus → device → frame → signal → flag" with search by name, ID and description.
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { getAt, isLink, pathKey, samePath, startsWith, treeSelectionChain, type TreeNode } from "../model";
import { actions, askUser, store, tree, viewData, toast, resolvedFrames } from "../store";
import { addBus, addDevice, addFrame, addSignal, addSdo, removeNode, detachFrame, canDetachFrame } from "../edit";
import { treeActions, treeActionPath, destructiveTreeAction, type TreeAction } from "../treeContext";
import TreeItem from "./TreeItem.vue";
import { N_, t } from "../i18n";
import { firstFreeStart, suggestedName, transferContext, planSignalTransfer } from "../signalTransfer";
import type { Path } from "../types";

const labels: Record<TreeAction,string> = {
  addBus:N_("New bus"), addDevice:N_("New device"), addFrame:N_("New frame"),
  addSignal:N_("New signal"), addSdo:N_("SDO exchange"), deleteDevice:N_("Delete device"),
  deleteFrame:N_("Delete frame"), deleteSignal:N_("Delete signal"),
  openOriginal:N_("Open original frame"), openNode:N_("Manage node communication"),
  stopReceiving:N_("Detach receiving relationship"), detachSending:N_("Detach sending relationship"), detachAll:N_("Detach frame associations"),
};
const menu = ref<{node:TreeNode; x:number; y:number; version:number; session:number; items:TreeAction[]} | null>(null);
const menuEl = ref<HTMLElement|null>(null);
function closeMenu() { menu.value = null; }
function current(m: NonNullable<typeof menu.value>) {
  return !!store.state && store.state.version === m.version && store.state.session_id === m.session;
}
async function openMenu(e: MouseEvent,node:TreeNode) {
  closeMenu();
  const state = store.state;
  if (!state || store.tab !== "editor") return;
  const items = treeActions(node,viewData.value,!state.readonly && !store.busy,resolvedFrames.value.get(pathKey(node.path)))
    .filter(a=>a==="detachAll"?canDetachFrame(node.path,"all"):a==="detachSending"?canDetachFrame(node.path,"tx",node.sender):a==="stopReceiving"?canDetachFrame(node.path,"rx",node.receiver):true);
  if (!items.length) return;
  menu.value = {node,x:e.clientX,y:e.clientY,version:state.version,session:state.session_id,items};
  await nextTick();
  const el = menuEl.value;
  if (!menu.value || !el) return;
  const box = el.getBoundingClientRect();
  menu.value.x = Math.max(4,Math.min(e.clientX,window.innerWidth-box.width-4));
  menu.value.y = Math.max(4,Math.min(e.clientY,window.innerHeight-box.height-4));
  el.querySelector<HTMLElement>("button")?.focus({preventScroll:true});
}
function outside(e: Event) {
  if (menu.value && !menuEl.value?.contains(e.target as Node)) closeMenu();
}
function keys(e: KeyboardEvent) {
  if (!menu.value) return;
  // Never let the editor-level Delete shortcut act on a previously selected node while a context menu is open.
  if (e.key === "Delete") { e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(); return; }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const buttons = Array.from(menuEl.value?.querySelectorAll<HTMLButtonElement>("button") ?? []);
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(index+(e.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length]?.focus();
  }
}
onMounted(()=>{
  document.addEventListener("pointerdown",outside,true);
  window.addEventListener("keydown",keys,true);
  window.addEventListener("resize",closeMenu);
  window.addEventListener("blur",closeMenu);
  window.addEventListener("scroll",closeMenu,true);
});
onBeforeUnmount(()=>{
  document.removeEventListener("pointerdown",outside,true);
  window.removeEventListener("keydown",keys,true);
  window.removeEventListener("resize",closeMenu);
  window.removeEventListener("blur",closeMenu);
  window.removeEventListener("scroll",closeMenu,true);
});
watch(()=>[store.state?.session_id,store.state?.version,store.tab],closeMenu);
async function runAction(action:TreeAction) {
  const m=menu.value;
  closeMenu();
  if (!m || !current(m)) return;
  const p=treeActionPath(action,m.node);
  if (action==="openOriginal" || action==="openNode") { actions.select(p); return; }
  if (store.state?.readonly || store.busy) return;
  if (destructiveTreeAction(action)) {
    const message = action==="deleteDevice"
      ? t("Delete node {name}? All frame associations must be detached first.",{name:m.node.label})
      : action==="detachAll"
        ? t("Detach all sending and receiving relationships? The frame and its signals are kept.")
        : action==="stopReceiving" || action==="detachSending"
        ? t("Detach this node from the frame? The frame and its signals are kept.")
        : t("Delete {name}?",{name:m.node.label});
    const answer=await askUser(t(labels[action]),message,[{label:t("Cancel"),value:"cancel"},{label:t(action==="detachAll"||action==="detachSending"||action==="stopReceiving"?"Detach frame associations":"Delete"),value:"ok",kind:"danger"}]);
    if (answer!=="ok" || !current(m) || store.state?.readonly || store.busy) return;
  }
  try {
    switch(action) {
      case "addBus": if (await addBus()) query.value = ""; break;
      case "addDevice": if (await addDevice(p)) query.value = ""; break;
      case "addFrame": if (await addFrame(p,true)) query.value = ""; break;
      case "addSignal": if (await addSignal(p)) query.value = ""; break;
      case "addSdo": if (await addSdo(p)) query.value = ""; break;
      case "stopReceiving": if(m.node.receiver) await detachFrame(p,"rx",m.node.receiver); break;
      case "detachSending": if(m.node.sender) await detachFrame(p,"tx",m.node.sender); break;
      case "detachAll": await detachFrame(p,"all"); break;
      case "deleteDevice": case "deleteFrame": case "deleteSignal": await removeNode(p); break;
    }
  } catch(e) { toast(e instanceof Error?e.message:String(e)); }
}

const query = ref("");
const expanded = ref(new Set<string>(["document", "buses/0", "buses/0/@frames", "buses/0/@devices"]));

const q = computed(() => query.value.trim().toLowerCase());

// HTML drag/drop is delegated to the tree root; only canonical signal rows can be dragged.
type DropSide = "before" | "after" | "inside";
interface DragState { source: Path; key: string; version: number; session: number }
interface DropTarget { frame: Path; key: string; side: DropSide; before?: number }
interface TransferDraft extends DragState { target: Path; before?: number; copy: boolean; name: string; start: string; extend: boolean }
const drag = ref<DragState|null>(null);
const dropTarget = ref<DropTarget|null>(null);
const transfer = ref<TransferDraft|null>(null);
const transferBusy = ref(false);
let expandTimer: ReturnType<typeof setTimeout>|undefined;

function live(s: DragState): boolean {
  return !!store.state && !store.state.readonly && !store.busy && store.tab==="editor" &&
    store.state.version===s.version && store.state.session_id===s.session;
}
function localBus(path:Path):boolean {
  const bp=path.slice(0,2);
  return !(store.state?.included ?? []).some(part=>startsWith(part.path,bp)||startsWith(bp,part.path));
}
const indexedNodes = computed(()=>{
  const map=new Map<string,TreeNode>();
  const visit=(n:TreeNode)=>{map.set(n.key,n);n.children.forEach(visit);};
  tree.value.forEach(visit);
  return map;
});
function rowOf(e:DragEvent):HTMLElement|null {
  return e.target instanceof Element ? e.target.closest<HTMLElement>(".tree-row[data-key]") : null;
}
function nodeOf(row:HTMLElement|null):TreeNode|undefined {
  return row ? indexedNodes.value.get(row.dataset.key ?? "") : undefined;
}
function clearTarget(){
  if(expandTimer!==undefined) clearTimeout(expandTimer);
  expandTimer=undefined;
  dropTarget.value=null;
}
function endDrag(){clearTarget();drag.value=null;}
function startDrag(e:DragEvent){
  const n=nodeOf(rowOf(e)), state=store.state;
  if(!n || n.kind!=="signal" || n.folder || isLink(n) || !state || state.readonly || store.busy || store.tab!=="editor" ||
      !e.dataTransfer || !localBus(n.path)) {
    e.preventDefault();
    if(n?.kind==="signal" && !localBus(n.path)) toast(t("Signal transfer on a bus with included files is not supported yet."));
    return;
  }
  closeMenu();
  drag.value={source:[...n.path],key:n.key,version:state.version,session:state.session_id};
  e.dataTransfer.effectAllowed="copyMove";
  // Firefox requires data. Use a private type; other drops never become edits.
  e.dataTransfer.setData("application/x-mapcan-signal",n.key);
}
function targetOf(e:DragEvent):DropTarget|null{
  const row=rowOf(e), n=nodeOf(row);
  if(!row || !n || n.folder || isLink(n) || (n.kind!=="frame" && n.kind!=="signal")) return null;
  if(n.kind==="frame") return {frame:n.path,key:n.key,side:"inside"};
  const b=row.getBoundingClientRect(), after=e.clientY>b.top+b.height/2;
  return {frame:n.path.slice(0,-2),key:n.key,side:after?"after":"before",before:Number(n.path.at(-1))+(after?1:0)};
}
function overDrag(e:DragEvent){
  const s=drag.value;
  if(!s || !e.dataTransfer) return;
  // Prevent a browser's default text/file drop, even on an invalid internal target.
  e.preventDefault();
  const target=targetOf(e);
  if(!live(s)||!target||!samePath(s.source.slice(0,2),target.frame.slice(0,2))||!localBus(target.frame)){
    e.dataTransfer.dropEffect="none";clearTarget();return;
  }
  // Invalid mux/SDO destinations remain blocked at drop with an explanatory error.
  e.dataTransfer.dropEffect=e.ctrlKey?"copy":"move";
  if(dropTarget.value?.key===target.key && dropTarget.value.side===target.side) return;
  clearTarget();dropTarget.value=target;
  if(target.side==="inside"&&!expanded.value.has(target.key)){
    expandTimer=setTimeout(()=>{
      if(dropTarget.value?.key===target.key && drag.value){
        expanded.value=new Set([...expanded.value,target.key]);
      }
    },550);
  }
}
function leaveDrag(e:DragEvent){
  if(e.currentTarget instanceof Element && e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
  clearTarget();
}
const transferContextValue=computed(()=>{
  const d=transfer.value;
  if(!d) return null;
  try{return transferContext(viewData.value,d.source,d.target,resolvedFrames.value,d.copy);}
  catch{return null;}
});
const transferPreview=computed(()=>{
  const d=transfer.value;
  if(!d) return {plan:null,error:""};
  try{
    if(!d.start.trim()) throw new Error(t("Enter a valid start bit."));
    return {plan:planSignalTransfer(viewData.value,d.source,d.target,resolvedFrames.value,{
      copy:d.copy,name:d.name,start:Number(d.start),extend:d.extend,before:d.before}),error:""};
  }catch(e){return {plan:null,error:e instanceof Error?e.message:String(e)};}
});
function findFree(){
  const d=transfer.value,c=transferContextValue.value;
  if(!d||!c) return;
  const bit=firstFreeStart(c,d.extend);
  if(bit==null) toast(t("No compatible free bit position was found."));
  else d.start=String(bit);
}
function suggestTransferName(){
  const d=transfer.value,c=transferContextValue.value;
  if(d&&c) d.name=suggestedName(c);
}
function closeTransfer(){if(!transferBusy.value) transfer.value=null;}
async function commitTransfer(d:TransferDraft){
  if(!live(d)||transferBusy.value) return;
  try{
    const plan=planSignalTransfer(viewData.value,d.source,d.target,resolvedFrames.value,{
      copy:d.copy,name:d.name,start:Number(d.start),extend:d.extend,before:d.before});
    if(!plan.ops.length){closeTransfer();return;}
    transferBusy.value=true;
    if(await actions.apply(plan.ops)){
      transfer.value=null;
      query.value="";
      expanded.value=new Set([...expanded.value,pathKey(d.target)]);
      actions.select(plan.path);
    }
  }catch(e){toast(e instanceof Error?e.message:String(e));}
  finally{transferBusy.value=false;}
}
function submitTransfer(){if(transfer.value) void commitTransfer(transfer.value);}
async function dropSignal(e:DragEvent){
  const s=drag.value, target=targetOf(e);
  if(!s) return;
  e.preventDefault();
  const copy=e.ctrlKey;
  endDrag();
  if(!target||!live(s)||!localBus(target.frame)) return;
  try{
    const c=transferContext(viewData.value,s.source,target.frame,resolvedFrames.value,copy);
    const d:TransferDraft={...s,target:[...target.frame],before:target.before,copy,
      name:copy?suggestedName(c):c.signal.name,start:String(c.signal.start_bit),extend:false};
    if(c.reorder){await commitTransfer(d);return;}
    transfer.value=d;
  }catch(e){toast(e instanceof Error?e.message:String(e));}
}
function transferKeys(e:KeyboardEvent){
  if(transfer.value&&e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();closeTransfer();}
}
onMounted(()=>window.addEventListener("keydown",transferKeys,true));
onBeforeUnmount(()=>{window.removeEventListener("keydown",transferKeys,true);endDrag();});
watch(()=>[store.state?.session_id,store.state?.version,store.tab],()=>{
  endDrag();
  if(!transferBusy.value) closeTransfer();
});


/** Nodes visible with the filter: the matching ones and their ancestors. */
const visible = computed<Set<string> | null>(() => {
  if (!q.value) return null;
  const terms = q.value.split(/\s+/);
  const out = new Set<string>();
  const walk = (n: TreeNode, chain: TreeNode[]): void => {
    if (terms.every((t) => n.search.includes(t) || (t.startsWith("0x") && n.sub.toLowerCase() === t))) {
      out.add(n.key);
      chain.forEach((c) => out.add(c.key));
    }
    n.children.forEach((c) => walk(c, [...chain, n]));
  };
  tree.value.forEach((n) => walk(n, []));
  return out;
});

const roots = computed(() => (visible.value ? tree.value.filter((n) => visible.value!.has(n.key)) : tree.value));
const count = computed(() => (visible.value ? visible.value.size : null));

function toggle(key: string) {
  const s = new Set(expanded.value);
  if (s.has(key)) s.delete(key);
  else s.add(key);
  expanded.value = s;
}

// Expand visual ancestors rather than the YAML ownership path.
watch(
  () => [store.selected, store.selectedVia, store.selectedSender] as const,
  async ([p,via,sender]) => {
    const chain = treeSelectionChain(tree.value,p,via,sender);
    if (!chain.length) return;
    const s = new Set(expanded.value);
    chain.slice(0,-1).forEach(n=>s.add(n.key));
    expanded.value = s;
    await nextTick();
    (document.querySelector(".tree-row.selected")
      ?? document.querySelector('.tree-row[data-key="'+CSS.escape(chain.at(-1)!.key)+'"]'))?.scrollIntoView({block:"nearest"});
  },
  { immediate: true },
);
</script>

<template>
  <aside class="tree-panel">
    <div class="tree-search">
      <input v-model="query" type="search" :placeholder="t('Search: name, 0x196, description…')" />
      <span v-if="count !== null" class="muted">{{ count ? t("{n} found", { n: count }) : t("no matches") }}</span>
    </div>
    <ul class="tree" @dragstart="startDrag" @dragover="overDrag" @dragleave="leaveDrag" @drop="dropSignal" @dragend="endDrag">
      <TreeItem v-for="n in roots" :key="n.key" :node="n" :depth="0" :expanded="expanded" :visible="visible"
                :query="q" :dragging-key="drag?.key" :drop-key="dropTarget?.key" :drop-side="dropTarget?.side" @toggle="toggle" @context="openMenu" />
    </ul>
    <Teleport to="body">
      <div v-if="transfer" class="modal-backdrop" @click.self="closeTransfer">
        <section class="modal" role="dialog" aria-modal="true" :aria-label="t('Transfer signal')">
          <header><h3>{{ t(transfer.copy?"Copy signal":"Move signal") }}</h3><button class="icon" @click="closeTransfer" :aria-label="t('Cancel')">×</button></header>
          <div class="modal-body">
            <p><b>{{ getAt(viewData,transfer.source)?.name }}</b> · <code>{{ getAt(viewData,transfer.source.slice(0,-2))?.name }} → {{ getAt(viewData,transfer.target)?.name }}</code></p>
            <p class="muted">{{ t("Keep the original signal attributes; change only the name or start bit if required.") }}</p>
            <label class="field"><span class="field-label">{{ t("Signal identifier") }}</span>
              <div class="signal-transfer-input"><input v-model="transfer.name" :disabled="transferBusy" /><button @click="suggestTransferName" :disabled="transferBusy">{{ t("Suggest name") }}</button></div>
            </label>
            <label class="field"><span class="field-label">{{ t("Start bit (LSB)") }}</span>
              <div class="signal-transfer-input"><input v-model="transfer.start" type="text" inputmode="numeric" :disabled="transferBusy" /><button @click="findFree" :disabled="transferBusy">{{ t("Find free position") }}</button></div>
            </label>
            <p v-if="transferContextValue" class="muted">{{ t("Original start: {start}; width: {bits} bits; target length: {length} bytes.",{start:transferContextValue.signal.start_bit,bits:transferContextValue.signal.bit_length,length:transferContextValue.to.length}) }}
              · {{ transferContextValue.signal.byte_order==="big_endian"?"Motorola":"Intel" }}</p>
            <label class="assignment-option"><input type="checkbox" v-model="transfer.extend" :disabled="transferBusy" />{{ t("Allow target frame length extension") }}</label>
            <p v-if="transferPreview.error" class="banner error">{{ transferPreview.error }}</p>
            <p v-else-if="transferPreview.plan && transferContextValue && transferPreview.plan.length!==transferContextValue.to.length" class="banner warning">
              {{ t("Target frame length will change from {old} to {next} bytes.",{old:transferContextValue.to.length,next:transferPreview.plan.length}) }}
            </p>
            <p v-else-if="transferPreview.plan" class="muted">{{ t("No bit-layout conflict. The operation can be undone in one step.") }}</p>
          </div>
          <footer class="modal-foot"><span class="spacer"></span><button @click="closeTransfer" :disabled="transferBusy">{{ t("Cancel") }}</button>
            <button class="primary" :disabled="!transferPreview.plan || transferBusy" @click="submitTransfer">{{ t(transfer.copy?"Copy signal":"Move signal") }}</button>
          </footer>
        </section>
      </div>
    </Teleport>
    <Teleport to="body">
      <div v-if="menu" ref="menuEl" class="dropdown tree-context-menu" role="menu"
           :style="{left:menu.x+'px',top:menu.y+'px'}" @contextmenu.prevent>
        <div class="tree-context-title" :title="menu.node.label">{{ menu.node.label }}</div>
        <button v-for="action in menu.items" :key="action" type="button" role="menuitem"
                :class="{danger:destructiveTreeAction(action)}" @click="runAction(action)">
          <span>{{ t(labels[action]) }}</span>
        </button>
      </div>
    </Teleport>
  </aside>
</template>
