<script setup lang="ts">
// Open / create / save as: browsing folders, recent files, typing a path by hand.
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { api } from "../api";
import { actions, store, toast } from "../store";
import type { FsEntry, FsList } from "../types";
import Icon from "./Icon.vue";
import Modal from "./Modal.vue";
import { DOC_LANGUAGES, N_, t, uiLanguage } from "../i18n";
import { hasNativeDialog, nativePick } from "../native";
import { shortDir } from "../paths";

const props = defineProps<{ mode: "open" | "new" | "saveas" | "example" | "import" | "import-matrix" }>();
const emit = defineEmits<{ close: [] }>();

const TITLES = { open: N_("Open map"), new: N_("New map"), saveas: N_("Save as"),
                 example: N_("Save a copy of the example"), import: N_("Import DBC"), "import-matrix": N_("Import Excel Matrix…") };
const ACTION = { open: N_("Open"), new: N_("Create"), saveas: N_("Save"), example: N_("Create"), import: N_("Import"), "import-matrix": N_("Import") };
// The import lists DBC files; the map is written next to the chosen one
const matrix = props.mode === "import-matrix";
const importing = props.mode === "import" || matrix;
const kind = matrix ? "xlsx" : props.mode === "import" ? "dbc" : "yaml";

const listing = ref<FsList | null>(null);
const dirInput = ref("");
const name = ref("");
const title = ref("");
const template = ref("can");
const docLang = ref(uiLanguage);
const matrixLanguages = [["zh", "简体中文"], ...DOC_LANGUAGES.filter(([code]) => code !== "zh")];
const error = ref("");
const matrixSheets = ref<{ name: string; compatible: boolean }[]>([]);
const selectedSheets = ref<string[]>([]);
const autoCreateNodes = ref(false);
const useEnum = ref(false);
const inspectedPath = ref("");
const inspecting = ref(false);
const loading = ref(false);
const nameEl = ref<HTMLInputElement | null>(null);

const sep = computed(() => listing.value?.sep ?? "/");

function dirOf(p: string | null | undefined): string {
  if (!p) return "";
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
}

async function go(dir: string) {
  loading.value = true;
  try {
    listing.value = await api.list(dir, kind);
    dirInput.value = listing.value.dir;
    error.value = "";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  const start = store.meta?.file ? dirOf(store.meta.file) : store.meta?.cwd ?? "";
  await go(start);
  if (props.mode === "saveas" && store.meta?.file) {
    const f = store.meta.file;
    name.value = f.slice(Math.max(f.lastIndexOf("/"), f.lastIndexOf("\\")) + 1).replace(/(\.ya?ml)$/i, "_copy$1");
  }
  if (props.mode === "new") name.value = "mapcan.yaml";
  if (props.mode === "example") name.value = `${store.example}.yaml`;
  await nextTick();
  nameEl.value?.focus();
  nameEl.value?.select();
});

const fullPath = computed(() => {
  const n = name.value.trim();
  if (!n) return "";
  if (/^([a-zA-Z]:[\\/]|[\\/]|~)/.test(n)) return n;   // a full path was typed
  const d = listing.value?.dir ?? "";
  return d.endsWith(sep.value) ? d + n : d + sep.value + n;
});

watch(fullPath, () => {
  inspectedPath.value = "";
  matrixSheets.value = [];
  selectedSheets.value = [];
});
async function prepareMatrix(path: string): Promise<boolean> {
  if (inspectedPath.value === path) {
    if (matrixSheets.value.length > 1 && !selectedSheets.value.length) {
      error.value = t("Select at least one worksheet.");
      return false;
    }
    return selectedSheets.value.length > 0;
  }
  if (inspecting.value) return false;
  inspecting.value = true;
  error.value = "";
  try {
    const result = await api.matrixSheets({ source: path });
    if (fullPath.value !== path) return false;
    matrixSheets.value = result.sheets;
    inspectedPath.value = path;
    if (!result.sheets.some(s => s.compatible)) {
      error.value = t("No worksheets match the communication matrix template.");
      return false;
    }
    if (result.sheets.length === 1) {
      selectedSheets.value = [result.sheets[0].name];
      return true;
    }
    // Multi-sheet workbook always needs an explicit choice.
    selectedSheets.value = [];
    return false;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    return false;
  } finally {
    inspecting.value = false;
  }
}
function selectAllSheets() {
  selectedSheets.value = matrixSheets.value.filter(s => s.compatible).map(s => s.name);
}

function pick(e: FsEntry) {
  if (e.is_dir) void go(e.path);
  else name.value = e.name;
}

async function activate(e: FsEntry) {
  if (e.is_dir) return go(e.path);
  name.value = e.name;
  await submit();
}

