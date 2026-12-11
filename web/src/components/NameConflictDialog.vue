<script setup lang="ts">
import { computed, ref } from "vue";
import { actions, askUser, hasQueuedEdits, store, toast, yamlLocal } from "../store";
import { t } from "../i18n";
import type { NameConflict, NameConflictOccurrence, NameConflictSource } from "../types";
import { unifyNameOps } from "../nameConflicts";
import Modal from "./Modal.vue";

const props = defineProps<{ group: NameConflict }>();
const emit = defineEmits<{ close: [] }>();
const session = store.state?.session_id;
const version = store.state?.version;
const target = ref(props.group.variants.find(v => v.name === props.group.preferred && v.valid)?.name ??
  props.group.variants.find(v => v.valid)?.name ?? "");
const busy = ref(false);
const ops = computed(() => unifyNameOps(props.group, target.value));
const current = () => store.state?.session_id === session && store.state?.version === version;
const blocked = computed(() => busy.value || !current() || store.busy || store.editBarrier || hasQueuedEdits.value || yamlLocal.value);
const sourcesById = computed(() => new Map(props.group.sources.map(s => [s.id, s])));
const sourceOf = (o: NameConflictOccurrence) => o.source_id === null ? undefined : sourcesById.value.get(o.source_id);

async function locateSource(s: NameConflictSource | undefined) {
  if (!s || blocked.value || !current()) return;
  if (await actions.openYaml(s.file, s.line)) emit("close");
}
function locateUse(o: NameConflictOccurrence) {
  if (blocked.value || !current()) return;
  store.tab = "editor";
  actions.select(o.node.slice(0, -2));
  emit("close");
}
async function unify() {
  if (blocked.value || !ops.value.length || store.state?.readonly || session == null || version == null) return;
  busy.value = true;
  const selected = target.value, changes = ops.value;
  try {
    if (await askUser(t("Unify enum names"), t("Rename {n} source value(s) to {name}? Numeric values, descriptions and signal layouts are unchanged. Shared and included definitions may affect all their users.", { n: changes.length, name: selected }), [
      { label: t("Cancel"), value: "cancel" },
      { label: t("Unify names"), value: "ok", kind: "primary" },
    ]) !== "ok") return;
    if (!current() || store.busy || store.editBarrier || hasQueuedEdits.value || yamlLocal.value) {
      toast(t("The document changed before the pending edits could be applied.")); return;
    }
    if (await actions.apply(changes, { session, version })) emit("close");
  } finally { busy.value = false; }
}
</script>

<template>
  <Modal wide :title="t('Enum name conflicts')" @close="emit('close')">
    <p>{{ t("These spellings are equivalent under name-inconsistent. Choose the name to keep.") }}</p>
    <div class="conflict-variants">
      <label v-for="v in group.variants" :key="v.name">
        <input type="radio" v-model="target" :value="v.name" :disabled="!v.valid || busy" />
        <b class="mono">{{ v.name }}</b>
        <span class="muted">{{ t("{n} uses", { n: v.occurrences.length }) }}</span>
        <span v-if="v.name === group.preferred" class="muted">{{ t("Preferred spelling") }}</span>
      </label>
    </div>
    <p v-if="group.unresolved" class="conflict-warning">{{ t("Some definition locations could not be resolved safely. Locate and fix them manually before unifying.") }}</p>
    <p v-if="group.duplicate" class="conflict-warning">{{ t("Unifying these names would create duplicate names inside an enum table. Resolve that table manually first.") }}</p>
    <section>
      <h4>{{ t("Definition sources ({n})", { n: group.sources.length }) }}</h4>
      <table class="list conflict-table">
        <thead><tr><th>{{ t("Name") }}</th><th>{{ t("Value") }}</th><th>{{ t("Definition location") }}</th><th></th></tr></thead>
        <tbody><tr v-for="s in group.sources" :key="s.id">
          <td class="mono">{{ s.name }}</td><td class="mono">{{ s.value }}</td>
          <td>{{ s.label }} <span class="muted mono">{{ s.file || store.state?.file }}{{ s.line ? ':' + s.line : '' }}</span></td>
          <td><button class="small" :disabled="blocked" @click="locateSource(s)">{{ t("Locate definition") }}</button></td>
        </tr></tbody>
      </table>
    </section>
    <section v-for="v in group.variants" :key="v.name">
      <h4>{{ v.name }} · {{ t("{n} uses", { n: v.occurrences.length }) }}</h4>
      <table class="list conflict-table">
        <thead><tr><th>{{ t("Value") }}</th><th>{{ t("Signal or flag location") }}</th><th>{{ t("Definition location") }}</th><th></th></tr></thead>
        <tbody><tr v-for="o in v.occurrences" :key="JSON.stringify(o.node)">
          <td class="mono">{{ o.value }}</td><td>{{ o.label }}</td>
          <td><button v-if="sourceOf(o)" class="small" :disabled="blocked" @click="locateSource(sourceOf(o))">{{ sourceOf(o)?.label }}</button><span v-else class="muted">—</span></td>
          <td><button class="small" :disabled="blocked" @click="locateUse(o)">{{ t("Locate use") }}</button></td>
        </tr></tbody>
      </table>
    </section>
    <template #footer>
      <span class="note">{{ t("{n} source values to rename", { n: ops.length }) }}</span>
      <button @click="emit('close')">{{ t("Cancel") }}</button>
      <button class="primary" :disabled="blocked || !ops.length || store.state?.readonly" @click="unify">{{ t("Unify names") }}</button>
    </template>
  </Modal>
</template>

<style scoped>
.conflict-variants { display: flex; flex-wrap: wrap; gap: 8px 16px; }
.conflict-variants label { display: flex; align-items: center; gap: 6px; }
.conflict-table { width: 100%; margin-top: 6px; }
.conflict-table td { white-space: normal; overflow-wrap: anywhere; }
.conflict-warning { color: var(--warning); }
</style>
