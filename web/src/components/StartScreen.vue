<script setup lang="ts">
// The screen when no map is open: create, open, a few recent ones, examples.
import { computed, ref } from "vue";
import { actions, store } from "../store";
import { t } from "../i18n";
import { DOCS_URL, issueUrl, REPO_URL } from "../links";
import BrandMark from "./BrandMark.vue";
import Icon from "./Icon.vue";

const RECENT_LIMIT = 6;
const recent = computed(() => (store.meta?.recent ?? []).filter((r) => r.exists).slice(0, RECENT_LIMIT));
const examples = computed(() => (store.meta?.readonly ? [] : store.meta?.examples ?? []));

const picked = ref<"recent" | "examples" | null>(null);
// Recent files first; with none (and examples to show) the examples open instead
const tab = computed(() => picked.value && (picked.value === "recent" || examples.value.length) ? picked.value
  : recent.value.length || !examples.value.length ? "recent" : "examples");

function openExample(name: string) {
  store.example = name;
  store.dialog = "example";
}
</script>

<template>
  <main class="start">
    <div class="start-grid">
      <div class="start-side">
        <h1><BrandMark :size="28" /></h1>
        <div class="start-actions">
          <button class="start-act main" :disabled="store.meta?.readonly" @click="store.dialog = 'new'">
            <span class="ic"><Icon name="plus" /></span>
            <span><b>{{ t("New map") }}</b><span class="d">{{ t("An empty map or a template") }}</span></span>
          </button>
          <button class="start-act" @click="store.dialog = 'open'">
            <span class="ic"><Icon name="folder" /></span>
            <span><b>{{ t("Open") }}</b><span class="d">{{ t("A map YAML file") }}</span></span>
          </button>
          <button class="start-act" :disabled="store.meta?.readonly" @click="store.dialog = 'import'">
            <span class="ic"><Icon name="download" /></span>
            <span><b>{{ t("Import DBC") }}</b><span class="d">{{ t("Create a map from a DBC file") }}</span></span>
          </button>
        </div>
      </div>

      <div class="start-files">
        <nav v-if="examples.length" class="structure-tabs" role="tablist">
          <button class="tab" role="tab" :data-l="t('Recent')" :class="{ active: tab === 'recent' }" :aria-selected="tab === 'recent'" @click="picked = 'recent'">{{ t("Recent") }}</button>
          <button class="tab" role="tab" :data-l="t('Examples')" :class="{ active: tab === 'examples' }" :aria-selected="tab === 'examples'" @click="picked = 'examples'">{{ t("Examples") }}</button>
        </nav>
        <h2 v-else>{{ t("Recent") }}</h2>
        <!-- Both lists share one cell, so the block keeps the height of the taller one and the links below do not jump -->
        <div class="start-panes">
          <div class="pane" :class="{ off: tab !== 'recent' }" :inert="tab !== 'recent'">
            <ul v-if="recent.length" class="start-list">
              <li v-for="r in recent" :key="r.path">
                <button :title="r.path" @click="actions.openFile(r.path)">
                  <Icon name="file" />
                  <span class="body"><span class="nm">{{ r.name }}</span><span class="pt">{{ r.dir }}</span></span>
                </button>
              </li>
            </ul>
            <p v-else class="muted">{{ t("No recent files yet.") }}</p>
          </div>
          <div v-if="examples.length" class="pane" :class="{ off: tab !== 'examples' }" :inert="tab !== 'examples'">
            <ul class="start-list">
              <li v-for="e in examples" :key="e.name">
                <button :title="t('Save a copy and open it')" @click="openExample(e.name)">
                  <Icon name="file" />
                  <span class="body"><span class="nm">{{ e.title }}</span><span class="pt">{{ t("Save a copy and open it") }}</span></span>
                </button>
              </li>
            </ul>
          </div>
        </div>
      </div>

      <p class="start-links">
        <a :href="REPO_URL" target="_blank" rel="noopener">{{ t("mapcan on GitHub") }}</a>
        <a :href="DOCS_URL" target="_blank" rel="noopener">{{ t("Documentation") }}</a>
        <a :href="issueUrl(store.meta)" target="_blank" rel="noopener">{{ t("Report an issue") }}</a>
      </p>
    </div>
  </main>
</template>
