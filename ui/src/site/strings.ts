// Words of the published site's interface, in the site's language (the
// `lang` of the page, chosen when the site is exported).

const EN = {
  search: "Search",
  searchPlaceholder: "Search the notes",
  searchClose: "Close search",
  noResults: "No note matches.",
  results: (n: number) => (n === 1 ? "1 note" : `${n} notes`),
  loading: "Loading…",
  loadFailed: "The search data could not be loaded.",
  graphLabel: (title: string, n: number) => `Graph of ${n} notes around ${title}. Arrow keys move between linked notes, Enter opens one.`,
  globalGraphLabel: (n: number) => `Graph of the ${n} published notes. Arrow keys move between linked notes, Enter opens one.`,
  node: (title: string, links: number) => `${title}, ${links === 1 ? "1 link" : `${links} links`}`,
  menu: "Menu",
};

const FR: typeof EN = {
  search: "Rechercher",
  searchPlaceholder: "Rechercher dans les notes",
  searchClose: "Fermer la recherche",
  noResults: "Aucune note ne correspond.",
  results: (n: number) => (n === 1 ? "1 note" : `${n} notes`),
  loading: "Chargement…",
  loadFailed: "Les données de recherche n'ont pas pu être chargées.",
  graphLabel: (title: string, n: number) => `Graphe de ${n} notes autour de ${title}. Les flèches passent d'une note liée à l'autre, Entrée l'ouvre.`,
  globalGraphLabel: (n: number) => `Graphe des ${n} notes publiées. Les flèches passent d'une note liée à l'autre, Entrée l'ouvre.`,
  node: (title: string, links: number) => `${title}, ${links === 1 ? "1 lien" : `${links} liens`}`,
  menu: "Menu",
};

export type SiteStrings = typeof EN;

export function strings(lang: string = document.documentElement.lang): SiteStrings {
  return lang.toLowerCase().startsWith("fr") ? FR : EN;
}
