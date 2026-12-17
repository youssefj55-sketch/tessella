// Writes a rich vault in the open formats an Obsidian user's vault holds:
// nested folders, a `.obsidian/` folder with settings files, daily notes,
// templates, attachments (PNG, PDF), a canvas, a Bases file, callouts, maths,
// Mermaid, embeds, block references, aliases, nested tags, tasks, footnotes,
// tables, typed properties, accented and very long names.
//
//   node scripts/rich-vault.mjs <out-dir>
//
// Everything is written from scratch here; nothing is copied from another app.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

const out = process.argv[2];
if (!out) throw new Error("usage: node scripts/rich-vault.mjs <out-dir>");
const write = (p, s) => {
  mkdirSync(dirname(join(out, p)), { recursive: true });
  writeFileSync(join(out, p), s);
};

/** A small PNG: `w`×`h` pixels of one colour. */
function png(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A one-page PDF with a line of text. */
function pdf(text) {
  const stream = `BT /F1 18 Tf 30 100 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let s = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return s;
}

// The settings folder of the other app: its files must never be read or changed.
write(".obsidian/app.json", '{\n  "alwaysUpdateLinks": true\n}\n');
write(".obsidian/appearance.json", '{\n  "theme": "moonstone"\n}\n');
write(".obsidian/workspace.json", '{\n  "main": {}\n}\n');
write(".obsidian/plugins/x/main.js", "// not ours\n");

write(
  "Accueil.md",
  `---
aliases: [Home, Point de départ]
tags: [index, projet/actif]
créé: 2026-11-02
note: 4.5
publié: false
---
# Accueil

Point d'entrée du coffre. Voir [[Projets/Atlas/Plan Atlas|le plan Atlas]], [[Lectures/Livres]] et [[Journal/2026-12-14]].

![[Images/carte.png|240]]

## Liens de toutes les formes

- Titre : [[Projets/Atlas/Plan Atlas#Jalons]]
- Bloc : [[Projets/Atlas/Plan Atlas#^decision]]
- Markdown : [la liste](Lectures/Livres.md)
- Alias : [[Accueil|Home]]
- Externe : <https://example.org>
- Intégration de titre : ![[Projets/Atlas/Plan Atlas#Jalons]]

## Tâches

- [ ] Relire le plan 📅 2026-12-20 #projet/actif
- [x] Ouvrir le coffre ✅ 2026-12-01
- [/] En cours

> [!note] Bon à savoir
> Les encadrés gardent leur titre et **leur mise en forme**.

> [!warning]- Repliable
> Caché par défaut.

Une note de bas de page[^1] et du ==surlignage== et %%un commentaire%%.

[^1]: Le texte de la note.

| Colonne | Nombre |
|:--|--:|
| Alpha | 1 |
| Bêta | 22 |

Maths en ligne $a^2 + b^2 = c^2$ et en bloc :

$$
\\int_0^1 x\\,dx = \\tfrac12
$$

\`\`\`mermaid
graph LR
  Idée --> Note --> Lien
\`\`\`

\`\`\`python
def bonjour():
    return "salut"
\`\`\`
`,
);
write(
  "Projets/Atlas/Plan Atlas.md",
  `---
statut: en cours
échéance: 2027-01-15
équipe: [Lina, Omar]
---
# Plan Atlas

Lié depuis [[Accueil]].

## Jalons

1. Cadrage
2. Prototype
3. Lancement

On choisit l'option B. ^decision

## Risques

Aucun pour l'instant.
`,
);
write("Projets/Atlas/Notes de réunion.md", "# Notes de réunion\n\nVoir ![[Plan Atlas#^decision]].\n\n#réunion\n");
write("Projets/Archives/2025/Été/Un titre de note vraiment très long qui ne tient pas sur une seule ligne de la liste des fichiers.md", "# Titre long\n\nTexte.\n");
write("Lectures/Livres.md", "---\ntags: [lecture]\n---\n# Livres\n\n- *Le Petit Prince*\n- [[Accueil]]\n");
write("Journal/2026-12-14.md", "# 2026-12-14\n\nJournée calme. #journal\n");
write("Journal/2026-12-15.md", "# 2026-12-15\n\n- [ ] Appeler Omar\n");
write("Modèles/Quotidien.md", "# {{date:YYYY-MM-DD}}\n\n## Notes\n\n{{cursor}}\n");
write("Images/carte.png", png(64, 40, [168, 75, 36]));
write("Documents/Guide.pdf", pdf("Guide Atlas"));
write(
  "Tableau blanc.canvas",
  JSON.stringify(
    {
      nodes: [
        { id: "a1", type: "text", text: "# Idée\nUne carte", x: 0, y: 0, width: 240, height: 120, color: "2" },
        { id: "b2", type: "file", file: "Accueil.md", x: 320, y: 0, width: 300, height: 200 },
      ],
      edges: [{ id: "e1", fromNode: "a1", fromSide: "right", toNode: "b2", toSide: "left" }],
      extra: { kept: true },
    },
    null,
    "\t",
  ) + "\n",
);
write("Suivi.base", 'filters:\n  and:\n    - file.inFolder("Projets")\nviews:\n  - type: table\n    name: Projets\n    order:\n      - file.name\n      - statut\n');
write("Sans titre.md", "");
// A note with forty links: to notes, headings, blocks, images, a PDF and notes still to write.
{
  const targets = ["Accueil", "Projets/Atlas/Plan Atlas", "Projets/Atlas/Plan Atlas#Jalons", "Projets/Atlas/Plan Atlas#^decision", "Lectures/Livres", "Journal/2026-12-14", "Images/carte.png", "Documents/Guide.pdf", "Idée à écrire", "Compte rendu du 3 mars"];
  const lines = ["# Quarante liens", ""];
  for (let i = 0; i < 40; i++) {
    const t = targets[i % targets.length];
    lines.push(`- Point ${i + 1} : voir ${/\.(png|pdf)$/.test(t) && i % 20 < 10 ? "!" : ""}[[${t}]] pour le détail.`);
  }
  write("Quarante liens.md", lines.join("\n") + "\n");
}
write("Espaces et accents – é à ü.md", "# Accents\n\nÇa marche ?\n");
console.log(`rich vault written to ${out}`);
