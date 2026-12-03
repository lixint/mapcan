<script setup lang="ts">
import SepText from "./SepText.vue";
import { computed, ref, watch } from "vue";
import { canRename } from "../edit";
import { getAt, isLink, pathKey, samePath, startsWith, txt, worst, type TreeNode } from "../model";
import { actions, diagsByNode, lang, store, viewData } from "../store";
import InlineRename from "./InlineRename.vue";
import TreeIcon from "./TreeIcon.vue";
import { N_, t } from "../i18n";
import { LEVEL_ICONS } from "../levelIcons";
import type { Level } from "../types";

const props = defineProps<{
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  visible: Set<string> | null; // null: no filter
  query: string;
  dropKey?: string;
  dropSide?: "before" | "after" | "inside";
  draggingKey?: string;
}>();
const emit = defineEmits<{ toggle: [key: string]; context: [event: MouseEvent, node: TreeNode] }>();

const DIR_TITLE: Record<string, string> = { tx: N_("TX — sent by the device"), rx: N_("RX — received by the device (command)") };
const open = computed(() => props.query !== "" || props.expanded.has(props.node.key));
const kids = computed(() => props.visible ? props.node.children.filter(c=>props.visible!.has(c.key)) : props.node.children);
const own = computed(() => props.node.folder ? null : worst(diagsByNode.value.get(pathKey(props.node.path))));
const nested = computed(() => {
  if (open.value && kids.value.length) return null;
  const keys = new Set<string>();
  const collect = (n: TreeNode) => {
    if (!n.folder) keys.add(pathKey(n.path));
    n.children.forEach(collect);
  };
  props.node.children.forEach(collect);
  if (props.node.kind === "frame") keys.add(pathKey(props.node.path));
  const paths = [...keys];
  let level: Level | null = null;
  for (const [k,ds] of diagsByNode.value) {
    if (!keys.has(k) && !paths.some(p=>k.startsWith(p+"/"))) continue;
    const w = worst(ds);
    if (w === "error") return "error";
    if (w === "warning") level = "warning";
  }
  return level;
});
const level = computed(() => (own.value ?? nested.value) as Level | null);

// Bus, device and frame have a second line: what is inside, instead of an identifier at the edge of the row
const two = computed(() => ["bus", "device", "frame"].includes(props.node.kind));
const ident = computed(() => (props.node.kind === "bus" ? props.node.ident : props.node.sub));

// A frame selected through a link is highlighted only in the link, not at its sender (and the other way round)
const selected = computed(() => !props.node.folder && samePath(store.selected, props.node.path)
  && (store.selectedVia ?? undefined) === props.node.receiver && (store.selectedSender ?? undefined) === props.node.sender);
const link = computed(() => isLink(props.node));
const linkTitle = computed(() => (props.node.from !== undefined
  ? t("Receives the frame from {sender}", { sender: props.node.from || t("outside the map") })
  : props.node.to !== undefined ? t("TX — sent by the device")
    : undefined));
const onPath = computed(() => !props.node.folder && !link.value && !selected.value && startsWith(store.selected, props.node.path) && (props.node.kind !== "device" || store.selected.length === props.node.path.length));
const match = computed(() => props.query !== "" && props.node.search.includes(props.query));

// The tree shows titles for people, not identifiers: a double click edits what is visible.
// A device shows its title, with the abbreviation under it, each part edited with its own double click; flags and SDO have no title, so the name is edited.
type Part = "name" | "short" | "title";
const renaming = ref<Part | null>(null);
const nodeData = computed(() => (viewData.value ? getAt(viewData.value, props.node.path) : null));
const titled = computed(() => ["bus", "device", "frame", "signal"].includes(props.node.kind));
const title = computed(() => txt(nodeData.value?.title, lang.value));
// No title yet: the edit field opens with the identifier the tree shows now
const partValue = (p: Part) => (p === "title" ? title.value || nodeData.value?.name || "" : nodeData.value?.[p] ?? "");
function startRename(field: Part) {
  if (!props.node.folder && !link.value && canRename(props.node.path)) renaming.value = field;
}

// A new bus or device: open the title for editing right away (it is required and filled in by default)
watch(() => store.renameRequest, (p) => {
  if (p && !props.node.folder && !link.value && samePath(p, props.node.path)) {
    store.renameRequest = null;
    startRename("title");
  }
}, { immediate: true });

