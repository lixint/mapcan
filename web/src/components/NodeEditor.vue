<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { hex, rangeLabel } from "../bits";
import Icon from "./Icon.vue";
import SepText from "./SepText.vue";
import { addBus, addDevice, addDeviceInFile, addFrame, addRevision, addSdo, addSignal, canRename, duplicateNode, receiveFrame, removeNode, removeSelected,
  renameNode, detachFrame, canDetachFrame, frameAssociated } from "../edit";
import { applies, CANOPEN_DLC, describe, encodingChangeOps, fieldHelp, FORMS, isRequired, optionsOf, parseInteger, ParseError,
  placeholderOf, UI_HELP, type FieldDef, type FormContext, type FormKind } from "@mapcan/forms";
import { canonicalPath, deviceLabel, displayName, getAt, HISTORY_PATH, isCanopen, namedTable, nodeKind, OBJECTS, ownerPath, pathKey, samePath,
  startsWith, txt } from "../model";
import { actions, askUser, includedPath, lang, resolvedFrames, selectedFramePath, selectedResolvedFrame, store, toast,
  viewData, editorViewData, hasQueuedEdits, queueEditorOps, structureEditBlocked } from "../store";
import { implicitReceiverNames, isQueuedProperty, receiverOps, visibleReceiverNames } from "../editorBatch";
import type { Diagnostic, Op, Path, ResolvedFrame } from "../types";
import BitGrid from "./BitGrid.vue";
import SdoFrame from "./SdoFrame.vue";
import DocumentRequisites from "./DocumentRequisites.vue";
import FieldInput from "./FieldInput.vue";
import FlagsTable from "./FlagsTable.vue";
import HelpTip from "./HelpTip.vue";
import HistoryEditor from "./HistoryEditor.vue";
import InlineRename from "./InlineRename.vue";
import StructureImport from "./StructureImport.vue";
import StructureNavigation from "./StructureNavigation.vue";
import StructuresPanel from "./StructuresPanel.vue";
import { effectiveStructure, structureNames, structureOwner as valueOwner } from "../structures";
import ObjectsTable from "./ObjectsTable.vue";
import RevisionTimeline from "./RevisionTimeline.vue";
import { dictionary, kindOf, objectTypeOps, objectValue, sdoEnabled, withSdo } from "../od";
import ValueTable from "./ValueTable.vue";
import { t } from "../i18n";
import { protocolConversionOps, decodeJ1939, type BusProtocol } from "../protocolConversion";
import { linkedFrameOps, physicalRange, encodeJ1939 } from "../linkedFrame";
import { assignableFrame, planAssignment } from "../frameAssignment";
import { copyFrames, pasteFrames, rxCandidates, addRxOps } from "../frameClipboard";
import { planBatchFrames, type BatchFrameMode, type DetachMode } from "../frameDetach";


const path = computed<Path>(() => store.selected);
const kind = computed(() => nodeKind(path.value));
// Together with the included files (include): their nodes are edited here, the edits go to their own file
const data = computed(() => editorViewData.value);
const node = computed(() => getAt(data.value, kind.value === "document" ? ["document"] : path.value));
const structureOwner = computed<Path | null>(() => {
  if (kind.value === "bus" || kind.value === "device") return path.value;
  if (["objects", "object", "od_entry"].includes(kind.value)) return path.value.slice(0, path.value.indexOf("objects"));
  return null;
});
const activeStructure = ref("");
watch(() => pathKey(path.value), () => { activeStructure.value = ""; });
async function selectStructure(name: string) {
  const owner = structureOwner.value;
  if (!owner) return;
  if (name === "objects") { activeStructure.value = ""; await actions.select([...owner, OBJECTS]); }
  else { await actions.select(owner); activeStructure.value = name; }
}
const boundStructure = computed(() => typeof node.value?.values === "string" && node.value.values.startsWith("structure:")
  ? node.value.values.slice(10) : "");
const valueStructures = computed(() => ["signal", "flag"].includes(kind.value)
  ? structureNames(data.value, valueOwner(path.value)).filter((name) => kind.value !== "flag"
    || effectiveStructure(data.value, valueOwner(path.value), name)?.kind !== "bitmask") : []);
const structureValues = computed(() => boundStructure.value
  ? effectiveStructure(data.value, valueOwner(path.value), boundStructure.value)?.values ?? {} : {});
/** Structures a signal or a flag can take its values from, for the "Import from structure" button. */
const structureOptions = computed(() => valueStructures.value.map((name) => ({ name,
  title: effectiveStructure(data.value, valueOwner(path.value), name)?.title || name })));
/** Bind the signal or flag to a structure (its values come from there); "" gives it its own values again. */
async function bindStructure(name: string) {
  const ops: Op[] = [{ op: "set", path: [...path.value, "values"], value: name ? `structure:${name}` : null }];
  if (name) {
    const owner = valueOwner(path.value);
    const structure = effectiveStructure(data.value, owner, name);
    const ownStructure = getAt(data.value, [...owner, "structures", name]);
    const busStructure = getAt(data.value, [...owner.slice(0, 2), "structures", name]);
    if (!ownStructure && (!busStructure || busStructure.enabled === false)) {
      ops.unshift({ op: "set", path: [...owner, "structures", name], value: { kind: structure?.kind ?? "enum", values: {} } });
    }
    if (kind.value === "signal") {
      const encoding = structure?.kind === "bitmask" ? "bitfield" : "enum";
      ops.push(...encodingChangeOps(path.value, node.value, encoding));
      ops.push({ op: "set", path: [...path.value, "encoding"], value: encoding });
      if (node.value?.flags) ops.push({ op: "set", path: [...path.value, "flags"], value: null });
      // Encoding defaults may clear values; keep the selected reference last.
      ops.push({ op: "set", path: [...path.value, "values"], value: `structure:${name}` });
    }
  }
  await actions.apply(ops);
}
const includedFile = computed(() => includedPath(path.value));
const fileMenu = ref(false);
const closeFileMenu = () => { fileMenu.value = false; };
onMounted(() => window.addEventListener("click", closeFileMenu));
onBeforeUnmount(() => window.removeEventListener("click", closeFileMenu));
// bus.frame.signal.flag: how dashboards, plots and logs refer to the node (docs/format.md)
const refPath = computed(() => canonicalPath(data.value, path.value));

async function copyRefPath(text: string | null = refPath.value) {
  try {
    await navigator.clipboard.writeText(text!);
    toast(t("Copied {path}", { path: text }), "info");
  } catch {
    toast(t("Could not copy to the clipboard"));
  }
}
const readonly = computed(() => !!store.state?.readonly);
const atomicBlocked = computed(() => readonly.value || store.busy || hasQueuedEdits.value || store.editBarrier);
const diags = computed(() => store.state?.diagnostics ?? []);
// A signal of a CANopen frame is a dictionary object (CiA 301): the editor calls it so (#151)
const canopen = computed(() => path.value[0] === "buses" && isCanopen(getAt(data.value, path.value.slice(0, 2))));

// What the form's conditions know about the node (see FormContext in packages/forms/src/spec.ts)
const formCtx = computed<FormContext>(() => {
  const s = kind.value === "signal" ? rsignal.value : null;
  const bus = path.value[0] === "buses" ? getAt(data.value, path.value.slice(0, 2)) : null;
  const frame = kind.value === "frame" ? rframe.value : undefined;
  const form = FORMS[kind.value as FormKind] ?? [];
  return {
    values: Object.fromEntries(form.flatMap((sec) => sec.fields).map((f) => [f.key, kind.value === "frame" && ["pgn", "priority", "destination", "extended"].includes(f.key) ? shownValue(f) : fieldValue(f)])),
    protocol: bus ? (bus.protocol === "j1939" && kind.value === "signal" && rframe.value?.extended === false ? "can" : bus.protocol ?? "canopen") : "",
    fd: !!bus?.fd,
    busBrs: typeof bus?.brs === "boolean" ? bus.brs : null,
    owner: kind.value === "frame" && path.value[2] === "devices"
      ? getAt(data.value, path.value.slice(0, 4))?.name ?? frame?.device ?? null : null,
    devices: (bus?.devices ?? []).filter((d: any) => d?.name)
      .map((d: any) => ({ name: d.name, label: deviceLabel(d, lang.value) })),
    signalEncoding: s?.encoding ?? null,
    bitLength: s?.bit_length ?? null,
    // The selector may be a field of another bit field; the bit field of the selector is not switched itself
    hasSelector: !!s && !!rframe.value?.signals.some((x) => !samePath(x.path, s.path)
      && (x.multiplexer || x.flags.some((f) => f.multiplexer))) && !s.flags.some((f) => f.multiplexer),
    frames: kind.value === "device" ? node.value?.frames ?? [] : undefined,
    hasHistory: kind.value === "document" && (node.value?.history ?? []).length > 0,
  };
});
// Sections of the form with the fields that apply. A field with a value, an error or a warning is shown even if it
// does not apply to the node's type or protocol, otherwise the problem could not be found. Position and
// transmission fields have their own controls above the form.
// Controls of the editor itself in a section: the signal's position, the frame's transmission
const customOf = (title: string | undefined) =>
  kind.value === "signal" && title === "Position" ? "position" as const
    : kind.value === "frame" && title === "Timing" ? "transmission" as const : null;
const sections = computed(() => (FORMS[kind.value as FormKind] ?? [])
  .filter((sec) => !isSdoFrame.value || sec.title === "Routing")
  .map((sec) => ({
    title: sec.title,
    custom: customOf(sec.title),
    fields: sec.fields
      .filter((f) => !(kind.value === "object" && kindOf(node.value) !== "var"
        && ["data_type", "default", "source", "unit"].includes(f.key)))
      .filter((f) => !f.layout && (applies(f, formCtx.value) || fieldValue(f) != null
        || fieldDiags(f).some((d) => d.level !== "info")))
      .map((f) => ({ ...f, help: fieldHelp(kind.value as FormKind, f), isRequired: isRequired(f, formCtx.value),
        shownOptions: optionsOf(f, formCtx.value).filter(([v]) => f.key !== "data_type" || !["array", "record"].includes(String(v))) })),
  }))
  .filter((sec) => sec.fields.length || (sec.custom === "position" ? !!rsignal.value : !!sec.custom)));
const fields = computed(() => sections.value.flatMap((sec) => sec.fields));
// The receiving device a frame of another device is shown under
const viaLabel = computed(() =>
  formCtx.value.devices.find((d) => d.name === store.selectedVia)?.label ?? store.selectedVia);
const hasRequired = computed(() => fields.value.some((f) => f.isRequired));

function fieldValue(def: FieldDef) {
  // An array or a record shows its kind as the data type of the object
  if (kind.value === "object" && def.key === "data_type" && kindOf(node.value) !== "var") return kindOf(node.value);
  return getAt(node.value, def.key.split("."));
}

function shownValue(def: FieldDef) {
  const rf = kind.value === "frame" ? rframe.value : undefined;
  const bus = getAt(data.value, path.value.slice(0, 2));
  if (bus?.protocol === "j1939" && rf?.can_id != null) {
    if (def.key === "id") return rf.can_id;
    if (def.key === "extended") return rf.extended;
    if (rf.extended) {
      const decoded = decodeJ1939(rf.can_id);
      if (def.key === "pgn") return decoded.pgn;
      if (def.key === "priority") return decoded.priority;
      if (def.key === "destination") return decoded.da;
    }
  }
  return fieldValue(def);
}

function sendingAddress(fp: Path, rf?: ResolvedFrame): number | undefined {
  const bus = getAt(data.value, fp.slice(0, 2));
  const sender = rf ? rf.sender : (fp[2] === "devices" ? getAt(data.value, fp.slice(0, 4))?.name : null);
  return bus?.devices?.find((d: any) => d.name === sender)?.address;
}
const standaloneSA = computed(() => kind.value === "frame" && formCtx.value.protocol === "j1939" &&
  rframe.value?.extended && rframe.value.can_id != null && sendingAddress(path.value, rframe.value) == null);
function commitLinked(fp: Path, key: string, v: unknown) {
  const rf = resolvedFrames.value.get(pathKey(fp));
  try {
    const ops = linkedFrameOps(fp, getAt(data.value, fp), rf, key, v, sendingAddress(fp, rf));
    if (ops.length) void actions.apply(ops);
  } catch (e) { toast(e instanceof Error ? e.message : String(e)); }
}
function setStandaloneSA(e: Event) {
  const input = e.target as HTMLInputElement;
  const old = rframe.value?.can_id;
  try {
    const n = parseInteger(input.value);
    commitLinked(path.value, "sa", n);
  } catch (e) { toast(e instanceof Error ? e.message : String(e)); }
  input.value = old == null ? "" : hex(old & 255, 2);
}
const calculatedRange = computed(() => {
  if (kind.value !== "signal" || rsignal.value?.encoding !== "number" || rsignal.value.synthetic) return null;
  return physicalRange(rsignal.value.bit_length, node.value?.representation ?? "unsigned",
    node.value?.factor ?? 1, node.value?.offset ?? 0);
});
function applyCalculatedRange() {
  if (readonly.value || !calculatedRange.value) return;
  const [min, max] = calculatedRange.value;
  void queueEditorOps([{ op: "set", path: [...path.value, "min"], value: min },
    { op: "set", path: [...path.value, "max"], value: max }]);
}

function fieldPath(def: FieldDef): Path {
  return [...path.value, ...def.key.split(".")];
}

function fieldDiags(def: FieldDef) {
  const p = fieldPath(def);
  return diags.value.filter((d) => startsWith(d.node, p));
}

function placeholderFor(def: FieldDef): string {
  // The computed CAN ID of the frame is known here
  if (kind.value === "frame" && def.key === "id" && rframe.value) {
    return hex(rframe.value.can_id, rframe.value.extended ? 8 : 3) + " " + t("(computed)");
  }
  return placeholderOf(def, formCtx.value);
}

async function changeBusProtocol(bp: Path, value: unknown) {
  if (value !== "can" && value !== "j1939" && value !== "canopen") return;
  const state = store.state;
  if (!state || !state.resolved) { toast(t("Resolve the current map before changing the protocol.")); return; }
  if (getAt(data.value, bp)?.protocol === value) return;
  if (state.included.some(part => startsWith(part.path, bp) || startsWith(bp, part.path))) {
    toast(t("Protocol conversion of a bus with included files is not supported yet."));
    return;
  }
  try {
    const ops = protocolConversionOps(data.value, bp, value as BusProtocol, resolvedFrames.value);
    if (!ops.length) return;
    const answer = await askUser(t("Convert bus protocol"),
      t("CAN IDs, signal layouts and routing will be preserved. Protocol-specific fields not supported by the target will be removed (including SPN or CANopen object indexes). The conversion is one undo step. Continue?"),
      [{ label: t("Cancel"), value: "cancel" }, { label: t("Convert"), value: "ok", kind: "primary" }]);
    if (answer !== "ok") return;
    if (store.state?.version !== state.version || store.state?.file !== state.file) {
      toast(t("The map changed. Please retry protocol conversion."));
      return;
    }
    await actions.apply(ops);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e));
  }
}