async function submit() {
  const p = fullPath.value;
  if (!p) {
    toast(t("Enter a file name"));
    return;
  }
  if (matrix && !await prepareMatrix(p)) return;
  let ok = false;
  if (props.mode === "open") ok = await actions.openFile(p);
  else if (props.mode === "new") ok = await actions.newFile(p, template.value, title.value.trim(), docLang.value);
  else if (props.mode === "example") ok = await actions.newFromExample(store.example ?? "", p);
  else if (matrix) ok = await actions.importMatrix(p, docLang.value, selectedSheets.value, autoCreateNodes.value, useEnum.value);
  else if (props.mode === "import") ok = await actions.importDbc(p, docLang.value);
  else ok = await actions.saveAs(p);
  if (ok) emit("close");
}

const canBrowse = !matrix && hasNativeDialog();

// The OS file dialog. A choice in it is already a confirmation (the dialog itself asks about overwriting),
// except for a new map: it also needs a template and a title.
async function browse() {
  const base = name.value.trim().split(/[\\/]/).pop() ?? "";
  const open = props.mode === "open" || props.mode === "import";
  if (kind === "xlsx") return;
  const p = await nativePick(open ? "open" : "save", listing.value?.dir ?? "", base, kind);
  if (!p) return;
  let ok = false;
  if (props.mode === "open") ok = await actions.openFile(p);
  else if (props.mode === "import") ok = await actions.importDbc(p, docLang.value);
  else if (props.mode === "saveas") ok = await actions.saveAs(p, true);
  else if (props.mode === "example") ok = await actions.newFromExample(store.example ?? "", p, true);
  else {
    await go(dirOf(p));
    name.value = p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
    nameEl.value?.focus();
  }
  if (ok) emit("close");
}

async function openRecent(path: string) {
  if (await actions.openFile(path)) emit("close");
}

const importTarget = computed(() => fullPath.value.replace(/(\.(?:dbc|xlsx))?$/i, ".yaml"));

const fmtSize = (n: number | null) => (n == null ? "" : n < 1024 ? t("{n} B", { n }) : t("{n} KB", { n: (n / 1024).toFixed(1) }));
const fmtDate = (s: number) => new Date(s * 1000).toLocaleString("en-US", { dateStyle: "short", timeStyle: "short" });
</script>

