# ADR 0001 — Stack : Rust + Tauri 2 + TypeScript strict + CodeMirror 6
Statut : accepté (2026-12-12)

Contexte : objectifs de RAM et de démarrage ≤ 50 % d'une app Electron, intégration Ubuntu native.
Décision : stack imposée par le cahier des charges. Tauri 2 utilise la WebView du système
(WebKitGTK 4.1 sur Ubuntu 24.04/26.04) : pas de Chromium embarqué, binaire de quelques Mo.
CodeMirror 6 (MIT) est l'éditeur web le plus performant sur de gros documents (rendu virtualisé).
Conséquences : dépendance à libwebkit2gtk-4.1-0 ; rendu identique sur X11 et Wayland (GTK).
Alternative écartée sans benchmark : aucune ; à reconsidérer seulement si une mesure montre mieux.