function commit(def: FieldDef, value: unknown, at?: Path) {
  const target = at ? at.slice(0, -def.key.split(".").length) : path.value;
  if (isQueuedProperty(nodeKind(target), def.key)) {
    if (!getAt(data.value, target) || structureEditBlocked.value) return;
    if (def.key === "receivers") {
      const rf = resolvedFrames.value.get(pathKey(target));
      const current = getAt(data.value, [...target, "receivers"]) ?? [];
      const confirmed = getAt(viewData.value, [...target, "receivers"]) ?? [];
      const implicit = implicitReceiverNames(rf?.receivers ?? [], confirmed,
        rf?.direction === "rx" && target[2] === "devices" ? getAt(data.value, target.slice(0, 4))?.name ?? null : null);
      void queueEditorOps(receiverOps(target, current, Array.isArray(value) ? value : [], implicit, rf?.sender ?? null));
    } else void queueEditorOps([{ op: "set", path: [...target, ...def.key.split(".")], value }]);
    return;
  }
  const bus = getAt(data.value, target.slice(0, 2));
  if (bus?.protocol === "j1939" && nodeKind(target) === "frame" && ["id", "pgn", "priority", "destination", "extended"].includes(def.key)) {
    commitLinked(target, def.key, value); return;
  }
  if (bus?.protocol === "j1939" && nodeKind(target) === "device" && def.key === "address" && typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 253) {
    const device = getAt(data.value, target);
    if ((bus.devices ?? []).some((d: any) => d.name !== device.name && d.address === value)) {
      toast(t("This J1939 source address is already used by another node.")); return;
    }
    const ops: Op[] = [{ op: "set", path: [...target, "address"], value }];
    for (const rf of resolvedFrames.value.values()) {
      if (rf.path[1] !== target[1] || rf.sender !== device.name || !rf.extended || rf.can_id == null) continue;
      const f = getAt(data.value, rf.path);
      if (f?.id == null) continue;
      const d = decodeJ1939(rf.can_id);
      ops.push(...linkedFrameOps(rf.path, f, rf, "id", encodeJ1939(d.pgn, d.priority, value, d.da ?? 255), value));
    }
    void actions.apply(ops); return;
  }
  if (nodeKind(target) === "frame" && def.key === "extended" && !value && (resolvedFrames.value.get(pathKey(target))?.can_id ?? getAt(data.value, target)?.id ?? 0) > 0x7ff) {
    toast(t("Enter an 11-bit CAN ID (0x000–0x7FF) before clearing the 29-bit flag.")); return;
  }
  if (def.key === "protocol") {
    void changeBusProtocol(at ? at.slice(0, -1) : path.value, value);
    return;
  }
  // The selection moved before the field lost focus: the value goes to the node the field belongs to
  const owner = at ? at.slice(0, at.length - def.key.split(".").length) : null;
  if (owner && !samePath(owner, path.value)) {
    if (def.key === "name") void renameNode(owner, String(value ?? "")).then((err) => { if (err) toast(err); });
    else void actions.apply([{ op: "set", path: at!, value }]);
    return;
  }
  // The name goes through renameNode: a check that it is free, and the frames' receivers updated when a device is renamed
  if (def.key === "name" && canRename(path.value)) {
    void renameNode(path.value, String(value ?? "")).then((err) => { if (err) toast(err); });
    return;
  }
  // A dictionary object becomes a variable or an object of entries; its value is a number unless it is a string
  // An edit of the dictionary carries over to the object of the SDO frames of the devices
  const dict = (ops: Op[]) => (kind.value === "object" || kind.value === "od_entry" ? withSdo(data.value, path.value.slice(0, 2), ops) : ops);
  if (kind.value === "object" && def.key === "data_type") {
    void actions.apply(dict(objectTypeOps(path.value, node.value ?? {}, String(value ?? ""))));
    return;
  }
  if ((kind.value === "object" || kind.value === "od_entry") && def.key === "default") value = objectValue(value, node.value?.data_type);
  // Changing the CANopen type: a written length not allowed for the new type is removed, the type's length applies
  const allowed = kind.value === "frame" && def.key === "canopen" ? CANOPEN_DLC[String(value ?? "")] : undefined;
  const length = node.value?.length;
  // encoding is required for an SDO value: a new value is created with encoding: number right away
  // Without an identifier an SDO exchange has no value: the value mapping is removed as a whole
  if (kind.value === "sdo" && def.key === "value.name" && (node.value?.value == null || !value)) {
    if (value) void actions.apply([{ op: "set", path: [...path.value, "value"], value: { name: value, encoding: "number", bit_length: 32 } }]);
    else if (node.value?.value != null) void actions.apply([{ op: "remove", path: [...path.value, "value"] }]);
    return;
  }
  // A new encoding starts with its defaults: the fields of the former one are removed in the same step
  if (kind.value === "signal" && def.key === "encoding" && value && value !== node.value?.encoding) {
    void actions.apply(encodingChangeOps(path.value, node.value ?? {}, String(value)));
    return;
  }
  // A device named as the sender does not receive the frame: it leaves the receivers
  const rec = node.value?.receivers;
  const leaves = kind.value === "frame" && def.key === "sender" && Array.isArray(rec) && rec.includes(value);
  const rest = leaves ? rec.filter((r: unknown) => r !== value) : [];
  void actions.apply(dict([{ op: "set", path: [...path.value, ...def.key.split(".")], value },
    ...(allowed && length != null && !allowed.includes(length) ? [{ op: "remove" as const, path: [...path.value, "length"] }] : []),
    ...(leaves ? [rest.length ? { op: "set" as const, path: [...path.value, "receivers"], value: rest }
      : { op: "remove" as const, path: [...path.value, "receivers"] }] : [])]));
}

// The heading has the title for people (with the abbreviation for a device) and the identifier; each part is edited with a double click
const renaming = ref<"name" | "short" | "title" | null>(null);
const nodeTitle = computed(() => (["bus", "device", "frame", "signal"].includes(head.value.kind) ? txt(head.value.node?.title, lang.value) : ""));
watch(() => pathKey(path.value), () => { renaming.value = null; });

// Keys whose messages are shown at the form's fields and in the tables (values, flags, position, transmission)
const SHOWN_ELSEWHERE = ["values", "flags", "start_bit", "bit_length", "byte", "bit", "byte_length",
  "trigger", "cycle_ms", "signals", "frames", "devices", "sdo", "history"];

/** Messages of the node not shown at any field: on the node itself or on a field that is not in the form. */
const ownDiags = computed(() => {
  const shown = new Set([...fields.value.map((f) => f.key.split(".")[0]), ...SHOWN_ELSEWHERE]);
  const n = path.value.length;
  return diags.value.filter((d) => {
    if (d.level === "info") return false;
    if (kind.value === "document" && d.node.length === 0) return true;
    if (samePath(d.node, path.value)) return !layoutDiags.value.includes(d);
    return samePath(ownerPath(d.node), path.value) && !shown.has(String(d.node[n]));
  });
});

// ------------------------------------------------------------------ breadcrumbs

const crumbs = computed(() => {
  const out: Array<{ label: string; path: Path }> = [];
  // The path stops above the node in the heading; the object dictionary is a tab of its owner, so it shares its heading
  const p = kind.value === "objects" ? path.value.slice(0, -1) : head.value.path;
  for (let n = 2; n < p.length; n++) {
    const sub = p.slice(0, n);
    const k = nodeKind(sub);
    if (k === "unknown" || k === "document") continue;
    const nd = getAt(data.value, sub);
    const label = k === "history" ? t("Revision history") : k === "revision" ? nd?.version : k === "objects" ? t("Objects")
      : ["bus", "device", "frame", "signal"].includes(k) ? displayName(nd, lang.value) : nd?.name;
    out.push({ label, path: sub });
  }
  return out;
});

// ------------------------------------------------------------------ frame

const rframe = computed(() => selectedResolvedFrame.value);
const framePath = computed(() => selectedFramePath.value);
const frameData = computed(() => (framePath.value ? getAt(data.value, framePath.value) : null));
const isSdoFrame = computed(() => canopen.value && ["sdo_rx", "sdo_tx"].includes(frameData.value?.canopen));

// A signal of an SDO frame that mapcan lays out itself, selected in the layout or the list: shown, not edited. The
// values of the object (bytes 1..3) are the objects of the device's dictionary, each a link to its object.
const synthName = ref<string | null>(null);

// The bit map is a grid (edited by dragging) or a ribbon (how signals cross bytes); the choice is remembered
const LAYOUT_VIEW_KEY = "mapcan-layout-view";
const layoutView = ref<"grid" | "ribbon">((() => {
  try { return localStorage.getItem(LAYOUT_VIEW_KEY) === "ribbon" ? "ribbon" : "grid"; } catch { return "grid"; }
})());
function setLayoutView(v: "grid" | "ribbon") {
  layoutView.value = v;
  try { localStorage.setItem(LAYOUT_VIEW_KEY, v); } catch { /* storage may be blocked: the choice just is not kept */ }
}
const freeBits = computed(() => {
  const f = rframe.value;
  return f ? f.length * 8 - new Set(f.signals.flatMap((s) => s.occupied)).size : 0;
});
watch(() => pathKey(path.value), () => { synthName.value = null; });
const synthSignal = computed(() =>
  (kind.value === "frame" && synthName.value ? rframe.value?.signals.find((s) => s.synthetic && s.name === synthName.value) ?? null : null));
const synthDict = computed(() => {
  const fp = framePath.value;
  if (!fp) return [];
  return dictionary(data.value, fp.slice(0, 2), fp[2] === "devices" ? fp.slice(0, 4) : null);
});
const synthValues = computed(() => {
  const s = synthSignal.value;
  if (!s) return [];
  return s.values.map((v) => {
    if (s.name !== "sdo_object") return { ...v, raw: hex(v.value, 2), od: "", target: null as Path | null };
    const index = v.value & 0xffff;
    const sub = v.value >> 16;
    const row = synthDict.value.find((r) => r.index === index);
    const ei = row && Array.isArray(row.obj?.entries) ? row.obj.entries.findIndex((e: any) => e?.subindex === sub) : -1;
    return { ...v, raw: hex(v.value, 6), od: `${hex(index, 4)}:${hex(sub, 2).slice(2)}`,
      target: row ? (ei >= 0 ? [...row.path, "entries", ei] : row.path) : null };
  });
});

const muxValue = computed({
  get: () => (framePath.value ? store.muxView[pathKey(framePath.value)] ?? null : null),
  set: (v: number | null) => {
    if (framePath.value) store.muxView[pathKey(framePath.value)] = v;
  },
});

// Transmission mode: with a cycle_ms period cyclic (with trigger: event also on event), otherwise trigger
const txMode = computed(() => (node.value?.cycle_ms != null
  ? (node.value?.trigger === "event" ? "cyclic_event" : "cyclic") : node.value?.trigger ?? ""));
const txCyclic = computed(() => txMode.value === "cyclic" || txMode.value === "cyclic_event");
const txCycle = computed(() => node.value?.cycle_ms ?? null);

function setMode(e: Event) {
  const m = (e.target as HTMLSelectElement).value;
  const p = path.value;
  const ops = [];
  const cyclic = m === "cyclic" || m === "cyclic_event";
  const trigger = m === "cyclic_event" ? "event" : cyclic ? "" : m;
  if (!cyclic && node.value?.cycle_ms != null) ops.push({ op: "remove" as const, path: [...p, "cycle_ms"] });
  if (!trigger && node.value?.trigger != null) ops.push({ op: "remove" as const, path: [...p, "trigger"] });
  if (cyclic) ops.push({ op: "set" as const, path: [...p, "cycle_ms"], value: txCycle.value ?? 100 });
  if (trigger) ops.push({ op: "set" as const, path: [...p, "trigger"], value: trigger });
  void queueEditorOps(ops);
}

// Errors of number input in the position and period fields; reset when going to another node
const MAX_FRAME_BITS = 64 * 8;
const inputErrors = ref<Record<string, string>>({});
watch(() => pathKey(path.value), () => { inputErrors.value = {}; });

/** An integer from an input in the range [min, max]; on error shows a message, puts the previous value back and gives null. */
function readInt(e: Event, key: string, min: number, max: number, old: number | null | undefined): number | null {
  const el = e.target as HTMLInputElement;
  let msg = "";
  let n: number | null = null;
  try {
    n = parseInteger(el.value);
    if (n < min || n > max) msg = t("“{raw}” must be between {min} and {max}", { raw: el.value.trim(), min, max });
  } catch (err) {
    msg = err instanceof ParseError ? err.message : String(err);
  }
  inputErrors.value = { ...inputErrors.value, [key]: msg };
  if (!msg) return n;
  el.value = old == null ? "" : String(old);
  return null;
}

// Messages about the transmission mode: on the period field if it is visible, otherwise on the mode select
const txDiags = computed(() =>
  kind.value === "frame"
    ? diags.value.filter((d) => startsWith(d.node, [...path.value, "trigger"]) || startsWith(d.node, [...path.value, "cycle_ms"]))
    : [],
);

function setCycle(e: Event) {
  const n = readInt(e, "cycle_ms", 1, 2 ** 31 - 1, txCycle.value);
  if (n === null) return;
  void queueEditorOps([{ op: "set", path: [...path.value, "cycle_ms"], value: n }]);
}

// An RX frame of a device may be a frame that is already described at its sender: it can be picked instead of the own copy
const rxSources = computed(() => {
  const f = rframe.value;
  if (kind.value !== "frame" || !f?.device || f.direction !== "rx") return [];
  return (store.state?.resolved?.frames ?? [])
    .filter((o) => o.path[1] === path.value[1] && o.sender && o.sender !== f.device && o.device !== f.device)
    // Frames with the same CAN ID first: most likely that is the frame described twice
    .sort((a, b) => Number(b.can_id === f.can_id) - Number(a.can_id === f.can_id)
      || a.sender!.localeCompare(b.sender!) || a.name.localeCompare(b.name))
    .map((o) => ({
      key: pathKey(o.path), path: o.path,
      label: `${o.sender} · ${o.name}` + (o.can_id != null ? ` (${hex(o.can_id, o.extended ? 8 : 3)})` : ""),
    }));
});

