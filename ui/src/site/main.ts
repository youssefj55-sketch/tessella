// Script of every page of a site published with Tessella.

import "./site.css";
import { enhance } from "./content";
import { setupNav } from "./nav";
import { setupSearch } from "./searchui";
import { setupGraphs } from "./sitegraph";

function start(): void {
  setupSearch();
  void setupNav();
  const article = document.querySelector<HTMLElement>("article.note");
  if (article) void enhance(article);
  void setupGraphs();
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
