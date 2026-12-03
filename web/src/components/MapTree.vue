<script setup lang="ts">
// Tree "document → history; bus → device → frame → signal → flag" with search by name, ID and description.
import { computed, nextTick, ref, watch } from "vue";
import { treeSelectionChain, type TreeNode } from "../model";
import { store, tree } from "../store";
import TreeItem from "./TreeItem.vue";
import { t } from "../i18n";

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
                :query="q" @toggle="toggle" />
    </ul>
  </aside>
</template>
