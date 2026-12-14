// Code block languages that plugins render. The reading view and live
// preview look here, next to the built-in query languages.

export type BlockRenderer = (src: string, path: string) => Promise<string>;

/** Languages Tessella renders itself; a plugin cannot take them. */
export const RESERVED_LANGS = new Set(["tql", "query", "dataview", "mermaid", "math", "latex", "base"]);

const renderers = new Map<string, { plugin: string; render: BlockRenderer }>();

export function pluginBlock(lang: string): BlockRenderer | undefined {
  return renderers.get(lang)?.render;
}

export function isPluginLang(lang: string): boolean {
  return renderers.has(lang);
}

/** Registers a language; false when it is reserved or another plugin has it. */
export function setPluginBlock(lang: string, plugin: string, render: BlockRenderer): boolean {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(lang) || RESERVED_LANGS.has(lang)) return false;
  const cur = renderers.get(lang);
  if (cur && cur.plugin !== plugin) return false;
  renderers.set(lang, { plugin, render });
  return true;
}

export function removePluginBlocks(plugin: string): void {
  for (const [lang, r] of [...renderers]) if (r.plugin === plugin) renderers.delete(lang);
}
