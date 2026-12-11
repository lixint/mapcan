<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { actions, askUser, flushQueuedEdits, hasQueuedEdits, store, viewData, toast } from "../store";
import { getAt, isCanopen, samePath } from "../model";
import { effectiveStructure, planStructureRemoval, structureNames, structureRemovalOps, TEMPLATES } from "../structures";
import { withSdo } from "../od";
import type { Op, Path } from "../types";
import { t } from "../i18n";
import Icon from "./Icon.vue";

const props = defineProps<{ owner: Path; active: string }>();
const emit = defineEmits<{ select: [name: string] }>();
const adding = ref(false);
const more = ref(false);
const closeMore = () => { more.value = false; };
onMounted(() => window.addEventListener("click", closeMore));
onBeforeUnmount(() => window.removeEventListener("click", closeMore));
const name = ref("");
const kind = ref("enum");
const bus = computed(() => getAt(viewData.value, props.owner.slice(0, 2)));
const owner = computed(() => getAt(viewData.value, props.owner));
const readonly = computed(() => !!store.state?.readonly);
const removing = ref(false);
const blocked = computed(() => readonly.value || removing.value || store.editBarrier || (store.busy && !store.queueSending));
const disabledNames = computed(() => Object.keys(owner.value?.structures ?? {}).filter(n => owner.value.structures[n]?.enabled === false && !names.value.includes(n)));
const names = computed(() => [
  ...(isCanopen(bus.value) && (owner.value?.objects_enabled !== false
    || (props.owner.length === 4 && bus.value?.objects_enabled !== false && (bus.value?.objects ?? []).some((o: { locked?: boolean }) => o.locked))) ? ["objects"] : []),
  ...structureNames(viewData.value, props.owner),
]);
const title = (n: string) => n === "objects" ? t("Objects")
  : effectiveStructure(viewData.value, props.owner, n)?.title === "States" ? t("States")
    : effectiveStructure(viewData.value, props.owner, n)?.title || n;
function locked(n: string) {
  if (n === "objects") return (bus.value?.objects ?? []).some((o: { locked?: boolean }) => o.locked);
  const def = bus.value?.structures?.[n];
  return def?.enabled !== false && (def?.locked ?? []).length > 0;
}
async function remove(n: string) {
  if (!n || blocked.value) return;
  removing.value = true;
  const target = props.owner.slice();
  try {
    if (!(await flushQueuedEdits()) || !samePath(props.owner, target) || readonly.value || locked(n)) return;
    if (n === "objects") {
      const ops: Op[] = [{ op: "set", path: [...target, "objects_enabled"], value: false }];
      if (await actions.apply(withSdo(viewData.value, target.slice(0, 2), ops)) && props.active === n) emit("select", "");
      return;
    }
    const state = store.state;
    if (!state || store.busy || hasQueuedEdits.value) return;
    const plan = planStructureRemoval(viewData.value, target, n);
    const scope = target.length === 2
      ? t("Delete {name} from this bus and all same-name node definitions ({n} node configurations).", { name: n, n: plan.nodeCount })
      : t("Delete {name} from this node only.", { name: n });
    const count = plan.references.length;
    const sample = plan.references.slice(0, 8).map(r => r.name).join("\n");
    const message = count
      ? scope + "\n\n" + t("{n} signal, flag or SDO value reference(s) will be affected.", { n: count }) + "\n" + sample +
        (count > 8 ? "\n" + t("And {n} more references.", { n: count - 8 }) : "") + "\n\n" +
        (plan.canConvert ? t("Convert to independent definitions to keep the effective values of each reference, or clear the references and their values. Signals and their positions are kept.")
          : t("Some references cannot be resolved. Only clearing references and values is available.")
        )
      : scope;
    const answer = await askUser(t("Remove structure"), message, count ? [
      { label: t("Cancel"), value: "cancel" },
      ...(plan.canConvert ? [{ label: t("Convert to independent definitions"), value: "independent", kind: "primary" as const }] : []),
      { label: t("Clear references and values"), value: "clear", kind: "danger" },
    ] : [{ label: t("Cancel"), value: "cancel" }, { label: t("Delete"), value: "clear", kind: "danger" }]);
    if (answer !== "independent" && answer !== "clear") return;
    if (!samePath(props.owner, target) || store.state?.session_id !== state.session_id ||
        store.state?.version !== state.version || hasQueuedEdits.value || store.busy) {
      toast(t("The document changed before the pending edits could be applied.")); return;
    }
    if (await actions.apply(structureRemovalOps(plan, answer), { session: state.session_id, version: state.version }) &&
        props.active === n) emit("select", "");
  } catch (e) { toast(e instanceof Error ? e.message : String(e)); }
  finally { removing.value = false; }
}
async function add() {
  if (blocked.value || hasQueuedEdits.value) return;
  const n = name.value.trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) { toast(t("Use an identifier: letters, digits and underscore.")); return; }
  if (names.value.includes(n)) { toast(t("This structure already exists.")); return; }
  if (n === "objects" && !isCanopen(bus.value)) { toast(t("Objects are available on CANopen buses.")); return; }
  const preset = isCanopen(bus.value) && Object.hasOwn(TEMPLATES, n) ? TEMPLATES[n] : undefined;
  // Deleted names start fresh; disabled definitions must be explicitly cleaned up first.
  const existing = owner.value?.structures?.[n];
  if (existing?.enabled === false && (Object.keys(existing.values ?? {}).length ||
      (props.owner.length === 2 && (bus.value?.devices ?? []).some((d: any) => Object.hasOwn(d.structures ?? {}, n))))) {
    toast(t("Delete the disabled definition before creating it again.")); return;
  }
  const inherited = props.owner.length === 4 && bus.value?.structures?.[n]?.enabled !== false ? bus.value?.structures?.[n] : undefined;
  const value = { kind: inherited?.kind ?? preset?.kind ?? kind.value, values: {}, enabled: true };
  const op = n === "objects" ? { op: "set" as const, path: [...props.owner, "objects_enabled"], value: true }
    : { op: "set" as const, path: [...props.owner, "structures", n], value };
  if (await actions.apply(n === "objects" ? withSdo(viewData.value, props.owner.slice(0, 2), [op]) : [op])) { adding.value = false; name.value = ""; emit("select", n); }
}
</script>