/** The original frame for an rx-duplicate message: the same CAN ID, described at the sender. */
const rxTwin = computed(() => {
  const f = rframe.value;
  if (!f || f.can_id == null) return null;
  return rxSources.value.find((o) => resolvedFrames.value.get(o.key)?.can_id === f.can_id) ?? null;
});

function setSource(e: Event) {
  const el = e.target as HTMLSelectElement;
  const src = rxSources.value.find((o) => o.key === el.value);
  el.value = "";
  if (src) void receiveFrame(path.value, src.path);
}

// ------------------------------------------------------------------ Esc: up to the node above

// Esc in a signal, a flag or an SDO exchange goes back to its frame (a flag to its signal), in a dictionary object to
// its dictionary (an entry to its object), as a breadcrumb does.
// A field being typed in is written first (it loses focus); Esc handled by a dialog, the help, a list of units or
// a drag of the bit layout does not leave the node.
const root = ref<HTMLElement | null>(null);
function onEscape(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented || !["signal", "flag", "sdo", "object", "od_entry"].includes(kind.value)) return;
  if (document.querySelector(".modal-backdrop") || !root.value?.offsetParent) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest(".yaml-editor")) return;
  if (target?.matches("input, textarea, select")) target.blur();
  // A dictionary object goes back to its dictionary
  void actions.select(path.value.slice(0, kind.value === "object" ? -1 : -2));
}
onMounted(() => window.addEventListener("keydown", onEscape));
onBeforeUnmount(() => window.removeEventListener("keydown", onEscape));

// ------------------------------------------------------------------ signal

const rsignal = computed(() => {
  if (kind.value !== "signal" && kind.value !== "flag") return null;
  const sp = kind.value === "flag" ? path.value.slice(0, -2) : path.value;
  return rframe.value?.signals.find((s) => samePath(s.path, sp)) ?? null;
});

const signalPath = computed(() => (kind.value === "flag" ? path.value.slice(0, -2) : path.value));

function setLayout(field: "start_bit" | "bit_length", e: Event) {
  const s = rsignal.value;
  if (!s) return;
  const n = field === "start_bit"
    ? readInt(e, field, 0, MAX_FRAME_BITS - 1, s.start_bit)
    : readInt(e, field, 1, 64, s.bit_length);
  if (n === null) return;
  const start = field === "start_bit" ? n : s.start_bit;
  const length = field === "bit_length" ? n : s.bit_length;
  void actions.apply([{ op: "set_layout", path: s.path, start_bit: start, bit_length: length }]);
}

// Messages about the signal's position: overlaps and exceeding the DLC (on the whole signal) and messages of the start/length fields
const LAYOUT_CODES = ["bit-overlap", "signal-out-of-frame"];
const layoutDiags = computed(() => {
  if (kind.value !== "signal") return [];
  const sp = signalPath.value;
  return diags.value.filter((d) => (samePath(d.node, sp) && LAYOUT_CODES.includes(d.code))
    || ["start_bit", "bit_length", "byte", "byte_length", "bit"].some((k) => startsWith(d.node, [...sp, k])));
});
const wholeDiags = computed(() => layoutDiags.value.filter((d) => samePath(d.node, signalPath.value)));
const lengthDiags = computed(() => layoutDiags.value.filter((d) =>
  ["bit_length", "byte_length"].includes(String(d.node[signalPath.value.length]))));
const startDiags = computed(() => layoutDiags.value.filter((d) => !wholeDiags.value.includes(d) && !lengthDiags.value.includes(d)));

function worstLevel(ds: Diagnostic[]): string {
  return ds.some((d) => d.level === "error") ? "error" : ds.some((d) => d.level === "warning") ? "warning" : "";
}

const showValues = computed(() => {
  const n = node.value;
  if (!n) return false;
  if (kind.value === "flag") return true;
  if (kind.value !== "signal") return false;
  return n.values != null || (rsignal.value?.encoding ?? n.encoding) === "enum";
});
// Values from a named table of value_tables (#143): shown read-only, the table is edited in the YAML tab. A table
// of an included file is not in the map's data: its values come from the resolved signal then (without descriptions).
const namedValues = computed(() => (typeof node.value?.values === "string" && !boundStructure.value && store.state
  ? namedTable(store.state, data.value, node.value.values) : null));
const namedRows = computed(() => namedValues.value?.values
  ?? (kind.value === "signal" && rsignal.value
    ? Object.fromEntries(rsignal.value.values.map((v) => [String(v.value), v.name])) : undefined));

function openNamedTable() {
  const r = namedValues.value;
  if (r) void actions.openYaml(r.file, r.line);
}

// The encoding as written counts too: a bit field without flags may not parse yet
const showFlags = computed(() => kind.value === "signal"
  && (node.value?.flags != null || (rsignal.value?.encoding ?? node.value?.encoding) === "bitfield"));

// ------------------------------------------------------------------ lists of child nodes

async function confirmDetach(fp:Path, mode:DetachMode, device?:string) {
  const version=store.state?.version, session=store.state?.session_id;
  const answer=await askUser(t("Detach frame associations"),
    mode==="all" ? t("Detach all sending and receiving relationships? The frame and its signals are kept.") :
      t("Detach this node from the frame? The frame and its signals are kept."),
    [{label:t("Cancel"),value:"cancel"},{label:t("Detach frame associations"),value:"ok",kind:"primary"}]);
  if(answer==="ok" && version===store.state?.version && session===store.state?.session_id) await detachFrame(fp,mode,device);
}
async function confirmFrameDelete(fp:Path) {
  const version=store.state?.version, session=store.state?.session_id;
  if(frameAssociated(fp)) { toast(t("Detach all node associations before deleting this frame.")); return; }
  const answer=await askUser(t("Delete frame"),t("Delete {name}?",{name:getAt(data.value,fp)?.name ?? ""}),
    [{label:t("Cancel"),value:"cancel"},{label:t("Delete"),value:"ok",kind:"danger"}]);
  if(answer==="ok" && version===store.state?.version && session===store.state?.session_id && !store.state?.readonly && !store.busy) await removeNode(fp);
}
const childFrames = computed(() => {
  if (kind.value !== "device" && kind.value !== "bus") return [];
  const own = (node.value?.frames ?? []).map((f: any, i: number) => {
    const p = [...path.value, "frames", i];
    return { f, p, rf: resolvedFrames.value.get(pathKey(p)), foreign: false };
  });
  const sent = kind.value === "device" ? [...resolvedFrames.value.values()]
    .filter((f) => f.path[1] === path.value[1] && f.sender === node.value?.name && f.device !== node.value?.name)
    .map((rf) => ({ f: getAt(data.value, rf.path), p: rf.path, rf, foreign: true })) : [];
  return [...own, ...sent]
    .filter(({ rf }) => kind.value !== "device" || rf?.direction !== "rx" || rf?.sender === node.value?.name)
    .sort((a, b) => (a.rf?.can_id ?? Infinity) - (b.rf?.can_id ?? Infinity))
    .map(({ f, p, rf, foreign }) => ({ path: p, foreign, name: f?.name ?? "—", label: displayName(f, lang.value),
      id: rf ? hex(rf.can_id) : "—", type: f?.canopen ?? "raw", desc: txt(f?.description, lang.value), n: rf?.signals.length ?? 0 }));
});

// SDO frames of a device are added and removed with the objects of its dictionary; the device can turn SDO off
const sdoOn = computed(() => kind.value === "device" && sdoEnabled(node.value));
function toggleSdo() {
  void actions.apply(withSdo(data.value, path.value.slice(0, 2),
    [{ op: "set", path: [...path.value, "sdo_enabled"], value: sdoOn.value ? false : null }]));
}

/** Dictionary object of a signal as "0x2100:01" (index and subindex); "—" without an index. */
function odLabel(s: any): string {
  if (typeof s?.index !== "number") return "—";
  return `${hex(s.index, 4)}:${(s.subindex ?? 0).toString(16).toUpperCase().padStart(2, "0")}`;
}

const frameSignals = computed(() => {
  if (!["frame", "signal", "flag"].includes(kind.value) || !rframe.value) return [];
  return rframe.value.signals.map((s) => ({
    s, label: s.synthetic ? s.name : displayName(getAt(data.value, s.path), lang.value),
    desc: txt(getAt(data.value, s.path)?.description, lang.value),
    bits: rangeLabel(Math.min(...s.occupied), Math.max(...s.occupied)),
    od: odLabel(s.synthetic ? null : getAt(data.value, s.path)),
  }));
});

// An empty item "- " in the YAML draft is null: show a row without fields
const devices = computed(() => (kind.value === "bus" && Array.isArray(node.value?.devices)
  ? node.value.devices.map((d: any) => (d && typeof d === "object" ? d : {})) : []));

/** Who sends the frame and who receives it, as links to the devices (also when it is described at its receiver). */
const route = computed(() => {
  const f = rframe.value;
  if (!["frame", "signal", "flag"].includes(kind.value) || !f) return null;
  const devs: any[] = getAt(data.value, path.value.slice(0, 2))?.devices ?? [];
  const peer = (name: string) => {
    const i = devs.findIndex((d) => d?.name === name);
    return { name, label: i >= 0 ? deviceLabel(devs[i], lang.value) : name, path: i >= 0 ? [...path.value.slice(0, 2), "devices", i] : null };
  };
  const fp = framePath.value;
  const explicit = fp ? getAt(data.value, [...fp, "receivers"]) ?? [] : [];
  const confirmed = fp ? getAt(viewData.value, [...fp, "receivers"]) ?? [] : [];
  const implicit = implicitReceiverNames(f.receivers, confirmed,
    f.direction === "rx" && fp?.[2] === "devices" ? getAt(data.value, fp.slice(0, 4))?.name ?? null : null);
  return { sender: f.sender ? peer(f.sender) : null, receivers: visibleReceiverNames(explicit, implicit, f.sender ?? null).map(peer) };
});

// ------------------------------------------------------------------ the frame workspace

// A frame, a signal or a flag: the bit map and the signals stay on the left, the form of the selected node is an
// inspector on the right with a Frame / Signal switch on top, so selecting a signal does not move the page. An SDO frame
// has no form and keeps its own layout.
const workspace = computed(() => ["frame", "signal", "flag"].includes(kind.value) && !!rframe.value && rframe.value.length > 0
  && !!framePath.value && !isSdoFrame.value);
/** What the heading shows: in the workspace always the frame, also while one of its signals is selected. */
const head = computed(() => {
  const p = workspace.value && kind.value !== "frame" ? framePath.value! : path.value;
  return { path: p, kind: nodeKind(p), node: getAt(data.value, p) };
});
const headRef = computed(() => canonicalPath(data.value, head.value.path));
// A device or a bus has the same layout: the exchange or the devices on the left, the form as an inspector on the right
const hub = computed(() => kind.value === "device" || kind.value === "bus");
// The document: its overview (the buses, the history, the form as an inspector) and the PDF template on a tab of its own
const docTab = ref<"overview" | "pdf">("overview");
const docOverview = computed(() => kind.value === "document" && docTab.value === "overview");
const docPdf = computed(() => kind.value === "document" && docTab.value === "pdf");
const wide = computed(() => workspace.value || hub.value || docOverview.value);
// The sections of the inspector fold only when there are several; a lone section is just the form
const accordion = computed(() => wide.value && sections.value.length + (muxControl.value ? 1 : 0) > 1);
const history = computed<any[]>(() => data.value?.document?.history ?? []);
/** The capsule of the document and of its history: a few facts in one line. */
const infoCapsule = computed<Array<{ text: string; tone?: string }> | null>(() => {
  if (kind.value === "document") {
    const langDef = (FORMS.document ?? []).flatMap((sec) => sec.fields).find((f) => f.key === "language");
    const language = langDef ? optionsOf(langDef, formCtx.value).find(([v]) => v === node.value?.language)?.[1] : "";
    return [
      ...(node.value?.version ? [{ text: `${t("Version")} ${node.value.version}` }] : []),
      ...(language ? [{ text: String(language) }] : []),
      { text: `${t("Buses")} ${buses.value.length}` },
      { text: `${t("Frames")} ${buses.value.reduce((n: number, b: any) => n + b.frames, 0)}` },
      { text: `${t("Entries")} ${history.value.length}`, tone: history.value.length ? "ok" : undefined },
    ];
  }
  if (kind.value === "history") {
    return [
      { text: txt(data.value?.document?.title, lang.value) || t("Document") },
      ...(history.value.length ? [{ text: t("Latest {version}", { version: history.value[0]?.version }), tone: "ok" }] : []),
      { text: `${t("Entries")} ${history.value.length}` },
    ];
  }
  return null;
});

/** The capsule over the heading: the bus, the sender and the receivers of the frame. */
const capsule = computed(() => {
  if (!workspace.value) return null;
  const bp = path.value.slice(0, 2);
  const bus = getAt(data.value, bp);
  return { busPath: bp, bus: displayName(bus, lang.value),
    speed: typeof bus?.bitrate === "number" && bus.bitrate > 0 ? `${bus.bitrate / 1000} kbit/s` : "" };
});
const receiversMenu = ref(false);
watch(() => pathKey(head.value.path), () => { receiversMenu.value = false; });
function closeReceivers(e: Event) {
  if (!(e.target as HTMLElement | null)?.closest(".cap-wrap")) receiversMenu.value = false;
}
function onReceiversKey(e: KeyboardEvent) {
  if (e.key === "Escape" && receiversMenu.value) { receiversMenu.value = false; e.preventDefault(); }
}
onMounted(() => { document.addEventListener("click", closeReceivers); window.addEventListener("keydown", onReceiversKey, true); });
onBeforeUnmount(() => { document.removeEventListener("click", closeReceivers); window.removeEventListener("keydown", onReceiversKey, true); });
const receiversLabel = computed(() => {
  const r = route.value?.receivers ?? [];
  return !r.length ? t("no receivers") : r.length <= 3 ? r.map((x) => x.label).join(", ") : t("{n} receivers", { n: r.length });
});
/** Receivers written in the frame itself (the only ones that can be removed from here). */
const writtenReceivers = computed<string[]>(() => (framePath.value && getAt(data.value, [...framePath.value, "receivers"])) || []);
const implicitReceivers = computed(() => {
  const fp = framePath.value, rf = rframe.value;
  if (!fp || !rf) return [];
  return implicitReceiverNames(rf.receivers, getAt(viewData.value, [...fp, "receivers"]) ?? [],
    rf.direction === "rx" && fp[2] === "devices" ? getAt(data.value, fp.slice(0, 4))?.name ?? null : null);
});
const receiverChoices = computed(() => {
  const choices = [...formCtx.value.devices];
  for (const name of writtenReceivers.value)
    if (!choices.some(d => d.name === name)) choices.push({ name, label: name });
  const fp = framePath.value;
  const devices: any[] = fp ? getAt(data.value, [...fp.slice(0, 2), "devices"]) ?? [] : [];
  return choices.filter(d => d.name !== route.value?.sender?.name && !implicitReceivers.value.includes(d.name))
    .map(d => { const i = devices.findIndex(x => x.name === d.name); return { ...d, path: i >= 0 && fp ? [...fp.slice(0, 2), "devices", i] : null }; });
});
const allReceiversChecked = computed(() => receiverChoices.value.length > 0 &&
  receiverChoices.value.every(d => writtenReceivers.value.includes(d.name)));