// A frame or a signal only gets selected by a click: going through them, the tree does not jump. Their children open
// with the twisty or a click on the selected row; a bus or a device opens with a click.
const browsed = computed(() => props.node.kind === "frame" || props.node.kind === "signal");

function click(e: MouseEvent) {
  if (e.detail > 1) return;                  // the second click of a double click (renaming)
  if (props.node.folder) { emit("toggle",props.node.key); return; }
  const again = selected.value;
  actions.select(props.node.path, props.node.receiver ?? null, props.node.sender ?? null);
  if (!props.node.children.length) return;
  if (browsed.value) {
    if (again) emit("toggle", props.node.key);
  } else if (!props.expanded.has(props.node.key)) emit("toggle", props.node.key);
}
</script>

<template>
  <li>
    <!-- A link to another device's frame has its own data-key: scrolling to the selected frame goes to the original -->
    <div class="tree-row" :class="{ selected, 'on-path': onPath, match, link, included: !!node.file, two, folder: !!node.folder, 'signal-dragging': draggingKey===node.key, 'signal-drop-inside': dropKey===node.key && dropSide==='inside', 'signal-drop-before': dropKey===node.key && dropSide==='before', 'signal-drop-after': dropKey===node.key && dropSide==='after' }"
         :style="{ paddingLeft: depth * 14 + 6 + 'px' }"
         :data-key="node.key" :draggable="node.kind === 'signal' && !node.folder && !link && !renaming && !store.state?.readonly && !store.busy && store.tab === 'editor'" @click="click" @contextmenu.prevent.stop="emit('context', $event, node)" :title="linkTitle">
      <span class="twisty" :class="{ hidden: !node.children.length && !node.folder }" role="button" :aria-expanded="open"
            :aria-label="open ? t('Collapse') : t('Expand')" @click.stop="emit('toggle', node.key)">
        <svg class="chev" :class="{ open }" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>
      </span>
      <TreeIcon :kind="node.folder ? 'folder' : node.kind" :dir="node.folder === 'tx' || node.folder === 'rx' ? node.folder : node.dir"
                :hint="node.kind === 'frame' ? (node.dir ? t(DIR_TITLE[node.dir]) : t('broadcast')) : undefined" />
      <InlineRename v-if="renaming" :path="node.path" :field="renaming" :value="partValue(renaming)"
                    @done="renaming = null" />
      <span v-else class="tbody">
        <span class="tline">
          <span v-if="node.kind === 'device' && nodeData?.short" class="tlabel"
                @dblclick.stop="startRename('title')">{{ title || nodeData.name }}</span>
          <span v-else class="tlabel" @dblclick.stop="startRename(titled ? 'title' : 'name')"><SepText :text="node.label" /></span>
          <svg v-if="link" class="link-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 12V8a2 2 0 0 1 2-2h7M9.5 3.5L12 6l-2.5 2.5" /></svg>
        </span>
        <span v-if="two" class="tline2" :class="{ 'frame-identifiers': node.kind === 'frame' }">
          <span v-if="node.kind === 'device' && nodeData?.short" class="mono" @dblclick.stop="startRename('short')">{{ nodeData.short }}</span>
          <span v-if="ident" class="mono" :title="node.kind === 'bus' ? undefined : node.subHint || ident">{{ ident }}</span>
          <span v-if="node.meta">{{ node.meta }}</span>
        </span>
      </span>
      <span v-if="node.sub && (!two || node.kind === 'bus')" class="tsub mono" :title="node.subHint">{{ node.sub }}</span>
      <svg v-if="level" class="tbadge" :class="[level, { nested: !own }]" viewBox="0 0 16 16" role="img" :aria-label="level">
        <title>{{ level }}</title><path :d="LEVEL_ICONS[level]" />
      </svg>
    </div>
    <ul v-if="open && kids.length">
      <TreeItem v-for="child in kids" :key="child.key" :node="child" :depth="depth+1"
                :expanded="expanded" :visible="visible" :query="query" :drop-key="dropKey" :drop-side="dropSide" :dragging-key="draggingKey" @toggle="emit('toggle',$event)" @context="(e,n) => emit('context',e,n)" />
    </ul>
  </li>
</template>
