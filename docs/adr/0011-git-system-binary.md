# ADR 0011: Git through the system's `git` program, sync without loss

Status: accepted.

## Context

The Git plugin is one of the most installed (PAIN_POINTS P05). Users want to
commit, see a note's history and sync with a remote repository, without
separate configuration. They already have a Git identity, SSH keys, credential
helpers and sometimes hooks: all of that must work as it does on the command line.

## Decision

- `tessella-core::git` calls the system's `git` program (a package recommended by the
  .deb), never a reimplementation: the user's configuration applies as
  it is.
- Every command is non-interactive: `GIT_TERMINAL_PROMPT=0`, `GIT_EDITOR=true`,
  `ssh -o BatchMode=yes` (unless `GIT_SSH_COMMAND` is already set), standard input closed.
  A password prompt becomes a displayed error, never a frozen application.
- Commands are limited to the vault's folder (`-- <dossier>`), which can be a
  subfolder of a larger repository: neighbouring code is never committed.
- Tessella creates a repository (`git init`) only on explicit, confirmed request.
- Sync: commit of the vault's changes, `fetch`, `merge` of the tracked branch,
  then `push`. For each conflicting file, the three versions (base, local, remote)
  are read from the index and merged line by line by `merge::merge3`. If the same
  lines changed on both sides, the note keeps this computer's version and the
  remote version is written next to it (`Note (conflict <date> remote).md`), then committed.
  A note deleted on one side and modified on the other is kept modified. No text
  is lost.
- Git operations run off the main thread and without holding the index lock:
  the editor stays usable during a slow `push`; files changed by Git
  arrive through disk watching, like any external change.
- Optional automatic commit (a setting, off by default), followed or not by a
  sync.

## Consequences

- Without `git` installed, the panel explains it and nothing else changes.
- The core unit tests create real repositories (including a bare repository and two clones that
  modify the same note); the end-to-end test creates a repository from the interface,
  commits, then syncs with another clone.
- libgit2 is not used: it would not handle the user's SSH keys and credential
  helpers as well, and would add a large C dependency.