<template>
  <!-- A segmented switch: Overview, Objects and the structures; "Structure" adds one, the "..." menu removes the open one -->
  <div class="structure-nav">
    <div class="structure-bar">
      <nav class="structure-tabs" role="tablist" :aria-label="t('Structures')">
        <button class="tab" role="tab" :data-l="t('Overview')" :class="{ active: !active }" :aria-selected="!active" @click="emit('select', '')">{{ t("Overview") }}</button>
        <button v-for="n in names" :key="n" class="tab" role="tab" :data-l="title(n)" :class="{ active: active === n }" :aria-selected="active === n"
                @click="emit('select', n)">{{ title(n) }}</button>
      </nav>
      <button v-if="!readonly" class="tab-add" :class="{ active: adding }" :aria-expanded="adding" @click="adding = !adding">
        <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>{{ t("Structure") }}
      </button>
      <span class="spacer" />
      <div v-if="!readonly" class="menu">
        <button class="icon" :disabled="blocked || (!active && !disabledNames.length)" :title="t('More')" :aria-label="t('More')" aria-haspopup="menu" :aria-expanded="more" @click.stop="more = !more">
          <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h.01M8 8h.01M12.5 8h.01" /></svg>
        </button>
        <div v-if="more" class="dropdown" role="menu" @click="more = false">
          <button v-if="active" role="menuitem" class="dd-icon" :disabled="blocked || locked(active)"
                  :title="locked(active) ? t('Unlock the bus entries before removing this structure.') : undefined"
                  @click="remove(active)"><Icon name="trash" />{{ t("Remove structure") }}</button>
          <button v-for="n in disabledNames" :key="n" role="menuitem" class="dd-icon" :disabled="blocked || locked(n)"
                  @click="remove(n)"><Icon name="trash" />{{ t("Delete disabled definition {name}", { name: n }) }}</button>
        </div>
      </div>
    </div>
    <form v-if="adding" class="structure-add" @submit.prevent="add">
      <input v-model="name" :aria-label="t('Identifier')" :placeholder="t('Identifier')" list="structure-presets" />
      <datalist id="structure-presets"><option v-for="n in (isCanopen(bus) ? ['states', 'eec', 'objects', 'warnings', 'fault', 'mode'] : [])" :key="n" :value="n" /></datalist>
      <select v-model="kind" :aria-label="t('Structure type')"><option value="enum">{{ t("Enumeration") }}</option><option value="bitmask">{{ t("Bit mask") }}</option></select>
      <button type="submit" :disabled="blocked || hasQueuedEdits">{{ t("Add") }}</button>
    </form>
  </div>
</template>
