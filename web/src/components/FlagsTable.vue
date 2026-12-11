<script setup lang="ts">
import Icon from "./Icon.vue";
// Flags of a bit field: bit, length, name, description. Flags ticked in the first column move together by a bit (#150).
import { computed, ref, watch } from "vue";
import { actions, editorViewData, hasFlagListEdits, lang, queueEditorOps, structureEditBlocked, toast } from "../store";
import { editLocalizedText } from "../editorBatch";
import { parseInteger } from "@mapcan/forms";
import { flagFits, getAt, pathKey, shiftedFlags, startsWith, txt, uniqueName } from "../model";
import type { Diagnostic, Path } from "../types";
import { t } from "../i18n";

/* eslint-disable @typescript-eslint/no-explicit-any */
const props = defineProps<{
  path: Path;                // path of the signal
  flags: any[] | undefined;
  readonly?: boolean;
  diags: Diagnostic[];
  /** Length of the field, bits (null: not known, the flags are not shifted). */
  fieldLength?: number | null;
}>();

const blocked = computed(() => !!props.readonly || structureEditBlocked.value);
const latest = (): any[] => getAt(editorViewData.value, [...props.path, "flags"]) ?? [];
const picked = ref(new Set<number>());
watch(() => pathKey(props.path), () => { picked.value = new Set(); });
const count = computed(() => props.flags?.length ?? 0);
const allPicked = computed(() => count.value > 0 && picked.value.size === count.value);

function pick(i: number, on: boolean) {
  const s = new Set(picked.value);
  if (on) s.add(i);
  else s.delete(i);
  picked.value = s;
}

function pickAll(on: boolean) {
  picked.value = new Set(on ? Array.from({ length: count.value }, (_, i) => i) : []);
}

/** Move the ticked flags by `delta` bits, all in one step; nothing moves if one would not fit. */
function shift(delta: number) {
  const which = [...picked.value].filter((i) => i < count.value).sort((a, b) => a - b);
  if (!which.length || props.fieldLength == null) return;
  if (blocked.value) return;
  const bits = shiftedFlags(latest(), which, delta, props.fieldLength);
  if (!bits) {
    toast(t("The flags do not move: one would leave the field or land on another flag"));
    return;
  }
  void queueEditorOps(which.map((i, k) => ({ op: "set" as const, path: [...props.path, "flags", i, "bit"], value: bits[k] })));
}

function rowDiags(i: number) {
  return props.diags.filter((d) => startsWith(d.node, [...props.path, "flags", i]));
}

function setInt(i: number, key: string, e: Event) {
  if (blocked.value) return;
  const el = e.target as HTMLInputElement;
  const flags = latest(), current = flags[i];
  if (!current) return;
  const s = el.value.trim();
  let n: number | null = null;
  try {
    n = s === "" ? null : parseInteger(s);
    if (n !== null && (key === "bit_length" ? n < 1 || n > 64 : n < 0 || n > 63)) throw new Error();
  } catch {
    el.value = String(props.flags?.[i]?.[key] ?? "");
    return;
  }
  const nextBit = key === "bit" ? n : current.bit;
  const nextLength = key === "bit_length" ? n ?? 1 : current.bit_length ?? 1;
  if (nextBit == null || (props.fieldLength != null && !flagFits(flags, i, nextBit, nextLength, props.fieldLength))) {
    toast(t("The flags do not move: one would leave the field or land on another flag"));
    el.value = String(current[key] ?? (key === "bit_length" ? 1 : ""));
    return;
  }
  if (key === "bit_length" && (n === 1 || n === null)) {
    void queueEditorOps([{ op: "set", path: [...props.path, "flags", i, key], value: null }]);
    return;
  }
  void queueEditorOps([{ op: "set", path: [...props.path, "flags", i, key], value: n }]);
}

function setText(i: number, key: string, e: Event) {
  const v = (e.target as HTMLInputElement).value.trim();
  if (blocked.value || !latest()[i]) return;
  const old = latest()[i]?.[key];
  if (key === "name" && !v) { (e.target as HTMLInputElement).value = String(old ?? ""); return; }
  if (key === "description" && v === txt(old, lang.value)) return;
  const value = key === "description" ? editLocalizedText(old, lang.value, v) : v;
  void queueEditorOps([{ op: "set", path: [...props.path, "flags", i, key], value }]);
}