const someReceiversChecked = computed(() => !allReceiversChecked.value &&
  receiverChoices.value.some(d => writtenReceivers.value.includes(d.name)));
function setReceiverSelection(chosen: string[]) {
  if (!framePath.value || structureEditBlocked.value) return;
  void queueEditorOps(receiverOps(framePath.value, writtenReceivers.value, chosen,
    implicitReceivers.value, route.value?.sender?.name ?? null));
}
function toggleReceiver(name: string, on: boolean) {
  const chosen = new Set(writtenReceivers.value);
  if (on) chosen.add(name); else chosen.delete(name);
  setReceiverSelection([...chosen]);
}
function toggleAllReceivers(on: boolean) {
  setReceiverSelection(on ? receiverChoices.value.map(d => d.name) : []);
}

// Existing-frame assignment dialog: one transaction for all selected frames.
const assignment = ref<{ bus: Path; target: string; single: boolean; selected: string[]; version: number; session: number } | null>(null);
const assignmentQuery = ref("");
const assignmentRewrite = ref(false);
const assignmentBusy = ref(false);
const assignmentSource = ref("");
const assignmentCross = ref(false);
const assignmentBuses = computed<{key:string;path:Path;label:string}[]>(()=> (data.value?.buses??[]).map((b:any,i:number)=>({key:String(i),path:["buses",i],label:displayName(b,lang.value)})));
const assignmentDevices = computed((): {key:string;path:Path;name:string;label:string;busKey:string}[] => {
  if (!assignment.value) return [];
  return assignmentBuses.value.flatMap(b=>{
    const bus=getAt(data.value,b.path);
    return (bus?.devices??[]).map((d:any,i:number)=>({
      key:pathKey([...b.path,"devices",i]),path:[...b.path,"devices",i],name:d.name,busKey:b.key,
      label:b.label+" / "+deviceLabel(d,lang.value)+(bus.protocol==="j1939"&&d.address!=null?" · SA "+hex(d.address,2):""),
    }));
  });
});
const assignmentTarget = computed<Path|null>(() => {
  const a=assignment.value;
  return !a?null:a.target===""?a.bus:assignmentDevices.value.find(d=>d.key===a.target)?.path??null;
});
const assignmentCandidates = computed(() => {
  const a=assignment.value, target=assignmentTarget.value;
  if(!a||!target) return [];
  const sender=assignmentDevices.value.find(d=>d.key===a.target)?.name;
  return [...resolvedFrames.value.values()].filter(r=>
    assignableFrame(getAt(data.value,r.path),r) &&
    (a.single?a.selected.includes(pathKey(r.path)):!(samePath(r.path.slice(0,2),target.slice(0,2))&&r.sender===sender)))
    .map(r=>({key:pathKey(r.path),path:r.path,name:r.name,label:displayName(getAt(data.value,r.path),lang.value),
      id:hex(r.can_id,r.extended?8:3),sender:r.sender??t("outside the map"),busKey:String(r.path[1]),
      bus:displayName(getAt(data.value,r.path.slice(0,2)),lang.value)}))
    .sort((a,b)=>a.bus.localeCompare(b.bus)||a.id.localeCompare(b.id)||a.name.localeCompare(b.name));
});
const assignmentVisible = computed(() => {
  const q = assignmentQuery.value.trim().toLowerCase();
  return assignmentCandidates.value.filter(r => (assignmentSource.value===""||r.busKey===assignmentSource.value||assignment.value?.single) && [r.name,r.label,r.id,r.sender,r.bus].join(" ").toLowerCase().includes(q));
});
const assignmentPreview = computed(() => {
  const a = assignment.value, target = assignmentTarget.value;
  if (!a || !target || !a.selected.length) return { plan: null, error: "" };
  const selected = a.selected.map(k => assignmentCandidates.value.find(r => r.key === k)?.path);
  if (selected.some(p => !p)) return { plan: null, error: t("The selected frame is unavailable.") };
  try {
    const affected=[target.slice(0,2),...(selected as Path[]).map(p=>p.slice(0,2))];
    if((store.state?.included??[]).some(part=>affected.some(bp=>startsWith(part.path,bp)||startsWith(bp,part.path))))
      return {plan:null,error:t("Frame reassignment on a bus with included files is not supported yet.")};
    const plan = planAssignment(data.value, a.bus, selected as Path[], target, resolvedFrames.value, assignmentRewrite.value);
    return plan.ops.length ? { plan, error: "" } : { plan: null, error: t("Choose a different sending node.") };
  } catch (e) { return { plan: null, error: e instanceof Error ? e.message : String(e) }; }
});
const assignmentIsJ1939 = computed(() => assignmentTarget.value && getAt(data.value, assignmentTarget.value.slice(0,2))?.protocol === "j1939");
const assignmentHasCross = computed(()=>!!assignmentTarget.value && assignmentCandidates.value.some(r=>assignment.value?.selected.includes(r.key)&&!samePath(r.path.slice(0,2),assignmentTarget.value!.slice(0,2))));
watch(()=>[assignment.value?.target,assignment.value?.selected.join("|")],()=>{assignmentCross.value=false;});
function openAssignment(single: boolean) {
  const state = store.state;
  const fp = single ? framePath.value : null;
  const bp = (fp ?? path.value).slice(0,2);
  if (!state || !state.resolved || readonly.value) return;
  if ((state.included??[]).some(part => startsWith(part.path,bp) || startsWith(bp,part.path))) {
    toast(t("Frame reassignment on a bus with included files is not supported yet.")); return;
  }
  const rf = fp ? resolvedFrames.value.get(pathKey(fp)) : undefined;
  if (single && (!fp || !rf || !assignableFrame(getAt(data.value,fp),rf))) {
    toast(t("The selected frame cannot be reassigned automatically.")); return;
  }
  const bus = getAt(data.value,bp);
  const index = single ? (bus.devices ?? []).findIndex((d: any) => d.name === rf?.sender) : Number(path.value[3]);
  assignmentQuery.value = ""; assignmentRewrite.value = false; assignmentCross.value=false; assignmentSource.value=String(bp[1]);
  assignment.value = { bus: bp, target: index < 0 ? "" : pathKey([...bp,"devices",index]), single,
    selected: fp ? [pathKey(fp)] : [], version: state.version, session: state.session_id };
}
function closeAssignment() { if (!assignmentBusy.value) assignment.value = null; }
function assignmentSelectVisible() {
  if (assignment.value) assignment.value.selected = [...new Set([...assignment.value.selected, ...assignmentVisible.value.map(r => r.key)])];
}
async function submitAssignment() {
  const a = assignment.value, target = assignmentTarget.value, plan = assignmentPreview.value.plan;
  if (!a || !target || !plan || assignmentBusy.value || store.busy || readonly.value || (assignmentHasCross.value&&!assignmentCross.value)) return;
  if (store.state?.version !== a.version || store.state?.session_id !== a.session) {
    toast(t("The map changed. Please reopen frame reassignment.")); closeAssignment(); return;
  }
  assignmentBusy.value = true;
  try {
    if (await actions.apply(plan.ops)) {
      assignment.value = null;
      await actions.select(target);
      toast(t("{n} frame(s) assigned.", { n: a.selected.length }), "info");
    }
  } finally { assignmentBusy.value = false; }
}

function copySelectedFrames(paths:Path[]){
  if(store.busy) return;
  try{
    store.frameClipboard=copyFrames(data.value,paths,resolvedFrames.value);
    toast(t("{n} frame(s) copied.",{n:store.frameClipboard.length}),"info");
  }catch(e){toast(e instanceof Error?e.message:String(e));}
}
async function pasteSelectedFrames(){
  if(readonly.value||store.busy||kind.value!=="bus"||!store.frameClipboard.length) return;
  const bp=[...path.value],version=store.state?.version,session=store.state?.session_id;
  const clipboard=store.frameClipboard;
  try{
    const ops=pasteFrames(data.value,bp,clipboard,resolvedFrames.value);
    const answer=await askUser(t("Paste frames"),t("Copy {n} frame(s) to this bus without node associations?",{n:ops.length}),
      [{label:t("Cancel"),value:"cancel"},{label:t("Paste frames"),value:"ok",kind:"primary"}]);
    if(answer!=="ok"||store.busy||readonly.value||store.state?.version!==version||store.state?.session_id!==session||!samePath(bp,path.value))return;
    if(await actions.apply(ops)) toast(t("{n} frame(s) pasted.",{n:ops.length}),"info");
  }catch(e){toast(e instanceof Error?e.message:String(e));}
}
const rxDialog=ref<{device:Path;version:number;session:number;selected:string[]}|null>(null);
const rxQuery=ref("");
const rxBusy=ref(false);
const rxChoices=computed(()=>{
  if(!rxDialog.value)return [];
  return rxCandidates(data.value,rxDialog.value.device,resolvedFrames.value).map(f=>({path:f.path,key:pathKey(f.path),
    name:f.name,label:displayName(getAt(data.value,f.path),lang.value),id:hex(f.can_id,f.extended?8:3),
    sender:f.sender??t("outside the map")})).sort((a,b)=>a.id.localeCompare(b.id)||a.name.localeCompare(b.name));
});
const rxVisible=computed(()=>{const q=rxQuery.value.trim().toLowerCase();return rxChoices.value.filter(f=>[f.name,f.label,f.id,f.sender].join(" ").toLowerCase().includes(q));});
function openRxDialog(){
  const s=store.state;
  if(!s||s.readonly||store.busy||kind.value!=="device")return;
  rxQuery.value="";rxDialog.value={device:[...path.value],version:s.version,session:s.session_id,selected:[]};
}
function closeRxDialog(){if(!rxBusy.value)rxDialog.value=null;}
function selectRxVisible(){if(rxDialog.value)rxDialog.value.selected=[...new Set([...rxDialog.value.selected,...rxVisible.value.map(f=>f.key)])];}
async function submitRx(){
  const d=rxDialog.value;
  if(!d||rxBusy.value||store.busy||readonly.value||!d.selected.length)return;
  if(d.version!==store.state?.version||d.session!==store.state?.session_id||!samePath(d.device,path.value)){
    closeRxDialog();toast(t("The map changed. Please reopen frame reassignment."));return;
  }
  try{
    const paths=d.selected.map(k=>rxChoices.value.find(f=>f.key===k)?.path);
    if(paths.some(p=>!p))throw new Error(t("The frame selection is no longer valid."));
    const ops=addRxOps(data.value,d.device,paths as Path[],resolvedFrames.value);
    rxBusy.value=true;
    if(await actions.apply(ops)){rxDialog.value=null;toast(t("{n} receive relationship(s) added.",{n:ops.length}),"info");}
  }catch(e){toast(e instanceof Error?e.message:String(e));}
  finally{rxBusy.value=false;}
}

function assignmentEscape(e: KeyboardEvent) {
  if(e.key==="Escape"&&rxDialog.value){e.preventDefault();e.stopImmediatePropagation();closeRxDialog();return;}
  if (e.key === "Escape" && assignment.value) { e.preventDefault(); e.stopImmediatePropagation(); closeAssignment(); }
}
onMounted(() => window.addEventListener("keydown", assignmentEscape, true));
onBeforeUnmount(() => window.removeEventListener("keydown", assignmentEscape, true));

// The inspector's sections fold like an accordion: one is open, the first by default; each kind remembers its own
const openSections = ref<Record<string, string>>({});
const sectionName = (title: string | undefined) => title ?? "General";
const isOpen = (title: string | undefined) =>
  (openSections.value[kind.value] ?? sectionName(sections.value[0]?.title)) === sectionName(title);
function toggleSection(title: string | undefined) {
  openSections.value = { ...openSections.value, [kind.value]: isOpen(title) ? "-" : sectionName(title) };
}
/** One line for a folded section: the values it holds. */
function sectionSummary(sec: { custom: string | null; fields: FieldDef[] }): string {
  if (sec.custom === "position" && rsignal.value) {
    return t("bits {range}", { range: rangeLabel(Math.min(...rsignal.value.occupied), Math.max(...rsignal.value.occupied)) });
  }
  const parts: string[] = [];
  if (sec.custom === "transmission" && txMode.value) {
    parts.push(txMode.value === "cyclic_event" ? t("cyclic and on event") : txMode.value === "cyclic" ? t("cyclic")
      : txMode.value === "event" ? t("on event") : t("on request"));
    if (txCyclic.value && txCycle.value != null) parts.push(`${txCycle.value} ms`);
    return parts.join(", ");
  }
  for (const f of sec.fields) {
    const v = shownValue(f);
    if (Array.isArray(v)) { if (v.length) parts.push(v.join(", ")); }
    else if (v != null && v !== "" && v !== false && typeof v !== "object") parts.push(String(v));
  }
  return parts.slice(0, 4).join(", ");
}
const muxSummary = computed(() => (muxControl.value?.selector
  ? t("sent at certain selector values: {n}", { n: muxControl.value.switched }) : t("off")));
function goFrame() { if (framePath.value) void actions.select(framePath.value); }
function goSignal() { if (kind.value === "flag") void actions.select(path.value.slice(0, -2)); }

/** Exchange of the device, computed from the senders and receivers of all frames of the bus. */
const exchange = computed(() => {
  if (kind.value !== "device") return null;
  const name = node.value?.name;
  const bus = getAt(data.value, path.value.slice(0, 2));
  const label = (n: string | null) => {
    const d = n ? (bus?.devices ?? []).find((x: any) => x?.name === n) : null;
    return !n ? "—" : d ? deviceLabel(d, lang.value) : n;
  };
  const onBus = (store.state?.resolved?.frames ?? []).filter((f) => f.path[1] === path.value[1])
    .sort((a, b) => (a.can_id ?? Infinity) - (b.can_id ?? Infinity));
  const row = (f: (typeof onBus)[number], peer: string) => ({
    path: f.path, name: f.name, label: displayName(getAt(data.value, f.path), lang.value), peer,
    id: hex(f.can_id, f.extended ? 8 : 3),
    desc: txt(getAt(data.value, f.path)?.description, lang.value), type: getAt(data.value, f.path)?.canopen,
  });
  return {
    // The own device can be removed from the receivers of another's frame; an own RX frame can only be deleted
    receives: onBus.filter((f) => f.receivers.includes(name))
      .map((f) => ({ ...row(f, label(f.sender)), foreign: f.device !== name })),
  };
});

