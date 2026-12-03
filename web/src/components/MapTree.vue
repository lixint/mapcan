<script setup lang="ts">
// Tree "document → history; bus → device → frame → signal → flag" with search by name, ID and description.
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { pathKey, treeSelectionChain, type TreeNode } from "../model";
import { actions, askUser, store, tree, viewData, toast, resolvedFrames } from "../store";
import { addBus, addDevice, addFrame, addSignal, addSdo, removeNode, detachFrame, canDetachFrame } from "../edit";
import { treeActions, treeActionPath, destructiveTreeAction, type TreeAction } from "../treeContext";
import TreeItem from "./TreeItem.vue";
import { N_, t } from "../i18n";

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
    <ul class="tree">
      <TreeItem v-for="n in roots" :key="n.key" :node="n" :depth="0" :expanded="expanded" :visible="visible"
                :query="q" @toggle="toggle" @context="openMenu" />
    </ul>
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