function add() {
  if (blocked.value) return;
  const flags = latest();
  const limit = props.fieldLength ?? 64;
  let bit = 0;
  while (bit < limit && !flagFits(flags, -1, bit, 1, limit)) bit++;
  if (bit >= limit) { toast(t("No free bits left in the field")); return; }
  const signals = getAt(editorViewData.value, props.path.slice(0, -1)) ?? [];
  const taken: string[] = signals.flatMap((s: any) => [s.name, ...(s.flags ?? []).map((fl: any) => fl.name)]);
  void queueEditorOps([{ op: "insert", path: [...props.path, "flags"], value: { bit, name: uniqueName("flag", taken) } }]);
}
function remove(i: number) {
  if (blocked.value) return;
  const flags = latest();
  if (!flags[i]) return;
  picked.value = new Set([...picked.value].filter(n => n !== i).map(n => n > i ? n - 1 : n));
  if (flags.length === 1) void queueEditorOps([{ op: "remove", path: [...props.path, "flags"] }]);
  else void queueEditorOps([{ op: "remove", path: [...props.path, "flags", i] }]);
}
</script>

<template>
  <section class="subtable">
    <header>
      <h4>{{ t("Bit field flags") }}</h4>
      <span v-if="!readonly && fieldLength != null && flags?.length" class="flag-shift">
        <span class="muted">{{ t("Shift the ticked flags:") }}</span>
        <button class="small" :disabled="blocked || !picked.size" :title="t('One bit lower')" @click="shift(-1)">{{ t("bit −1") }}</button>
        <button class="small" :disabled="blocked || !picked.size" :title="t('One bit higher')" @click="shift(1)">{{ t("bit +1") }}</button>
      </span>
      <span class="header-actions">
        <slot name="actions" />
        <button v-if="!readonly" class="small" :disabled="blocked" @click="add">{{ t("+ Field") }}</button>
      </span>
    </header>
    <table v-if="flags?.length">
      <thead><tr><th v-if="!readonly" class="pick"><input type="checkbox" :checked="allPicked" :aria-label="t('Tick all flags')"
                                                          @change="pickAll(($event.target as HTMLInputElement).checked)" /></th>
        <th class="num">{{ t("Bit") }}</th><th class="num">{{ t("Length") }}</th><th>{{ t("Name") }}</th><th>{{ t("Description") }}</th><th></th></tr></thead>
      <tbody>
        <tr v-for="(f, i) in flags" :key="i" :class="rowDiags(i)[0]?.level">
          <td v-if="!readonly" class="pick"><input type="checkbox" :checked="picked.has(i)" :aria-label="t('Tick flag {name}', { name: f.name })"
                                                   @change="pick(i, ($event.target as HTMLInputElement).checked)" /></td>
          <td class="num"><input class="mono" :value="f.bit" :readonly="blocked" @change="setInt(i, 'bit', $event)" /></td>
          <td class="num"><input class="mono" :value="f.bit_length ?? 1" :readonly="blocked" @change="setInt(i, 'bit_length', $event)" /></td>
          <td>
            <input class="mono" :value="f.name" :readonly="blocked" @change="setText(i, 'name', $event)" />
            <div v-for="d in rowDiags(i)" :key="d.message" class="field-msg" :class="d.level">{{ d.message }}</div>
          </td>
          <td><input :value="txt(f.description, lang)" :readonly="blocked" @change="setText(i, 'description', $event)" /></td>
          <td class="act">
            <button class="icon" :title="t('Open')" :disabled="hasFlagListEdits" @click="actions.select([...path, 'flags', i])"><Icon name="chevr" /></button>
            <button v-if="!readonly" class="icon" :title="t('Delete')" :disabled="blocked" @click="remove(i)"><Icon name="close" /></button>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-else class="muted">{{ t("No flags.") }}</p>
  </section>
</template>