/** Name of a device of the bus as it is written everywhere else (the abbreviation, else the title, else the name). */
function peerLabel(name: string): string {
  const d = (getAt(data.value, path.value.slice(0, 2))?.devices ?? []).find((x: any) => x?.name === name);
  return d ? deviceLabel(d, lang.value) : name;
}
/** Every actual frame definition on the bus, including duplicate-ID definitions that may need cleanup. */
const busFrames = computed(() => {
  if (kind.value !== "bus") return [];
  return [...resolvedFrames.value.values()].filter(f=>samePath(f.path.slice(0,2),path.value))
    .sort((a,b)=>(a.can_id??Infinity)-(b.can_id??Infinity) || a.name.localeCompare(b.name)).map((f) => {
    const nd = getAt(data.value, f.path);
    return { path: f.path, name: f.name, label: displayName(nd, lang.value), id: hex(f.can_id, f.extended ? 8 : 3),
      type: nd?.canopen ?? "raw", desc: txt(nd?.description, lang.value), n: f.signals.length,
      sender: f.sender ? peerLabel(f.sender) : "—", own: f.path[2] === "frames" };
  });
});

// Select by actual YAML path, not CAN ID (standard/extended IDs may be equal).
// A state/version change outside our own transaction invalidates all checkboxes.
const checkedFrameKeys=ref<string[]>([]);
const batchFrameBusy=ref(false);
const checkedBusFrames=computed(()=>busFrames.value.filter(f=>checkedFrameKeys.value.includes(pathKey(f.path))));
const allBusFramesChecked=computed(()=>busFrames.value.length>0 && checkedBusFrames.value.length===busFrames.value.length);
const someBusFramesChecked=computed(()=>checkedBusFrames.value.length>0 && !allBusFramesChecked.value);
function checkAllBusFrames(e:Event){
  checkedFrameKeys.value=(e.target as HTMLInputElement).checked?busFrames.value.map(f=>pathKey(f.path)):[];
}
watch(()=>[store.state?.session_id,store.state?.version,pathKey(path.value),readonly.value],()=>{
  if(!batchFrameBusy.value) checkedFrameKeys.value=[];
},{flush:"sync"});
const batchDetachPreview=computed(()=>{
  const frames=checkedBusFrames.value;
  const associated=frames.filter(f=>frameAssociated(f.path));
  if(!associated.length) return {plan:null,error:""};
  try{
    const plan=planBatchFrames(data.value,path.value,frames.map(f=>f.path),resolvedFrames.value,"detach",store.state?.included ?? []);
    return {plan,error:""};
  }catch(e){return {plan:null,error:e instanceof Error?e.message:String(e)};}
});
const batchDeleteAllowed=computed(()=>checkedBusFrames.value.length>0 && checkedBusFrames.value.every(f=>!frameAssociated(f.path)));
async function batchFrames(mode:BatchFrameMode){
  const state=store.state;
  if(!state || readonly.value || store.busy || batchFrameBusy.value || kind.value!=="bus") return;
  const bp=[...path.value], version=state.version, session=state.session_id;
  const selected=checkedBusFrames.value.map(f=>[...f.path]);
  const current=()=>store.state?.version===version && store.state?.session_id===session && samePath(path.value,bp) &&
    !readonly.value && !store.busy && !batchFrameBusy.value;
  try{
    const plan=planBatchFrames(data.value,bp,selected,resolvedFrames.value,mode,state.included ?? []);
    if(!plan.count) return;
    const answer=await askUser(mode==="detach"?t("Batch detach"):t("Batch delete"),
      mode==="detach"?t("Detach all node associations of {n} selected frame(s)? Frames and signals will be kept.",{n:plan.count}):
        t("Permanently delete {n} selected frame(s) and their signals? The operation can be undone in one step.",{n:plan.count}),
      [{label:t("Cancel"),value:"cancel"},{label:mode==="detach"?t("Batch detach"):t("Batch delete"),value:"ok",kind:mode==="detach"?"primary":"danger"}]);
    if(answer!=="ok" || !current()) return;
    // Recheck the selection after the confirmation and submit ONE atomic operation.
    const confirmed=planBatchFrames(data.value,bp,selected,resolvedFrames.value,mode,store.state?.included ?? []);
    batchFrameBusy.value=true;
    try{
      const ok=await actions.apply(confirmed.ops);
      if(ok && store.state?.session_id===session && samePath(path.value,bp)){
        const visibleKeys=new Set(busFrames.value.map(f=>pathKey(f.path)));
        checkedFrameKeys.value=confirmed.selection.map(pathKey).filter(k=>visibleKeys.has(k));
        toast(mode==="detach"?t("{n} frame(s) detached.",{n:confirmed.count}):t("{n} frame(s) deleted.",{n:confirmed.count}),"info");
      }else checkedFrameKeys.value=[];
    }finally{batchFrameBusy.value=false;}
  }catch(e){toast(e instanceof Error?e.message:String(e));}
}

/** The device page: what it transmits (with the receivers) and what it receives (with the senders), one list. */
const exchangeTx = computed(() => childFrames.value.filter(f=>resolvedFrames.value.get(pathKey(f.path))?.sender===node.value?.name).map((f) => ({ ...f, peers: (resolvedFrames.value.get(pathKey(f.path))?.receivers ?? []).map(peerLabel) })));
const exchangeRx = computed(() => exchange.value?.receives ?? []);
/** Frames a device of the bus sends and receives, for the bus page. */
const deviceStats = computed(() => {
  const frames = kind.value === "bus" ? [...(store.state?.resolved?.frames ?? [])].filter((f) => f.path[1] === path.value[1]) : [];
  return devices.value.map((d: any) => ({
    sends: frames.filter((f) => f.sender === d.name).length,
    receives: frames.filter((f) => f.receivers.includes(d.name)).length,
  }));
});
/** The capsule of a device or a bus: the bus, how many frames the device sends and receives; or the bus's own facts. */
const hubCapsule = computed(() => {
  if (!hub.value) return null;
  const bp = path.value.slice(0, 2);
  const bus = getAt(data.value, bp);
  const speed = typeof bus?.bitrate === "number" && bus.bitrate > 0 ? `${bus.bitrate / 1000} kbit/s` : "";
  if (kind.value === "device") {
    return { busPath: bp, bus: displayName(bus, lang.value), speed, tx: exchangeTx.value.length, rx: exchangeRx.value.length };
  }
  const protocolDef = (FORMS.bus ?? []).flatMap((sec) => sec.fields).find((f) => f.key === "protocol");
  const protocol = protocolDef ? optionsOf(protocolDef, formCtx.value).find(([v]) => v === (node.value?.protocol ?? "canopen"))?.[1] : "";
  return { busPath: bp, protocol: protocol ? String(protocol) : "", speed, devices: devices.value.length, frames: busFrames.value.length };
});

const buses = computed(() => {
  if (kind.value !== "document") return [];
  return (data.value?.buses ?? []).map((b: any, i: number) => ({
    path: ["buses", i], name: b?.name ?? "—", label: displayName(b, lang.value), protocol: b?.protocol ?? "can",
    devices: b?.devices?.length ?? 0,
    frames: (b?.frames?.length ?? 0) + (b?.devices ?? []).reduce((n: number, d: any) => n + (d?.frames?.length ?? 0), 0),
  }));
});
// SDO exchanges only for CANopen frames
const canAddSdo = computed(() => kind.value === "frame" && (data.value?.buses?.[Number(path.value[1])]?.protocol ?? "canopen") === "canopen"
  && (node.value?.sdo != null || ["sdo_tx", "sdo_rx"].includes(node.value?.canopen)));
const isListItem = computed(() => typeof path.value[path.value.length - 1] === "number" && path.value.length > 1);

function onCreate(start: number, length: number) {
  if (framePath.value) void addSignal(framePath.value, { start_bit: start, bit_length: length });
}
function onLayout(p: Path, start: number, length: number) {
  void actions.apply([{ op: "set_layout", path: p, start_bit: start, bit_length: length }]);
}
/** A flag moved or resized in the bit layout; a length of 1 is not written (#150). */
function onFlag(p: Path, bit: number, length: number) {
  if (String(getAt(data.value, [...p.slice(0, -2), "values"]) ?? "").startsWith("structure:")) return;
  const written = getAt(data.value, [...p, "bit_length"]) != null;
  void actions.apply([{ op: "set", path: [...p, "bit"], value: bit },
    ...(length > 1 ? [{ op: "set" as const, path: [...p, "bit_length"], value: length }]
      : written ? [{ op: "remove" as const, path: [...p, "bit_length"] }] : [])]);
}
function selectLayoutNode(p: Path) {
  const parent = p.slice(0, -2);
  if (p[p.length - 2] === "flags" && String(getAt(data.value, [...parent, "values"]) ?? "").startsWith("structure:")) {
    actions.select(parent);
  } else actions.select(p);
}

// ------------------------------------------------------------------ multiplexing of the frame (#149)

// The selector is a signal or a field of a bit field that has a value table, and is not switched by a selector
// itself; the selector written in the map is offered even if it is neither
const muxControl = computed(() => {
  if (kind.value !== "frame" || !rframe.value) return null;
  const signals: any[] = Array.isArray(node.value?.signals) ? node.value.signals : [];
  const options: { key: string; label: string; path: Path }[] = [];
  let selector = "";
  for (const s of rframe.value.signals) {
    if (s.synthetic) continue;
    const label = displayName(getAt(data.value, s.path), lang.value);
    if (s.multiplexer) selector = pathKey(s.path);
    if (s.multiplexer || (s.mux === null && s.values.length)) options.push({ key: pathKey(s.path), label, path: s.path });
    s.flags.forEach((f, i) => {
      const fp = [...s.path, "flags", i];
      if (f.multiplexer) selector = pathKey(fp);
      if (f.multiplexer || (s.mux === null && f.values.length)) options.push({ key: pathKey(fp), label: `${label} · ${f.name}`, path: fp });
    });
  }
  return { selector, options, switched: signals.filter((x) => x?.mux != null).length };
});

async function setSelector(e: Event) {
  const el = e.target as HTMLSelectElement;
  const key = el.value;
  const signals: any[] = Array.isArray(node.value?.signals) ? node.value.signals : [];
  const at = (i: number) => [...path.value, "signals", i];
  const ops: Op[] = [];
  // The former selector, a signal or a field, stops being one
  signals.forEach((x, i) => {
    if (x?.multiplexer && pathKey(at(i)) !== key) ops.push({ op: "remove", path: [...at(i), "multiplexer"] });
    (Array.isArray(x?.flags) ? x.flags : []).forEach((f: any, j: number) => {
      const fp = [...at(i), "flags", j];
      if (f?.multiplexer && pathKey(fp) !== key) ops.push({ op: "remove", path: [...fp, "multiplexer"] });
    });
  });
  if (key) {
    const chosen = muxControl.value?.options.find((o) => o.key === key);
    if (chosen) ops.push({ op: "set", path: [...chosen.path, "multiplexer"], value: true });
  } else {
    // Without a selector the selector values of the signals mean nothing: they go too, after a question
    const switched = signals.map((x, i) => (x?.mux != null ? i : -1)).filter((i) => i >= 0);
    if (switched.length) {
      const names = switched.map((i) => signals[i].name).join(", ");
      const answer = await askUser(t("Turn multiplexing off"),
        t("{names}: sent at certain selector values (mux). Turning multiplexing off removes these selector values.", { names }),
        [{ label: t("Cancel"), value: "cancel" }, { label: t("Turn off"), value: "off", kind: "danger" }]);
      if (answer !== "off") {
        el.value = muxControl.value?.selector ?? "";
        return;
      }
      for (const i of switched) ops.push({ op: "remove", path: [...at(i), "mux"] });
    }
  }
  if (framePath.value) store.muxView[pathKey(framePath.value)] = null;
  if (ops.length) void actions.apply(ops);
}
</script>

