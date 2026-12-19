# Synchro : preuves du 18 déc. 2026

- `compaction-100000.json` : `tessella-bench compact` sur 100 000 notes, 3 tours où
  20 % des notes sont modifiées. Journal de l'appareil A : 358,9 Mo (160 001 entrées)
  avant, 225,3 Mo (100 001 entrées) après ; serveur 358,9 → 226,1 Mo. Les deux appareils
  ont toujours le même contenu après (`devices_agree_after: true`) : la dernière
  version de chaque fichier reste.
- `git-e2e-100-before-fix.txt` : 100 passages du test e2e Git avant correction,
  99 réussis. L'échec (passage 59, `git-e2e-before-fix-failure-run59.log`) venait du
  nettoyage du test, qui supprimait les dossiers avant la fin de l'app : cause dans
  l'outil de test, pas dans l'app.
- `git-e2e-100-after-fix.txt` : 100 passages consécutifs après correction du test,
  100 réussis (`git100.sh`).
- `lan-100.txt` : 100 passages consécutifs de
  `devices_sync_directly_over_the_local_network`, 0 échec. La cause des échecs isolés
  venait de l'app : la connexion vers un appareil du réseau local passait par le
  proxy du système. Elle ne passe plus par lui (commit `ead460c`).

Le binaire de ces passages n'est pas le .deb installé (tests Rust et e2e sur le binaire
de compilation du même commit).

## 19 déc. 2026 : un second échec du test Git, dans l'app cette fois

Sur la machine chargée par le test d'endurance, le test e2e Git a échoué 6 fois sur 37
(sur la version en cours et sur le .deb 0.2.2). Le rapport d'échec ajouté au test a
montré le message de l'app : `git: fatal: Unable to create '.git/index.lock': File
exists`. Cause dans l'app : le panneau relisait l'état du dépôt (`git status`, qui prend
le verrou de l'index pour le rafraîchir) pendant que la synchronisation faisait son
commit. Correction : l'état se lit sans verrou (`GIT_OPTIONAL_LOCKS=0`) et les commandes
Git de Tessella passent une à une. Test ajouté :
`git::tests::a_state_read_during_commits_never_breaks_them` (échoue sans la correction,
passe avec). 100 passages après correction : `git-e2e-100-after-lock-fix.txt`.