<template>
  <Modal :title="t(TITLES[mode])" wide @close="emit('close')">
    <div class="fd">
      <aside v-if="mode === 'open' && store.meta?.recent.length" class="fd-recent">
        <h4>{{ t("Recent") }}</h4>
        <button v-for="r in store.meta.recent" :key="r.path" class="fd-recent-item" :disabled="!r.exists"
                :title="r.path" @click="openRecent(r.path)">
          <b>{{ r.name }}</b><span class="muted">{{ r.exists ? shortDir(r.dir) : t("file not found") }}</span>
        </button>
      </aside>

      <section class="fd-main">
        <div class="fd-nav">
          <button class="icon" :title="t('Up')" :aria-label="t('Up')" :disabled="!listing?.parent" @click="go(listing!.parent!)"><Icon name="up" /></button>
          <select v-if="listing?.drives.length" class="fd-drive" :aria-label="t('Drive')" @change="go(($event.target as HTMLSelectElement).value)">
            <option v-for="d in listing.drives" :key="d" :value="d" :selected="listing.dir.toUpperCase().startsWith(d)">{{ d }}</option>
          </select>
          <input v-model="dirInput" class="mono fd-path" :aria-label="t('Folder')" @keydown.enter="go(dirInput)" />
          <button class="small" :title="t('Folder mapcan serve was started in')" @click="go(store.meta?.cwd ?? '')">{{ t("Working folder") }}</button>
          <button class="small" @click="go(store.meta?.home ?? '')">{{ t("Home folder") }}</button>
        </div>

        <p v-if="error" class="banner error">{{ error }}</p>
        <div class="fd-list">
          <p v-if="loading" class="muted">{{ t("Loading…") }}</p>
          <template v-else-if="listing">
            <div v-for="e in listing.entries" :key="e.path" class="fd-row" :class="{ dir: e.is_dir, sel: !e.is_dir && e.name === name }"
                 @click="pick(e)" @dblclick="activate(e)">
              <svg class="fd-ico" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
                   stroke-width="1.3" stroke-linejoin="round" aria-hidden="true">
                <path v-if="e.is_dir" d="M1.5 4.5v8.5h13V5.5H8L6.5 3.5h-5z" />
                <template v-else><path d="M4 1.5h5.5L12.5 4.5v10h-8.5z" /><path d="M9.5 1.5v3h3" /></template>
              </svg>
              <span class="fd-name">{{ e.name }}</span>
              <span class="muted mono">{{ fmtSize(e.size) }}</span>
              <span class="muted">{{ fmtDate(e.mtime) }}</span>
            </div>
            <p v-if="!listing.entries.length" class="muted">{{ matrix ? t("This folder contains no Excel files or subfolders.") : mode === "import"
              ? t("This folder contains no DBC files or subfolders.")
              : t("This folder contains no YAML files or subfolders.") }}</p>
          </template>
        </div>

        <div class="form-grid fd-form">
          <label class="field" :class="{ wide: mode !== 'new' && !importing }">
            <span class="field-label">{{ mode === "open" || importing ? t("File") : t("File name") }}</span>
            <input ref="nameEl" v-model="name" class="mono"
                   :placeholder="matrix ? t('matrix.xlsx or a full path') : mode === 'import' ? t('bus.dbc or a full path') : t('mapcan.yaml or a full path')"
                   @keydown.enter="submit" />
          </label>
          <template v-if="importing">
            <label class="field">
              <span class="field-label">{{ t("Document language") }}</span>
              <select v-model="docLang">
                <option v-for="[code, label] in (matrix ? matrixLanguages : DOC_LANGUAGES)" :key="code" :value="code">{{ t(label) }}</option>
              </select>
            </label>
            <div v-if="matrix" class="field wide">
              <label style="display:flex;align-items:center;gap:8px">
                <input v-model="autoCreateNodes" type="checkbox" />
                <span>{{ t("Automatically create nodes") }}</span>
              </label>
              <p class="muted" style="margin:4px 0 8px">{{ t("Group J1939 frames by source address; otherwise keep frames on the bus.") }}</p>
              <label style="display:flex;align-items:center;gap:8px">
                <input v-model="useEnum" type="checkbox" />
                <span>{{ t("Use enum signals") }}</span>
              </label>
              <p class="muted" style="margin:4px 0">{{ t("Convert compatible value descriptions to enums; otherwise keep numeric signals and preserve value descriptions in remarks.") }}</p>
            </div>
            <div v-if="matrix && inspectedPath === fullPath && matrixSheets.length > 1" class="field wide">
              <span class="field-label">{{ t("Select worksheets to import") }}</span>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin:4px 0">
                <button type="button" @click="selectAllSheets">{{ t("Select all compatible worksheets") }}</button>
                <button type="button" @click="selectedSheets = []">{{ t("Clear selection") }}</button>
                <span class="muted">{{ t("{n} worksheets selected", { n: selectedSheets.length }) }}</span>
              </div>
              <div style="max-height:180px;overflow:auto">
                <label v-for="sheet in matrixSheets" :key="sheet.name" style="display:flex;align-items:center;gap:8px;padding:4px">
                  <input v-model="selectedSheets" type="checkbox" :value="sheet.name" :disabled="!sheet.compatible" />
                  <span>{{ sheet.name }}</span><span v-if="!sheet.compatible" class="muted">{{ t("Incompatible template") }}</span>
                </label>
              </div>
            </div>
            <p class="field wide muted">{{ matrix ? t("The map is written next to the Excel file, with its name.") : t("The map is written next to the DBC file, with its name.") }}</p>
          </template>
          <template v-if="mode === 'new'">
            <label class="field">
              <span class="field-label">{{ t("Map title") }}</span>
              <input v-model="title" :placeholder="t('from the file name')" @keydown.enter="submit" />
            </label>
            <label class="field">
              <span class="field-label">{{ t("Template") }}</span>
              <select v-model="template">
                <option v-for="(label, key) in store.meta?.templates" :key="key" :value="key">{{ label }}</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">{{ t("Document language") }}</span>
              <select v-model="docLang">
                <option v-for="[code, label] in (matrix ? matrixLanguages : DOC_LANGUAGES)" :key="code" :value="code">{{ t(label) }}</option>
              </select>
            </label>
            <p v-if="!store.meta?.user.name" class="field wide muted">
              {{ t("The new map will have no author. To fix this,") }}
              <a href="#" @click.prevent="store.dialog = 'profile'">{{ t("fill in your profile") }}</a>.
            </p>
          </template>
        </div>
      </section>
    </div>
    <template #footer>
      <span class="note">{{ importing && name.trim() ? importTarget : fullPath }}</span>
      <button v-if="canBrowse" :disabled="store.busy" :title="t('Choose with the system file dialog')" @click="browse">{{ t("Browse…") }}</button>
      <button @click="emit('close')">{{ t("Cancel") }}</button>
      <button class="primary" :disabled="!name.trim() || store.busy || inspecting || (matrix && inspectedPath === fullPath && !selectedSheets.length)" @click="submit">{{ t(matrix && inspectedPath !== fullPath ? N_("Read worksheets") : ACTION[mode]) }}</button>
    </template>
  </Modal>
</template>
