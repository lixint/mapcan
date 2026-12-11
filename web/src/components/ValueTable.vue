<script setup lang="ts">
import Icon from "./Icon.vue";
// Table of enum values: value, name, description. Writes values[key] with set/rename_key operations.
import { computed } from "vue";
import { editorViewData, lang, queueEditorOps, structureEditBlocked, toast } from "../store";
import { editLocalizedText } from "../editorBatch";
import { parseInteger } from "@mapcan/forms";
import { getAt, nextFreeKey, startsWith, txt } from "../model";
import type { Diagnostic, Op, Path } from "../types";
import { t } from "../i18n";

const props = defineProps<{
  path: Path;                       // path of the signal or flag
  values: Record<string, unknown> | undefined;
  hex?: boolean;
  readonly?: boolean;
  diags: Diagnostic[];
  title?: string;
}>();

const blocked = computed(() => !!props.readonly || structureEditBlocked.value);
const latest = () => getAt(editorViewData.value, [...props.path, "values"]) as Record<string, unknown> | undefined;

interface Row {
  key: string;
  num: number;
  name: string;
  description: string;
  raw: unknown;
}

const rows = computed<Row[]>(() =>
  Object.entries(props.values ?? {})
    .map(([key, raw]) => {
      const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
      return {
        key, num: Number(key), raw,
        name: o ? String(o.name ?? "") : String(raw ?? ""),
        description: o ? txt(o.description, lang.value) : "",
      };
    })
    .sort((a, b) => a.num - b.num),
);

const fmt = (n: number) => (props.hex && n >= 0 ? "0x" + n.toString(16).toUpperCase().padStart(2, "0") : String(n));

function rowDiags(r: Row) {
  return props.diags.filter((d) => startsWith(d.node, [...props.path, "values"]) && String(d.node[props.path.length + 1]) === r.key);
}

function apply(ops: Op[]) {
  if (!blocked.value) void queueEditorOps(ops);
}

function setValue(r: Row, e: Event) {
  const s = (e.target as HTMLInputElement).value.trim();
  let n = NaN;
  try { n = parseInteger(s); } catch { /* the previous value is put back below */ }
  if (!Number.isSafeInteger(n)) {
    (e.target as HTMLInputElement).value = fmt(r.num);
    return;
  }
  if (n === r.num) return;
  const values = latest() ?? {};
  if (!Object.hasOwn(values, r.key)) return;
  if (Object.keys(values).some(key => Number(key) === n)) {
    toast(t("Value {n} is already in the table", { n }));
    (e.target as HTMLInputElement).value = fmt(r.num);
    return;
  }
  apply([{ op: "rename_key", path: [...props.path, "values", r.key], new_key: String(n) }]);
}

function setEntry(r: Row, field: "name" | "description", e: Event) {
  const v = (e.target as HTMLInputElement).value.trim();
  const values = latest() ?? {};
  if (!Object.hasOwn(values, r.key)) return;
  const raw = values[r.key];
  const old = raw && typeof raw === "object" ? { ...(raw as Record<string, unknown>) } : {};
  const isObject = !!raw && typeof raw === "object" && !Array.isArray(raw);
  const previousName = String(isObject ? old.name ?? "" : raw ?? "");
  const entryPath = [...props.path, "values", r.key];
  if (field === "name") {
    if (!v) { (e.target as HTMLInputElement).value = previousName; return; }
    if (v !== previousName) apply([{ op: "set", path: isObject ? [...entryPath, "name"] : entryPath, value: v }]);
    return;
  }
  if (v === txt(old.description, lang.value)) return;
  if (isObject) apply([{ op: "set", path: [...entryPath, "description"], value: editLocalizedText(old.description, lang.value, v) }]);
  else if (v) apply([{ op: "set", path: entryPath, value: { name: previousName, description: v } }]);
}

function add() {
  const values = latest();
  const k = nextFreeKey(values);
  if (!values) apply([{ op: "set", path: [...props.path, "values"], value: { [k]: `VALUE_${k}` } }]);
  else apply([{ op: "set", path: [...props.path, "values", String(k)], value: `VALUE_${k}` }]);
}

function remove(r: Row) {
  const values = latest() ?? {};
  if (!Object.hasOwn(values, r.key)) return;
  if (Object.keys(values).length === 1) apply([{ op: "remove", path: [...props.path, "values"] }]);
  else apply([{ op: "remove", path: [...props.path, "values", r.key] }]);
}
</script>

<template>
  <section class="subtable">
    <header>
      <h4>{{ title ?? t("Values") }}</h4>
      <span class="header-actions">
        <slot name="actions" />
        <button v-if="!readonly" class="small" :disabled="blocked" @click="add">{{ t("+ Value") }}</button>
      </span>
    </header>
    <table v-if="rows.length">
      <thead><tr><th class="num">{{ t("Value") }}</th><th>{{ t("Name") }}</th><th>{{ t("Description") }}</th><th v-if="!readonly"></th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.key" :class="rowDiags(r)[0]?.level">
          <td class="num"><input class="mono" :value="fmt(r.num)" :readonly="blocked" @change="setValue(r, $event)" /></td>
          <td>
            <input class="mono" :value="r.name" :readonly="blocked" @change="setEntry(r, 'name', $event)" />
            <div v-for="d in rowDiags(r)" :key="d.message" class="field-msg" :class="d.level">{{ d.message }}</div>
          </td>
          <td><input :value="r.description" :readonly="blocked" @change="setEntry(r, 'description', $event)" /></td>
          <td v-if="!readonly" class="act"><button class="icon" :disabled="blocked" :title="t('Delete')" @click="remove(r)"><Icon name="close" /></button></td>
        </tr>
      </tbody>
    </table>
    <p v-else class="muted">{{ t("The value table is empty.") }}</p>
  </section>
</template>
