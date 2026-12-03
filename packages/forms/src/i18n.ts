// English strings are stable translation keys. N_ marks a key; only t translates it.
let catalog: Readonly<Record<string, string>> = {};

export function setTranslationCatalog(translations: Readonly<Record<string, string>>): void {
  catalog = translations;
}

/** Interface string with {name} placeholders filled from params. */
export function t(key: string, params?: Record<string, unknown>): string {
  const message = Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : key;
  return params ? message.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : message;
}

/** Mark a string for translation without formatting it now (static tables; shown through t later). */
export const N_ = (key: string): string => key;
