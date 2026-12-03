import { N_, setTranslationCatalog } from "@mapcan/forms";
import formsZh from "../../packages/forms/src/locale/zh.json";
import schemaHelpZh from "../../packages/forms/src/locale/schema.zh.json";
import formsRu from "../../packages/forms/src/locale/ru.json";
import webZh from "./locale/zh.json";
import webRu from "./locale/ru.json";

export { N_, t } from "@mapcan/forms";

export type InterfaceLanguage = "zh" | "en" | "ru";
export function interfaceLanguage(): InterfaceLanguage {
  try {
    const code = new URLSearchParams(window.location.search).get("ui_lang") ?? localStorage.getItem("mapcan-ui-language");
    if (code === "en" || code === "ru" || code === "zh") return code;
  } catch { /* use default */ }
  const system = typeof navigator === "undefined" ? "en" : navigator.language.toLowerCase();
  return system.startsWith("zh") ? "zh" : system.startsWith("ru") ? "ru" : "en";
}

export const uiLanguage = interfaceLanguage();
setTranslationCatalog(uiLanguage === "zh" ? { ...schemaHelpZh, ...formsZh, ...webZh } : uiLanguage === "ru" ? { ...formsRu, ...webRu } : {});
if (typeof document !== "undefined") document.documentElement.lang = uiLanguage === "zh" ? "zh-CN" : uiLanguage;

/** Document languages are independent of the interface language. */
export const DOC_LANGUAGES: Array<[string, string]> = [["zh", N_("Chinese")], ["ru", N_("Russian")], ["en", N_("English")]];

export function docLanguages(mapLang?: string | null): Array<[string, string]> {
  return mapLang && !DOC_LANGUAGES.some(([c]) => c === mapLang) ? [...DOC_LANGUAGES, [mapLang, mapLang]] : DOC_LANGUAGES;
}