<template>
  <div v-if="store.state?.data" ref="root" class="node-editor" :class="{ workspace: workspace, stack: hub || docOverview }">
    <div class="ne-top" :class="{ tabbed: !!structureOwner || kind === 'document' }">
    <header class="ne-head">
      <div class="ne-id">
        <div v-if="kind !== 'document'" class="crumbs">
          <a @click="actions.select(['document'])">{{ txt(data?.document?.title, lang) || t("Document") }}</a>
          <template v-for="c in crumbs" :key="c.path.join('/')">
            <Icon name="chevr" class="sep" /><a @click="actions.select(c.path)"><SepText :text="c.label" /></a>
          </template>
        </div>
        <div class="ne-titlerow">
        <h2>
          <InlineRename v-if="renaming" :path="head.path" :field="renaming"
                        :value="renaming === 'title' ? nodeTitle : head.node?.[renaming] ?? ''" @done="renaming = null" />
          <template v-else-if="canRename(head.path)">
            <template v-if="head.kind === 'device' && head.node?.short">
              <span class="renamable" :title="t('Double-click to edit the abbreviation')"
                    @dblclick="renaming = 'short'">{{ head.node.short }}</span><span class="vsep" aria-hidden="true" />
            </template>
            <span v-if="nodeTitle" class="renamable" :title="t('Double-click to edit the title')"
                  @dblclick="renaming = 'title'">{{ nodeTitle }}</span>
            <span class="renamable mono" :class="{ secondary: !!nodeTitle }" :title="t('Double-click to edit the identifier')"
                  @dblclick="renaming = 'name'">{{ head.node?.name }}</span>
          </template>
          <template v-else>
            <SepText :text="head.kind === 'document' ? txt(head.node?.title, lang) : head.kind === 'history' ? t('Revision history')
              : head.kind === 'revision' ? head.node?.version : head.kind === 'objects' ? displayName(getAt(data, head.path.slice(0, -1)), lang)
                : head.node?.name" />
          </template>
          <span v-if="head.kind === 'frame' && rframe" class="mono id-badge">{{ hex(rframe.can_id, rframe.extended ? 8 : 3) }}</span>
        </h2>
        <!-- A frame, a signal, a flag: the bus, the sender and the receivers in one capsule -->
        <div v-if="capsule" class="cap-wrap">
          <div class="cap">
            <a class="cap-seg" :title="t('Bus')" @click="actions.select(capsule.busPath)">
              <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8h13M4 8V5.5M8 8V5.5M12 8V5.5M4 8v2.5M8 8v2.5M12 8v2.5" /></svg>
              <SepText :text="capsule.bus" /><span v-if="capsule.speed" class="u">{{ capsule.speed }}</span>
            </a>
            <a v-if="route?.sender" class="cap-seg tx" :class="{ plain: !route.sender.path }" :title="t('Sender')"
               @click="route.sender.path && actions.select(route.sender.path)">
              <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h9M8 4.5 11.5 8 8 11.5M13.5 3v10" /></svg>
              <SepText :text="route.sender.label" />
            </a>
            <span v-else class="cap-seg plain muted">{{ t("Sender") }}: {{ t("outside the map") }}</span>
            <button type="button" class="cap-seg rx" :title="t('Receivers')" :aria-expanded="receiversMenu"
                    @click.stop="receiversMenu = !receiversMenu">
              <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3v10M5 8h8.5M10 4.5 13.5 8 10 11.5" /></svg>
              {{ receiversLabel }}
              <svg class="i chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
            </button>
          </div>
          <div v-if="receiversMenu" class="cap-menu" role="group" :aria-label="t('Receivers')">
            <h6>{{ t("Receives this frame") }}</h6>
            <div v-for="r in (route?.receivers ?? []).filter(x => implicitReceivers.includes(x.name))" :key="r.name" class="cap-item">
              <a @click="r.path && actions.select(r.path); receiversMenu = false">{{ r.label }}</a>
              <span class="muted">{{ t("Implicit receiver") }}</span>
              <button v-if="!readonly && framePath && canDetachFrame(framePath,'rx',r.name)" type="button" class="icon danger"
                      :disabled="atomicBlocked" :title="t('Stop receiving (remove from receivers)')"
                      :aria-label="t('Stop receiving (remove from receivers)')" @click.stop="confirmDetach(framePath!,'rx',r.name)">
                <Icon name="close" />
              </button>
            </div>
            <template v-if="!readonly && receiverChoices.length">
              <h6 class="cap-add">{{ t("Add receiver") }}</h6>
              <label class="cap-item">
                <input type="checkbox" :checked="allReceiversChecked" :indeterminate.prop="someReceiversChecked"
                       :disabled="structureEditBlocked" @change="toggleAllReceivers(($event.target as HTMLInputElement).checked)" />
                {{ t("Select all receivers") }}
              </label>
              <div v-for="d in receiverChoices" :key="d.name" class="cap-item">
                <label>
                  <input type="checkbox" :checked="writtenReceivers.includes(d.name)" :disabled="structureEditBlocked"
                         @change="toggleReceiver(d.name, ($event.target as HTMLInputElement).checked)" />
                  {{ d.label }}
                </label>
                <button v-if="d.path && writtenReceivers.includes(d.name)" type="button" class="icon"
                        :title="t('Open')" :aria-label="t('Open')" @click.stop="d.path && actions.select(d.path); receiversMenu = false">
                  <Icon name="chevr" />
                </button>
              </div>
            </template>
            <template v-else-if="readonly">
              <div v-for="r in (route?.receivers ?? []).filter(x => !implicitReceivers.includes(x.name))" :key="r.name" class="cap-item">
                <a @click="r.path && actions.select(r.path); receiversMenu = false">{{ r.label }}</a>
              </div>
            </template>
            <p v-if="!route?.receivers.length && (readonly || !receiverChoices.length)" class="muted cap-empty">{{ t("no receivers") }}</p>
          </div>
        </div>
        <div v-else-if="hubCapsule" class="cap-wrap">
          <div class="cap">
            <a v-if="kind === 'device'" class="cap-seg" :title="t('Bus')" @click="actions.select(hubCapsule.busPath)">
              <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8h13M4 8V5.5M8 8V5.5M12 8V5.5M4 8v2.5M8 8v2.5M12 8v2.5" /></svg>
              <SepText :text="hubCapsule.bus" /><span v-if="hubCapsule.speed" class="u">{{ hubCapsule.speed }}</span>
            </a>
            <template v-if="kind === 'device'">
              <span class="cap-seg tx plain">
                <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h9M8 4.5 11.5 8 8 11.5M13.5 3v10" /></svg>{{ t("Transmits") }} {{ hubCapsule.tx }}</span>
              <span class="cap-seg rx plain">
                <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3v10M5 8h8.5M10 4.5 13.5 8 10 11.5" /></svg>{{ t("Receives") }} {{ hubCapsule.rx }}</span>
            </template>
            <template v-else>
              <span v-if="hubCapsule.protocol" class="cap-seg plain">{{ hubCapsule.protocol }}</span>
              <span v-if="hubCapsule.speed" class="cap-seg plain">{{ hubCapsule.speed }}</span>
              <span class="cap-seg plain">{{ t("Devices") }} {{ hubCapsule.devices }}</span>
              <span class="cap-seg plain">{{ t("Frames") }} {{ hubCapsule.frames }}</span>
            </template>
          </div>
        </div>
        <div v-else-if="infoCapsule" class="cap-wrap">
          <div class="cap">
            <span v-for="(seg, i) in infoCapsule" :key="i" class="cap-seg plain" :class="seg.tone">{{ seg.text }}</span>
          </div>
        </div>
        </div>
      </div>
      <div class="ne-actions">
        <button v-if="head.kind === 'frame' && rframe && assignableFrame(head.node,rframe)" class="small" :disabled="store.busy" @click="copySelectedFrames([head.path])">{{ t("Copy frame") }}</button>
        <button v-if="head.kind === 'frame' && !readonly && rframe && assignableFrame(head.node, rframe)" class="small" @click="openAssignment(true)">{{ t("Assign sending node") }}</button>
        <button v-if="headRef" class="icon" :title="t('Copy path {path}', { path: headRef })"
                :aria-label="t('Copy path {path}', { path: headRef })" @click="copyRefPath(headRef)">
          <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1" /></svg>
        </button>
        <!-- The node comes from an included file: the file and "Open the YAML" live here, not in a banner -->
        <div v-if="includedFile" class="menu">
          <button class="icon" :title="t('From the included file {file}', { file: includedFile })" :aria-label="t('More')"
                  aria-haspopup="menu" :aria-expanded="fileMenu" @click.stop="fileMenu = !fileMenu">
            <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h.01M8 8h.01M12.5 8h.01" /></svg>
          </button>
          <div v-if="fileMenu" class="dropdown" role="menu" @click="fileMenu = false">
            <div class="dd-title">{{ t("From the included file {file}", { file: includedFile }) }}</div>
            <button role="menuitem" class="dd-icon" @click="actions.openYaml(includedFile)"><Icon name="file" />{{ t("Open the YAML of {file}", { file: includedFile }) }}</button>
          </div>
        </div>
        <button v-if="kind === 'history' && !readonly && history.length" class="primary" @click="addRevision">+ {{ t("Entry") }}</button>
        <template v-if="head.path === path && isListItem && !readonly">
          <button v-if="!store.selectedVia && !store.selectedSender" class="icon" :title="t('Duplicate')" :aria-label="t('Duplicate')" @click="duplicateNode(path)">
            <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" /></svg>
          </button>
          <button v-if="kind==='frame' && (store.selectedVia || store.selectedSender)" class="small"
                  :disabled="!canDetachFrame(path,store.selectedVia?'rx':'tx',store.selectedVia || store.selectedSender || undefined)"
                  @click="confirmDetach(path,store.selectedVia?'rx':'tx',store.selectedVia || store.selectedSender || undefined)">{{ t(store.selectedVia?'Detach receiving relationship':'Detach sending relationship') }}</button>
          <button v-else-if="kind==='frame' && frameAssociated(path)" class="small" :disabled="!canDetachFrame(path,'all')" @click="confirmDetach(path,'all')">{{ t("Detach frame associations") }}</button>
          <button v-else class="icon danger" :title="t('Delete (Del)')"
                  :aria-label="t('Delete')" @click="kind==='frame'?confirmFrameDelete(path):removeSelected()">
            <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8" /></svg>
          </button>
        </template>
      </div>
    </header>

    <nav v-if="kind === 'document'" class="structure-tabs doc-tabs" role="tablist">
      <button class="tab" :data-l="t('Overview')" :class="{ active: docTab === 'overview' }" role="tab" :aria-selected="docTab === 'overview'" @click="docTab = 'overview'">{{ t("Overview") }}</button>
      <button class="tab" :data-l="t('PDF template')" :class="{ active: docTab === 'pdf' }" role="tab" :aria-selected="docTab === 'pdf'" @click="docTab = 'pdf'">{{ t("PDF template") }}</button>
    </nav>
    <StructureNavigation v-if="structureOwner" :owner="structureOwner"
                         :active="activeStructure || (['objects', 'object', 'od_entry'].includes(kind) ? 'objects' : '')"
                         @select="selectStructure" />
    </div>
    <StructuresPanel v-if="activeStructure && structureOwner" :key="pathKey(structureOwner) + activeStructure"
                     :owner="structureOwner" :name="activeStructure" />
    <template v-if="!activeStructure">

    <div v-for="d in ownDiags" :key="d.code + d.message" class="banner" :class="d.level">
      <b>{{ d.code }}</b>: {{ d.message }}
      <button v-if="d.code === 'rx-duplicate' && rxTwin && !readonly" class="small fix"
              @click="receiveFrame(path, rxTwin.path)">{{ t("Receive frame {frame}", { frame: rxTwin.label }) }}</button>
    </div>
    <p v-if="route && !workspace && kind === 'frame'" class="frame-route">
      <span class="muted">{{ t("Sender") }}:</span>
      <a v-if="route.sender?.path" @click="actions.select(route.sender.path)"><SepText :text="route.sender.label" /></a>
      <span v-else-if="route.sender"><SepText :text="route.sender.label" /></span>
      <span v-else class="muted">{{ t("outside the map") }}</span>
      <span class="muted"><Icon name="arrow" class="inl" /> {{ t("Receivers") }}:</span>
      <template v-for="(r, i) in route.receivers" :key="r.name">
        <span v-if="i" class="muted">, </span>
        <a v-if="r.path" @click="actions.select(r.path)">{{ r.label }}</a><span v-else>{{ r.label }}</span>
      </template>
      <span v-if="!route.receivers.length" class="muted">—</span>
    </p>
    <div v-if="kind === 'frame' && store.selectedVia" class="banner info">
      {{ t("The frame is described at its sender; {device} receives it. Delete or ✕ stops receiving it and keeps the frame.", { device: viaLabel }) }}
    </div>

    <div :class="wide ? 'ne-split' : 'ne-plain'">
    <div :class="wide ? 'ne-main' : 'ne-plain'">
    <!-- Bit map for a frame, a signal, a flag -->
    <section v-if="rframe && rframe.length > 0 && ['frame', 'signal', 'flag', 'sdo'].includes(kind)" class="card">
      <h3 class="layout-head">{{ t("Frame layout") }} <span class="chip">{{ frameData?.name }}</span>
        <span class="muted">{{ t("{n} bytes", { n: rframe.length }) }}</span>
        <span v-if="!isSdoFrame" class="layout-meta">
          <span class="free">
            <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" /><path d="M8 7.2V11M8 5v.01" /></svg>
            {{ t("{n} bits free", { n: freeBits }) }}
          </span>
          <span class="view-switch" role="group" :aria-label="t('View')">
            <button type="button" :class="{ on: layoutView === 'grid' }" :aria-pressed="layoutView === 'grid'"
                    @click="setLayoutView('grid')">{{ t("Grid") }}</button>
            <button type="button" :class="{ on: layoutView === 'ribbon' }" :aria-pressed="layoutView === 'ribbon'"
                    @click="setLayoutView('ribbon')">{{ t("Ribbon") }}</button>
          </span>
        </span>
      </h3>
      <SdoFrame v-if="isSdoFrame" :direction="frameData.canopen" :frame="rframe" :palette="store.state.palette" />
      <BitGrid v-else :frame="rframe" :view="layoutView" :selected="path" :palette="store.state.palette" :readonly="atomicBlocked" :objects="canopen"
               v-model:mux-value="muxValue" :synthetic="synthName" @synthetic="synthName = $event"
               @select="selectLayoutNode" @create="onCreate" @layout="onLayout" @flag="onFlag" />
    </section>

    <!-- A signal of an SDO frame laid out by mapcan: its place and its values, which come from the dictionary -->
    <section v-if="synthSignal && !isSdoFrame" class="card">
      <h3>{{ synthSignal.name }} <span class="muted">{{ t("bits {range}", { range: rangeLabel(Math.min(...synthSignal.occupied), Math.max(...synthSignal.occupied)) }) }}
        · {{ synthSignal.encoding }}</span></h3>
      <p class="muted">
        {{ synthSignal.name === "sdo_object"
          ? t("The index (bytes 1–2) and the subindex (byte 3) of the object. Its values are the objects of the dictionary and those the SDO exchanges address: they are written in the map as the objects of the bus and of the device, not here.")
          : t("mapcan lays this out from the SDO exchanges of the frame.") }}
      </p>
      <table v-if="synthValues.length" class="list">
        <thead><tr><th>{{ t("Value") }}</th><th v-if="synthSignal.name === 'sdo_object'">{{ t("Object") }}</th><th>{{ t("Name") }}</th></tr></thead>
        <tbody>
          <tr v-for="v in synthValues" :key="v.value" :class="{ clickable: !!v.target }" @click="v.target && actions.select(v.target)">
            <td class="mono">{{ v.raw }}</td>
            <td v-if="synthSignal.name === 'sdo_object'" class="mono">{{ v.od }}</td>
            <td class="mono">{{ v.name }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <ObjectsTable v-if="kind === 'objects'" :key="pathKey(path)" :owner="path.slice(0, -1)" />

    <!-- Signals of the frame -->
    <section v-if="(workspace || kind === 'frame') && !isSdoFrame" class="card">
      <h3>
        {{ canopen ? t("Objects") : t("Signals") }} <span class="muted">{{ frameSignals.length }}</span>
        <span v-if="!readonly" class="card-actions">
          <button v-if="canAddSdo" class="small" @click="addSdo(path)">+ {{ t("SDO exchange") }}</button>
          <button class="small" @click="addSignal(path)">+ {{ canopen ? t("Object") : t("Signal") }}</button>
        </span>
      </h3>
      <table v-if="frameSignals.length" class="list">
        <thead><tr><th><span class="sr-only">{{ t("Color") }}</span></th><th>{{ canopen ? t("Object") : t("Signal") }}</th><th v-if="canopen">{{ t("Index") }}</th>
          <th>{{ t("Bits") }}</th><th>{{ t("Type") }}</th><th>{{ t("Description") }}</th></tr></thead>
        <tbody>
          <tr v-for="(r, i) in frameSignals" :key="r.s.name" class="clickable" :class="{ sel: !r.s.synthetic && startsWith(path, r.s.path) }"
              @click="r.s.synthetic ? (synthName = r.s.name) : actions.select(r.s.path)">
            <td><span class="swatch" :style="{ background: store.state.palette[i % store.state.palette.length] }" /></td>
            <td><SepText :text="r.label" /><span v-if="r.label !== r.s.name" class="ident">{{ r.s.name }}</span><span
              v-if="r.s.synthetic" class="muted"> (SDO)</span></td>
            <td v-if="canopen" class="mono">{{ r.od }}</td>
            <td class="mono">{{ r.bits }}</td>
            <td>{{ r.s.encoding }}<span v-if="r.s.mux" class="muted"> · mux {{ r.s.mux.join(", ") }}</span></td>
            <td>{{ r.desc }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">{{ canopen ? t("No objects yet. Drag across the bits in the layout above or click “+ Object”.")
        : t("No signals yet. Drag across the bits in the layout above or click “+ Signal”.") }}</p>
    </section>

    <!-- Values taken from a structure: shown, edited in the structure; "Detach" gives the node its own values -->
    <ValueTable v-if="boundStructure" class="card" :path="path" :values="structureValues" readonly :diags="[]"
                :title="t('Values from structure “{name}”', { name: effectiveStructure(data, valueOwner(path), boundStructure)?.title || boundStructure })">
      <template #actions>
        <button v-if="!readonly" class="small" :title="t('Give the node its own values instead of the structure')"
                @click="bindStructure('')">{{ t("Detach") }}</button>
      </template>
    </ValueTable>
    <section v-if="namedValues" class="card">
      <ValueTable :path="path" :values="namedRows" :hex="node?.value_format === 'hex'" readonly :diags="[]"
                  :title="t('Values from table “{name}”', { name: node.values })" />
      <p class="muted">
        {{ t("A table of value_tables, used by signals and flags: {n}. It is edited in the YAML tab.",
             { n: namedValues.users }) }}
        <button v-if="namedValues.line !== null" class="small" @click="openNamedTable">{{ t("Open in YAML") }}</button>
      </p>
    </section>
    <ValueTable v-else-if="showValues && !boundStructure" class="card" :path="path" :values="node?.values" :hex="node?.value_format === 'hex'"
                :readonly="readonly" :diags="diags">
      <template #actions>
        <StructureImport v-if="!atomicBlocked" :options="structureOptions" @pick="bindStructure" />
      </template>
    </ValueTable>
    <FlagsTable v-if="showFlags && !boundStructure" class="card" :path="path" :flags="node?.flags" :readonly="readonly" :diags="diags"
                :field-length="rsignal?.bit_length ?? null">
      <template #actions>
        <StructureImport v-if="!atomicBlocked" :options="structureOptions" @pick="bindStructure" />
      </template>
    </FlagsTable>

    <!-- A device: what it transmits (to whom) and what it receives (from whom), in one list -->
    <section v-if="kind === 'device'" class="card">
      <h3>
        {{ t("Exchange") }} <span class="muted">{{ exchangeTx.length + exchangeRx.length }}</span>
        <span class="card-actions">
          <button v-if="!readonly && canopen" class="small"
                  :title="sdoOn ? t('SDO frames of the device are added automatically while its dictionary has objects') : ''"
                  @click="toggleSdo">{{ sdoOn ? t("Disable SDO") : t("Enable SDO") }}</button>
          <button v-if="!readonly" class="small" @click="openAssignment(false)">+ {{ t("Add existing transmit frames") }}</button>
          <button v-if="!readonly" class="small" @click="openRxDialog">+ {{ t("Add receive frames") }}</button>
          <button v-if="!readonly" class="small" @click="addFrame(path)">+ {{ t("Frame") }}</button>
        </span>
      </h3>
      <table class="list exchange">
        <thead><tr><th>ID</th><th>{{ t("Frame") }}</th><th v-if="canopen">{{ t("Type") }}</th><th>{{ t("Peer") }}</th>
          <th>{{ canopen ? t("Objects") : t("Signals") }}</th><th>{{ t("Description") }}</th><th v-if="!readonly"></th></tr></thead>
        <tbody>
          <tr class="grp tx"><td :colspan="canopen ? 7 : 6">
            <span class="gi"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h9M8 4.5 11.5 8 8 11.5M13.5 3v10" /></svg>
              {{ t("Transmits") }} <span class="muted">{{ exchangeTx.length }}</span></span></td></tr>
          <tr v-if="!exchangeTx.length" class="none"><td :colspan="canopen ? 7 : 6" class="muted">{{ t("No frames.") }}</td></tr>
          <tr v-for="f in exchangeTx" :key="'t' + f.name" class="clickable" @click="actions.select(f.path,null,node.name)">
            <td class="mono">{{ f.id }}</td><td><SepText :text="f.label" /><span v-if="f.label !== f.name" class="ident">{{ f.name }}</span></td>
            <td v-if="canopen">{{ f.type }}</td>
            <td><template v-if="f.peers.length"><span class="muted">{{ t("to") }}</span> {{ f.peers.join(", ") }}</template><span v-else class="muted">—</span></td>
            <td>{{ f.n }}</td><td>{{ f.desc }}</td>
            <td v-if="!readonly" class="act"><button class="small" :disabled="!canDetachFrame(f.path,'tx',node.name)" @click.stop="confirmDetach(f.path,'tx',node.name)">{{ t("Detach sending relationship") }}</button></td>
          </tr>
          <tr class="grp rx"><td :colspan="canopen ? 7 : 6">
            <span class="gi"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3v10M5 8h8.5M10 4.5 13.5 8 10 11.5" /></svg>
              {{ t("Receives") }} <span class="muted">{{ exchangeRx.length }}</span></span></td></tr>
          <tr v-if="!exchangeRx.length" class="none"><td :colspan="canopen ? 7 : 6" class="muted">{{ t("The device is not a receiver of any frame.") }}</td></tr>
          <tr v-for="f in exchangeRx" :key="'r' + f.name" class="clickable" @click="actions.select(f.path,node.name)">
            <td class="mono">{{ f.id }}</td><td><SepText :text="f.label" /><span v-if="f.label !== f.name" class="ident">{{ f.name }}</span></td>
            <td v-if="canopen">{{ f.type }}</td>
            <td><span class="muted">{{ t("from") }}</span> {{ f.peer }}</td>
            <td>{{ resolvedFrames.get(pathKey(f.path))?.signals.length ?? 0 }}</td><td>{{ f.desc }}</td>
            <td v-if="!readonly" class="act"><button class="small" :disabled="!canDetachFrame(f.path,'rx',node.name)" @click.stop="confirmDetach(f.path,'rx',node.name)">{{ t("Detach receiving relationship") }}</button></td>
          </tr>
        </tbody>
      </table>
    </section>

    <!-- A bus: its devices and all frame definitions -->
    <section v-if="kind === 'bus'" class="card">
      <h3>
        {{ t("Devices") }} <span class="muted">{{ devices.length }}</span>
        <span v-if="!readonly" class="card-actions">
          <button class="small" @click="addDevice(path)">+ {{ t("Device") }}</button>
          <button class="small" :title="t('A device in a file of its own, which the map includes')"
                  @click="addDeviceInFile(path)">+ {{ t("Device in a new file") }}</button>
        </span>
      </h3>
      <table v-if="devices.length" class="list">
        <thead><tr><th>{{ t("Device") }}</th><th>{{ t("Address") }}</th><th>{{ t("Transmits") }}</th><th>{{ t("Receives") }}</th></tr></thead>
        <tbody>
          <tr v-for="(d, i) in devices" :key="i" class="clickable" @click="actions.select([...path, 'devices', i])">
            <td><SepText :text="displayName(d, lang)" /><span v-if="d.name" class="ident">{{ d.name }}</span></td>
            <td class="mono">{{ d.node_id != null ? hex(d.node_id, 2) : d.address != null ? hex(d.address, 2) : "—" }}</td>
            <td><span class="dir tx"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 8h9M8 4.5 11.5 8 8 11.5M13.5 3v10" /></svg></span> {{ deviceStats[i]?.sends ?? 0 }}</td>
            <td><span class="dir rx"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3v10M5 8h8.5M10 4.5 13.5 8 10 11.5" /></svg></span> {{ deviceStats[i]?.receives ?? 0 }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">{{ t("No devices.") }}</p>
    </section>
    <section v-if="kind === 'bus'" class="card">
      <h3>
        {{ t("Frames") }} <span class="muted">{{ busFrames.length }}</span>
        <span class="card-actions">
          <button v-if="!readonly" class="small" :disabled="!store.frameClipboard.length || store.busy" @click="pasteSelectedFrames">{{ t("Paste frames") }} ({{ store.frameClipboard.length }})</button>
          <button v-if="!readonly" class="small" @click="addFrame(path)">+ {{ t("Frame") }}</button>
        </span>
      </h3>
      <div v-if="!readonly && busFrames.length" class="batch-frame-toolbar">
        <span class="muted">{{ t("{n} frame(s) selected", {n:checkedBusFrames.length}) }}</span>
        <button class="small" :disabled="!checkedBusFrames.length || store.busy" @click="copySelectedFrames(checkedBusFrames.map(f=>f.path))">{{ t("Copy frames") }}</button>
        <button class="small" :disabled="!batchDetachPreview.plan || store.busy || batchFrameBusy" @click="batchFrames('detach')">{{ t("Batch detach") }}</button>
        <button class="small danger" :disabled="!batchDeleteAllowed || store.busy || batchFrameBusy" @click="batchFrames('delete')">{{ t("Batch delete") }}</button>
        <button class="small" :disabled="!checkedBusFrames.length || store.busy || batchFrameBusy" @click="checkedFrameKeys=[]">{{ t("Clear selection") }}</button>
      </div>
      <p v-if="!readonly && batchDetachPreview.error" class="banner warning">{{ batchDetachPreview.error }}</p>
      <p v-else-if="!readonly && checkedBusFrames.length && !batchDeleteAllowed" class="muted">{{ t("Detach all selected frames before batch deletion.") }}</p>
      <table v-if="busFrames.length" class="list">
        <thead><tr><th v-if="!readonly" class="frame-check"><input type="checkbox" :checked="allBusFramesChecked" :indeterminate.prop="someBusFramesChecked" :disabled="store.busy || batchFrameBusy" :title="t('Select all frames')" :aria-label="t('Select all frames')" @change="checkAllBusFrames" /></th><th>ID</th><th>{{ t("Frame") }}</th><th v-if="canopen">{{ t("Type") }}</th><th>{{ t("Sender") }}</th>
          <th>{{ canopen ? t("Objects") : t("Signals") }}</th><th>{{ t("Description") }}</th><th v-if="!readonly"></th></tr></thead>
        <tbody>
          <tr v-for="f in busFrames" :key="pathKey(f.path)" class="clickable" :class="{'frame-checked':checkedFrameKeys.includes(pathKey(f.path))}" @click="actions.select(f.path)">
            <td v-if="!readonly" class="frame-check" @click.stop><input type="checkbox" v-model="checkedFrameKeys" :value="pathKey(f.path)" :disabled="store.busy || batchFrameBusy" :aria-label="f.name" /></td>
            <td class="mono">{{ f.id }}</td><td><SepText :text="f.label" /><span v-if="f.label !== f.name" class="ident">{{ f.name }}</span></td>
            <td v-if="canopen">{{ f.type }}</td><td>{{ f.sender }}</td>
            <td>{{ f.n }}</td><td>{{ f.desc }}</td>
            <td v-if="!readonly" class="act frame-row-actions">
              <button class="small" :disabled="!canDetachFrame(f.path,'all')" @click.stop="confirmDetach(f.path,'all')">{{ t("Detach frame associations") }}</button>
              <button class="small danger" :disabled="frameAssociated(f.path)" @click.stop="confirmFrameDelete(f.path)">{{ t("Delete frame") }}</button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">{{ t("No frames.") }}</p>
    </section>
    <section v-if="docOverview" class="card">
      <h3>
        {{ t("Buses") }} <span class="muted">{{ buses.length }}</span>
        <span v-if="!readonly" class="card-actions">
          <button class="small" @click="addBus()">+ {{ t("Bus") }}</button>
        </span>
      </h3>
      <table v-if="buses.length" class="list">
        <thead><tr><th>{{ t("Bus") }}</th><th>{{ t("Protocol") }}</th><th>{{ t("Devices") }}</th><th>{{ t("Frames") }}</th></tr></thead>
        <tbody>
          <tr v-for="b in buses" :key="b.name" class="clickable" @click="actions.select(b.path)">
            <td><SepText :text="b.label" /><span v-if="b.label !== b.name" class="ident">{{ b.name }}</span></td><td>{{ b.protocol }}</td>
            <td>{{ b.devices }}</td><td>{{ b.frames }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else class="muted">{{ t("No buses.") }}</p>
    </section>

    <!-- The revision history is a separate node of the tree: the latest entries here -->
    <section v-if="docOverview" class="card">
      <h3>
        {{ t("Revision history") }} <span class="muted">{{ history.length }}</span>
        <span class="card-actions"><button class="small" @click="actions.select(HISTORY_PATH)">{{ t("Open history") }}</button></span>
      </h3>
      <RevisionTimeline v-if="history.length" :entries="history" :limit="2" />
      <p v-else class="muted">{{ t("No entries yet.") }}</p>
    </section>
    </div>
    <div :class="wide ? 'ne-side' : 'ne-plain'">
    <!-- An SDO frame has no properties: anyone may send requests, its layout is the standard one -->
    <section v-if="kind !== 'history' && kind !== 'objects' && !isSdoFrame && !docPdf" class="card" :class="{ insp: wide }">
      <!-- The workspace: the form of the frame or of its selected signal, a tab for each -->
      <div v-if="workspace" class="insp-tabs" role="tablist">
        <button type="button" role="tab" :class="{ on: kind === 'frame' }" :aria-selected="kind === 'frame'" @click="goFrame">
          {{ t("Frame") }} <span class="muted mono">{{ frameData?.name }}</span></button>
        <button type="button" role="tab" :disabled="kind === 'frame'" :class="{ on: kind === 'signal' }" :aria-selected="kind === 'signal'"
                @click="goSignal">
          <span v-if="rsignal" class="swatch" :style="{ background: store.state.palette[(rframe?.signals.indexOf(rsignal) ?? 0) % store.state.palette.length] }" />
          {{ canopen ? t("Object") : t("Signal") }} <span v-if="rsignal" class="muted mono">{{ rsignal.name }}</span></button>
        <button v-if="kind === 'flag'" type="button" role="tab" class="on" aria-selected="true">
          {{ t("Flag") }} <span class="muted mono">{{ node?.name }}</span></button>
      </div>
      <div v-else-if="hub || docOverview" class="insp-title">{{ t("Properties") }}</div>
      <h3 v-else>{{ t("Properties") }} <span v-if="hasRequired" class="muted req-note"><span class="req">*</span> {{ t("— required field") }}</span></h3>
      <!-- One row per section: its name on the left, its fields in a grid on the right (short fields take one
           column, the others two, texts the whole row) -->
      <div class="form-rows">
        <div v-for="(sec, i) in sections" :key="sec.title ?? ''" class="form-row" :class="{ acc: accordion, open: accordion && isOpen(sec.title) }">
          <h4 v-if="!wide || accordion" class="form-section">
            <button v-if="accordion" type="button" class="sec-toggle" :aria-expanded="isOpen(sec.title)" @click="toggleSection(sec.title)">
              <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
              <span class="nm">{{ t(sec.title ?? "General") }}</span>
              <span v-if="!isOpen(sec.title)" class="sum">{{ sectionSummary(sec) }}</span>
            </button>
            <template v-else>{{ t(sec.title ?? "General") }}</template>
          </h4>
          <div v-show="!accordion || isOpen(sec.title)" class="form-grid" :class="{ pair: sec.fields.length === 2 && sec.fields.every((f) => f.wide) }">
            <!-- RX frame: pick a frame of another device instead of it -->
            <label v-if="i === 0 && rxSources.length && !readonly" class="field">
              <span class="field-label"><HelpTip :text="UI_HELP.source" />{{ t("Frame of another device") }}</span>
              <select value="" @change="setSource">
                <option value="">{{ t("none — the frame is described here") }}</option>
                <option v-for="o in rxSources" :key="o.key" :value="o.key">{{ o.label }}</option>
              </select>
              <span class="field-hint">{{ t("the device receives a frame described at its sender") }}</span>
            </label>

            <!-- position of the signal -->
            <template v-if="sec.custom === 'position' && rsignal">
              <label class="field half" :class="worstLevel([...wholeDiags, ...startDiags])">
                <span class="field-label"><HelpTip :text="describe('signal', 'start_bit') ?? ''" />{{ t("Start bit (LSB)") }}</span>
                <input class="mono" :value="rsignal.start_bit" :readonly="atomicBlocked || rsignal.synthetic" @change="setLayout('start_bit', $event)" />
                <span v-if="inputErrors.start_bit" class="field-msg error">{{ inputErrors.start_bit }}</span>
                <span v-for="d in startDiags" :key="d.code + d.message" class="field-msg" :class="d.level">{{ d.message }}</span>
              </label>
              <label class="field half" :class="worstLevel([...wholeDiags, ...lengthDiags])">
                <span class="field-label"><HelpTip :text="describe('signal', 'bit_length') ?? ''" />{{ t("Length, bits") }}</span>
                <input class="mono" :value="rsignal.bit_length" :readonly="atomicBlocked || rsignal.synthetic" @change="setLayout('bit_length', $event)" />
                <span v-if="inputErrors.bit_length" class="field-msg error">{{ inputErrors.bit_length }}</span>
                <span v-for="d in [...wholeDiags, ...lengthDiags]" :key="d.code + d.message" class="field-msg" :class="d.level">{{ d.message }}</span>
              </label>
              <div class="field position-hint">
                <span class="field-hint">
                  {{ t("bytes {bytes}, bits {bits}", {
                    bytes: rangeLabel(Math.floor(Math.min(...rsignal.occupied) / 8), Math.floor(Math.max(...rsignal.occupied) / 8)),
                    bits: rangeLabel(Math.min(...rsignal.occupied), Math.max(...rsignal.occupied)) }) }}
                </span>
              </div>
            </template>

            <!-- transmission mode of the frame -->
            <template v-if="sec.custom === 'transmission'">
              <label class="field" :class="txCyclic ? '' : worstLevel(txDiags)">
                <span class="field-label"><HelpTip :text="UI_HELP.mode" />{{ t("Transmission") }}</span>
                <select :value="txMode" :disabled="structureEditBlocked" @change="setMode">
                  <option value="">{{ t("not set") }}</option>
                  <option value="cyclic">{{ t("cyclic") }}</option>
                  <option value="cyclic_event">{{ t("cyclic and on event") }}</option>
                  <option value="event">{{ t("on event") }}</option>
                  <option value="on_request">{{ t("on request") }}</option>
                </select>
                <template v-if="!txCyclic">
                  <span v-for="d in txDiags" :key="d.code + d.message" class="field-msg" :class="d.level">{{ d.message }}</span>
                </template>
              </label>
              <label v-if="txCyclic" class="field half" :class="worstLevel(txDiags)">
                <span class="field-label"><HelpTip :text="describe('frame', 'cycle_ms') ?? ''" />{{ t("Period, ms") }}</span>
                <input class="mono" :value="txCycle ?? ''" :readonly="structureEditBlocked" @change="setCycle" />
                <span v-if="inputErrors.cycle_ms" class="field-msg error">{{ inputErrors.cycle_ms }}</span>
                <span v-for="d in txDiags" :key="d.code + d.message" class="field-msg" :class="d.level">{{ d.message }}</span>
              </label>
            </template>

            <FieldInput v-for="def in sec.fields" :key="path.join('/') + def.key" :def="def" :value="shownValue(def)"
                        :options="def.shownOptions" :path="fieldPath(def)" :required="def.isRequired"
                        :diags="fieldDiags(def)" :readonly="isQueuedProperty(kind, def.key) ? structureEditBlocked : atomicBlocked"
                        :placeholder="placeholderFor(def)"
                        @commit="(v, at) => commit(def, v, at)" />
            <label v-if="standaloneSA && sec.fields.some(f => f.key === 'pgn')" class="field half">
              <span class="field-label">{{ t("Source address (SA)") }}</span>
              <input class="mono" :value="hex((rframe?.can_id ?? 0) & 255, 2)" :readonly="atomicBlocked" @change="setStandaloneSA" />
            </label>
            <div v-if="kind === 'signal' && sec.fields.some(f => f.key === 'min')" class="field wide">
              <button type="button" :disabled="structureEditBlocked || !calculatedRange" @click="applyCalculatedRange">{{ t("Calculate minimum and maximum") }}</button>
              <span class="field-hint">{{ t("Full representable physical range; reserved and invalid codes are not excluded.") }}</span>
            </div>
          </div>
        </div>
        <!-- Multiplexing of the frame: the selector among its signals (#149); each switched signal names its
             selector values in its own form -->
        <div v-if="muxControl" class="form-row" :class="{ acc: accordion, open: accordion && isOpen('Multiplexing') }">
          <h4 class="form-section">
            <button v-if="accordion" type="button" class="sec-toggle" :aria-expanded="isOpen('Multiplexing')" @click="toggleSection('Multiplexing')">
              <svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
              <span class="nm">{{ t("Multiplexing") }}</span>
              <span v-if="!isOpen('Multiplexing')" class="sum">{{ muxSummary }}</span>
            </button>
            <template v-else>{{ t("Multiplexing") }}</template>
          </h4>
          <div v-show="!accordion || isOpen('Multiplexing')" class="form-grid">
            <label class="field">
              <span class="field-label"><HelpTip :text="UI_HELP.mux" />{{ t("Selector (mux)") }}</span>
              <select :value="muxControl.selector" :disabled="atomicBlocked" @change="setSelector">
                <option value="">{{ t("off — no multiplexing") }}</option>
                <option v-for="o in muxControl.options" :key="o.key" :value="o.key">{{ o.label }}</option>
              </select>
              <span v-if="muxControl.selector" class="field-hint">
                {{ t("sent at certain selector values: {n}", { n: muxControl.switched }) }}</span>
              <span v-else-if="!muxControl.options.length" class="field-hint">
                {{ t("the selector is a signal or a bit field's field with a value table") }}</span>
            </label>
          </div>
        </div>
      </div>
      <p v-if="wide && hasRequired" class="muted req-note"><span class="req">*</span> {{ t("— required field") }}</p>
      <!-- The signal's own actions; the frame's are in the heading -->
      <div v-if="workspace && kind !== 'frame'" class="insp-foot">
        <button v-if="refPath" type="button" @click="copyRefPath()">{{ t("Copy path") }}</button>
        <template v-if="!readonly && isListItem && !store.selectedSender">
          <button type="button" @click="duplicateNode(path)">{{ t("Duplicate") }}</button>
          <button type="button" class="danger" @click="removeSelected()">{{ t("Delete") }}</button>
        </template>
      </div>
    </section>

    <DocumentRequisites v-if="docPdf" />
    <HistoryEditor v-if="kind === 'history' || kind === 'revision'" :path="path" />

    </div>
    </div>

    </template>
    <Teleport to="body">
      <div v-if="rxDialog" class="modal-backdrop" @click.self="closeRxDialog">
        <section class="modal" role="dialog" aria-modal="true" :aria-label="t('Add receive frames')">
          <header><h3>{{ t("Add receive frames") }}</h3><button class="icon" @click="closeRxDialog" :aria-label="t('Cancel')">×</button></header>
          <div class="modal-body">
            <p class="muted">{{ t("Select frames on this bus. Existing senders and receivers are kept.") }}</p>
            <input v-model="rxQuery" type="search" :placeholder="t('Search frame, CAN ID or sender…')" />
            <div class="assignment-tools">
              <button @click="selectRxVisible" :disabled="rxBusy">{{ t("Select visible frames") }}</button>
              <button @click="rxDialog.selected=[]" :disabled="rxBusy">{{ t("Clear selection") }}</button>
            </div>
            <div class="assignment-list">
              <label v-for="f in rxVisible" :key="f.key" class="assignment-row">
                <input v-model="rxDialog.selected" type="checkbox" :value="f.key" :disabled="rxBusy" />
                <span><b>{{ f.label }}</b><small>{{ f.name }} · {{ f.sender }}</small></span><code>{{ f.id }}</code>
              </label>
              <p v-if="!rxVisible.length" class="muted">{{ t("No eligible frames.") }}</p>
            </div>
          </div>
          <footer class="modal-foot"><span class="note">{{ t("{n} frame(s) selected",{n:rxDialog.selected.length}) }}</span>
            <button @click="closeRxDialog" :disabled="rxBusy">{{ t("Cancel") }}</button>
            <button class="primary" :disabled="!rxDialog.selected.length || rxBusy" @click="submitRx">{{ t("Add receive frames") }}</button>
          </footer>
        </section>
      </div>
      <div v-if="assignment" class="modal-backdrop" @click.self="closeAssignment">
        <section class="modal" role="dialog" aria-modal="true" :aria-label="t('Assign sending node')">
          <header><h3>{{ assignment.single ? t("Assign sending node") : t("Add existing transmit frames") }}</h3>
            <button class="icon" :aria-label="t('Cancel')" @click="closeAssignment">×</button></header>
          <div class="modal-body">
            <label class="field"><span class="field-label">{{ t("Sending node") }}</span>
              <select v-model="assignment.target" :disabled="!assignment.single || assignmentBusy">
                <option v-if="assignment.single" value="">{{ t("Unassigned (bus frame)") }}</option>
                <option v-for="d in assignmentDevices" :key="d.key" :value="d.key">{{ d.label }}</option>
              </select>
            </label>
            <template v-if="!assignment.single">
              <label class="field"><span class="field-label">{{ t("Source bus") }}</span>
                <select v-model="assignmentSource" :disabled="assignmentBusy">
                  <option value="">{{ t("All buses") }}</option>
                  <option v-for="b in assignmentBuses" :key="b.key" :value="b.key">{{ b.label }}</option>
                </select>
              </label>
              <input v-model="assignmentQuery" type="search" :placeholder="t('Search frame, CAN ID or sender…')" />
              <div class="assignment-tools">
                <button type="button" @click="assignmentSelectVisible">{{ t("Select visible frames") }}</button>
                <button type="button" @click="assignment.selected = []">{{ t("Clear selection") }}</button>
              </div>
            </template>
            <div class="assignment-list">
              <label v-for="f in assignmentVisible" :key="f.key" class="assignment-row">
                <input v-if="!assignment.single" v-model="assignment.selected" type="checkbox" :value="f.key" :disabled="assignmentBusy" />
                <span><b>{{ f.label }}</b><small>{{ f.bus }} · {{ f.name }} · {{ f.sender }}</small></span>
                <code>{{ f.id }}</code>
              </label>
              <p v-if="!assignmentVisible.length" class="muted">{{ t("No eligible frames.") }}</p>
            </div>
            <label v-if="assignmentIsJ1939 && assignment.target !== ''" class="assignment-option">
              <input v-model="assignmentRewrite" type="checkbox" :disabled="assignmentBusy" />
              <span>{{ t("Allow CAN ID changes to match the target source address") }}</span>
            </label>
            <label v-if="assignmentHasCross" class="assignment-option">
              <input v-model="assignmentCross" type="checkbox" :disabled="assignmentBusy" />
              <span>{{ t("Allow moving frames to another bus and clearing their old receiver relationships") }}</span>
            </label>
            <p v-if="assignmentPreview.error" class="banner error">{{ assignmentPreview.error }}</p>
            <template v-if="assignmentPreview.plan">
              <div v-if="assignmentPreview.plan.transfers.length" class="banner warning">
                <p>{{ t("Frames will move between buses; their old receive relationships will be removed.") }}</p>
                <div v-for="(c,i) in assignmentPreview.plan.transfers" :key="i">{{ c.name }}: {{ c.from }} → {{ c.to }}
                  <span v-if="c.receivers.length"> · {{ t("Receivers to detach") }}: {{ c.receivers.join(", ") }}</span>
                  <span v-if="c.protocolChanged"> · {{ t("Protocol interpretation changes") }}</span>
                </div>
              </div>
              <p v-if="assignmentPreview.plan.inferredAddress != null" class="banner warning">{{ t("Set the target node source address to {sa}.", { sa: hex(assignmentPreview.plan.inferredAddress, 2) }) }}</p>
              <div v-if="assignmentPreview.plan.changes.length" class="banner warning">
                <p>{{ t("The following CAN IDs will change:") }}</p>
                <div v-for="c in assignmentPreview.plan.changes" :key="c.name">{{ c.name }}: <code>{{ hex(c.from,8) }} → {{ hex(c.to,8) }}</code></div>
              </div>
            </template>
            <p class="muted">{{ t("Move existing frames without duplicating them. Keep receivers on the same bus only. One undo step.") }}</p>
          </div>
          <footer class="modal-foot"><span class="note">{{ t("{n} frame(s) selected", { n: assignment.selected.length }) }}</span>
            <button @click="closeAssignment" :disabled="assignmentBusy">{{ t("Cancel") }}</button>
            <button class="primary" :disabled="!assignmentPreview.plan || assignmentBusy || (assignmentHasCross && !assignmentCross)" @click="submitAssignment">{{ t("Assign frames") }}</button>
          </footer>
        </section>
      </div>
    </Teleport>
  </div>
</template>
