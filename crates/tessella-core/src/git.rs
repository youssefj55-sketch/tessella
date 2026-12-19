//! Git for a vault, through the system `git` program.
//!
//! The user's own `git` is used so that their identity, SSH keys, credential
//! helpers and hooks work as they do on the command line. Every command runs
//! non-interactively (no prompt can block the app) and is limited to the
//! vault's folder, which may be a sub-folder of a larger repository.
//!
//! Synchronising never loses text: when the remote and this computer changed
//! the same note, the two versions are merged line by line, and when the same
//! lines changed on both sides this computer's version is kept in the note and
//! the remote version is written next to it as a conflict copy.

use crate::merge::{self, MergeResult};
use crate::Error;

type Result<T> = std::result::Result<T, Error>;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

/// A vault that is inside a Git working tree.
#[derive(Debug, Clone)]
pub struct Repo {
    vault: PathBuf,
    top: PathBuf,
    /// The vault's folder relative to the top of the repository, with a
    /// trailing slash, or empty when the vault is the whole repository.
    prefix: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Change {
    /// Vault-relative path.
    pub path: String,
    pub kind: ChangeKind,
    /// Former path of a renamed file.
    pub from: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct RepoInfo {
    /// Current branch, or None when HEAD is detached.
    pub branch: Option<String>,
    /// The branch it tracks, e.g. "origin/main".
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// True before the first commit.
    pub empty: bool,
    pub changes: Vec<Change>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Commit {
    pub hash: String,
    /// Seconds since the Unix epoch.
    pub time: i64,
    pub author: String,
    pub subject: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum SyncOutcome {
    /// No upstream branch: nothing to pull from or push to.
    NoRemote,
    /// Pulled and pushed; `merged` notes were combined with remote changes and
    /// `copies` hold remote versions that could not be combined.
    Done {
        pulled: u32,
        pushed: u32,
        merged: Vec<String>,
        copies: Vec<String>,
    },
}

/// Whether a `git` program can be run at all.
pub fn available() -> bool {
    Command::new("git")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn git(dir: &Path) -> Command {
    let mut c = Command::new("git");
    c.current_dir(dir)
        .arg("-c")
        .arg("core.quotepath=off")
        .arg("-c")
        .arg("color.ui=never")
        // Never wait for a password, an editor or a pager.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .env("GIT_PAGER", "cat")
        .env("GIT_SSH_COMMAND", ssh_batch())
        .env("LC_ALL", "C")
        // Reading the state (`git status`) must not take the index lock: a
        // status run by the panel while a commit runs made that commit fail
        // with "index.lock: File exists".
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null());
    c
}

/// Tessella's own git commands run one at a time, so that two of them (the
/// panel's state, an automatic commit, a sync) never meet on the same lock.
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// SSH must not ask questions either; keep the user's own command if set.
fn ssh_batch() -> String {
    match std::env::var("GIT_SSH_COMMAND") {
        Ok(c) if !c.trim().is_empty() => c,
        _ => "ssh -o BatchMode=yes".into(),
    }
}

fn run(mut c: Command) -> Result<Output> {
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let out = c
        .output()
        .map_err(|e| Error::Other(format!("git could not be started: {e}")))?;
    Ok(out)
}

fn check(c: Command) -> Result<Vec<u8>> {
    let out = run(c)?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        Err(Error::Other(git_error(&out)))
    }
}

fn git_error(out: &Output) -> String {
    let err = String::from_utf8_lossy(&out.stderr);
    let msg = err
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with("hint:"))
        .collect::<Vec<_>>()
        .join(" ");
    if msg.is_empty() {
        format!("git failed ({})", out.status)
    } else {
        format!("git: {msg}")
    }
}

impl Repo {
    /// The repository holding `vault`, if any.
    pub fn open(vault: &Path) -> Option<Repo> {
        let mut c = git(vault);
        c.args(["rev-parse", "--show-toplevel", "--show-prefix"]);
        let out = run(c).ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8(out.stdout).ok()?;
        let mut lines = text.lines();
        let top = PathBuf::from(lines.next()?);
        let prefix = lines.next().unwrap_or("").to_string();
        Some(Repo {
            vault: vault.to_path_buf(),
            top,
            prefix,
        })
    }

    /// Makes the vault a new repository (on the user's request only).
    pub fn init(vault: &Path) -> Result<Repo> {
        let mut c = git(vault);
        c.args(["init", "--quiet"]);
        check(c)?;
        Repo::open(vault).ok_or_else(|| Error::Other("git init did not create a repository".into()))
    }

    pub fn top(&self) -> &Path {
        &self.top
    }

    fn cmd(&self) -> Command {
        git(&self.top)
    }

    /// The pathspec that limits a command to the vault.
    fn scope(&self) -> String {
        if self.prefix.is_empty() {
            ".".into()
        } else {
            self.prefix.trim_end_matches('/').to_string()
        }
    }

    /// Repository path → vault path; None for files outside the vault.
    fn to_vault(&self, p: &str) -> Option<String> {
        p.strip_prefix(&self.prefix).map(str::to_string)
    }

    fn to_repo(&self, vault_path: &str) -> String {
        format!("{}{vault_path}", self.prefix)
    }

    pub fn info(&self) -> Result<RepoInfo> {
        let mut c = self.cmd();
        c.args([
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--",
            &self.scope(),
        ]);
        let out = check(c)?;
        let mut info = RepoInfo::default();
        let mut fields = out
            .split(|b| *b == 0)
            .map(|f| String::from_utf8_lossy(f).into_owned());
        while let Some(rec) = fields.next() {
            if rec.is_empty() {
                continue;
            }
            if let Some(h) = rec.strip_prefix("# ") {
                if let Some(b) = h.strip_prefix("branch.head ") {
                    info.branch = (b != "(detached)").then(|| b.to_string());
                } else if let Some(u) = h.strip_prefix("branch.upstream ") {
                    info.upstream = Some(u.to_string());
                } else if let Some(ab) = h.strip_prefix("branch.ab ") {
                    for part in ab.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            info.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            info.behind = n.parse().unwrap_or(0);
                        }
                    }
                } else if h.starts_with("branch.oid (initial)") {
                    info.empty = true;
                }
                continue;
            }
            let kind_char = rec.chars().next().unwrap_or(' ');
            match kind_char {
                '1' => {
                    // 1 XY sub mH mI mW hH hI path
                    let parts: Vec<&str> = rec.splitn(9, ' ').collect();
                    if let (Some(xy), Some(path)) = (parts.get(1), parts.get(8)) {
                        if let Some(p) = self.to_vault(path) {
                            info.changes.push(Change {
                                path: p,
                                kind: xy_kind(xy),
                                from: None,
                            });
                        }
                    }
                }
                '2' => {
                    // 2 XY sub mH mI mW hH hI Xscore path, then the old path as its own field
                    let parts: Vec<&str> = rec.splitn(10, ' ').collect();
                    let from = fields.next();
                    if let Some(path) = parts.get(9) {
                        if let Some(p) = self.to_vault(path) {
                            info.changes.push(Change {
                                path: p,
                                kind: ChangeKind::Renamed,
                                from: from.and_then(|f| self.to_vault(&f)),
                            });
                        }
                    }
                }
                'u' => {
                    let parts: Vec<&str> = rec.splitn(11, ' ').collect();
                    if let Some(p) = parts.get(10).and_then(|p| self.to_vault(p)) {
                        info.changes.push(Change {
                            path: p,
                            kind: ChangeKind::Conflicted,
                            from: None,
                        });
                    }
                }
                '?' => {
                    if let Some(p) = self.to_vault(&rec[2..]) {
                        info.changes.push(Change {
                            path: p,
                            kind: ChangeKind::Untracked,
                            from: None,
                        });
                    }
                }
                _ => {}
            }
        }
        info.changes.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(info)
    }

    /// Stages every change inside the vault and commits it. Returns the new
    /// commit's hash, or None when there was nothing to commit.
    pub fn commit_all(&self, message: &str) -> Result<Option<String>> {
        let mut c = self.cmd();
        c.args(["add", "--all", "--", &self.scope()]);
        check(c)?;
        let mut c = self.cmd();
        c.args(["diff", "--cached", "--quiet", "--", &self.scope()]);
        if run(c)?.status.success() {
            return Ok(None);
        }
        let mut c = self.cmd();
        // Only what is staged inside the vault, even if other parts of the
        // repository have staged changes.
        c.args([
            "commit",
            "--quiet",
            "--no-verify",
            "-m",
            message,
            "--",
            &self.scope(),
        ]);
        let out = run(c)?;
        if !out.status.success() {
            let msg = git_error(&out);
            if msg.contains("tell me who you are") || msg.contains("user.email") {
                return Err(Error::Other(
                    "git needs your name and e-mail before it can commit (git config --global user.name / user.email)".into(),
                ));
            }
            return Err(Error::Other(msg));
        }
        self.head().map(Some)
    }

    pub fn head(&self) -> Result<String> {
        let mut c = self.cmd();
        c.args(["rev-parse", "HEAD"]);
        Ok(String::from_utf8_lossy(&check(c)?).trim().to_string())
    }

    /// Commits that touched `path` (following renames), or the whole vault.
    pub fn log(&self, path: Option<&str>, limit: usize) -> Result<Vec<Commit>> {
        let mut c = self.cmd();
        c.args([
            "log",
            "-z",
            &format!("-n{limit}"),
            "--format=%H%x1f%ct%x1f%an%x1f%s",
        ]);
        match path {
            Some(p) => {
                c.args(["--follow", "--", &self.to_repo(p)]);
            }
            None => {
                c.args(["--", &self.scope()]);
            }
        }
        let out = run(c)?;
        if !out.status.success() {
            // A repository without commits has no history yet.
            return Ok(Vec::new());
        }
        Ok(out
            .stdout
            .split(|b| *b == 0)
            .filter(|r| !r.is_empty())
            .filter_map(|r| {
                let s = String::from_utf8_lossy(r);
                let mut f = s.trim_start_matches('\n').split('\u{1f}');
                Some(Commit {
                    hash: f.next()?.to_string(),
                    time: f.next()?.parse().ok()?,
                    author: f.next()?.to_string(),
                    subject: f.next().unwrap_or("").to_string(),
                })
            })
            .collect())
    }

    /// A note's content at a commit. With renames, use the path it had then:
    /// `path_at` finds it.
    pub fn show(&self, rev: &str, path: &str) -> Result<Vec<u8>> {
        if rev.starts_with('-') {
            return Err(Error::Other("invalid revision".into()));
        }
        let mut c = self.cmd();
        c.args(["show", &format!("{rev}:{}", self.to_repo(path))]);
        check(c)
    }

    /// The vault path `path` had at commit `rev`, following renames.
    pub fn path_at(&self, rev: &str, path: &str) -> Result<String> {
        let mut c = self.cmd();
        c.args([
            "log",
            "--follow",
            "--name-only",
            "-z",
            "--format=%x1e%H",
            "--",
            &self.to_repo(path),
        ]);
        let out = check(c)?;
        let text = String::from_utf8_lossy(&out);
        for rec in text.split('\u{1e}').filter(|r| !r.is_empty()) {
            let mut parts = rec.split(['\0', '\n']).filter(|s| !s.is_empty());
            let hash = parts.next().unwrap_or("");
            if hash.starts_with(rev) || rev.starts_with(hash) {
                if let Some(p) = parts.next().and_then(|p| self.to_vault(p)) {
                    return Ok(p);
                }
            }
        }
        Ok(path.to_string())
    }

    /// Fetches, merges the remote branch without ever losing text, then pushes.
    /// Local changes must be committed first (see `commit_all`).
    pub fn sync(&self, stamp: &str) -> Result<SyncOutcome> {
        let info = self.info()?;
        let Some(upstream) = info.upstream.clone() else {
            return Ok(SyncOutcome::NoRemote);
        };
        let remote = upstream.split('/').next().unwrap_or("origin").to_string();
        let mut c = self.cmd();
        c.args(["fetch", "--quiet", &remote]);
        check(c)?;
        let behind = self.count(&format!("HEAD..{upstream}"))?;
        let mut merged = Vec::new();
        let mut copies = Vec::new();
        if behind > 0 {
            let mut c = self.cmd();
            c.args(["merge", "--no-edit", "--no-ff", "--quiet", &upstream]);
            let out = run(c)?;
            if !out.status.success() {
                let conflicted = self.conflicted()?;
                if conflicted.is_empty() {
                    // Not a content conflict (for example local uncommitted
                    // changes in the way): undo and report.
                    let mut c = self.cmd();
                    c.args(["merge", "--abort"]);
                    let _ = run(c);
                    return Err(Error::Other(git_error(&out)));
                }
                for repo_path in conflicted {
                    self.resolve(&repo_path, stamp, &mut merged, &mut copies)?;
                }
                let mut c = self.cmd();
                c.args(["commit", "--quiet", "--no-verify", "--no-edit"]);
                check(c)?;
            }
        }
        let ahead = self.count(&format!("{upstream}..HEAD"))?;
        if ahead > 0 {
            let mut c = self.cmd();
            c.args(["push", "--quiet", &remote, "HEAD"]);
            check(c)?;
        }
        Ok(SyncOutcome::Done {
            pulled: behind,
            pushed: ahead,
            merged,
            copies,
        })
    }

    fn count(&self, range: &str) -> Result<u32> {
        let mut c = self.cmd();
        c.args(["rev-list", "--count", range]);
        Ok(String::from_utf8_lossy(&check(c)?)
            .trim()
            .parse()
            .unwrap_or(0))
    }

    fn conflicted(&self) -> Result<Vec<String>> {
        let mut c = self.cmd();
        c.args(["diff", "--name-only", "-z", "--diff-filter=U"]);
        let out = check(c)?;
        Ok(out
            .split(|b| *b == 0)
            .filter(|p| !p.is_empty())
            .map(|p| String::from_utf8_lossy(p).into_owned())
            .collect())
    }

    fn stage(&self, repo_path: &str, n: u8) -> Option<Vec<u8>> {
        let mut c = self.cmd();
        c.args(["show", &format!(":{n}:{repo_path}")]);
        let out = run(c).ok()?;
        out.status.success().then_some(out.stdout)
    }

    /// Settles one conflicted file: line merge when possible, otherwise this
    /// computer's version in place and the remote one as a copy.
    fn resolve(
        &self,
        repo_path: &str,
        stamp: &str,
        merged: &mut Vec<String>,
        copies: &mut Vec<String>,
    ) -> Result<()> {
        let base = self.stage(repo_path, 1).unwrap_or_default();
        let ours = self.stage(repo_path, 2);
        let theirs = self.stage(repo_path, 3);
        let file = self.top.join(repo_path);
        let vault_path = self
            .to_vault(repo_path)
            .unwrap_or_else(|| repo_path.to_string());
        match (ours, theirs) {
            (Some(o), Some(t)) => {
                let text = match (
                    String::from_utf8(base),
                    String::from_utf8(o.clone()),
                    String::from_utf8(t.clone()),
                ) {
                    (Ok(b), Ok(os), Ok(ts)) => match merge::merge3(&b, &os, &ts) {
                        MergeResult::Clean(m) => Some(m),
                        MergeResult::Conflict(_) => None,
                    },
                    _ => None,
                };
                match text {
                    Some(m) => {
                        crate::vault::atomic_write(&file, m.as_bytes())?;
                        merged.push(vault_path);
                    }
                    None => {
                        crate::vault::atomic_write(&file, &o)?;
                        let copy = self.free_copy(repo_path, stamp);
                        crate::vault::atomic_write(&self.top.join(&copy), &t)?;
                        self.add(&copy)?;
                        copies.push(self.to_vault(&copy).unwrap_or(copy));
                    }
                }
            }
            // Deleted on one side, changed on the other: keep the changed text.
            (Some(o), None) => crate::vault::atomic_write(&file, &o)?,
            (None, Some(t)) => crate::vault::atomic_write(&file, &t)?,
            (None, None) => {}
        }
        self.add(repo_path)
    }

    fn free_copy(&self, repo_path: &str, stamp: &str) -> String {
        let mut name = merge::conflict_copy_name(repo_path, &format!("{stamp} remote"));
        let mut n = 2;
        while self.top.join(&name).exists() {
            name = merge::conflict_copy_name(repo_path, &format!("{stamp} remote {n}"));
            n += 1;
        }
        name
    }

    fn add(&self, repo_path: &str) -> Result<()> {
        let mut c = self.cmd();
        c.args(["add", "--", repo_path]);
        check(c).map(|_| ())
    }

    pub fn vault(&self) -> &Path {
        &self.vault
    }
}

fn xy_kind(xy: &str) -> ChangeKind {
    let mut chars = xy.chars();
    let x = chars.next().unwrap_or('.');
    let y = chars.next().unwrap_or('.');
    if x == 'D' || y == 'D' {
        ChangeKind::Deleted
    } else if x == 'A' {
        ChangeKind::Added
    } else if x == 'R' || x == 'C' {
        ChangeKind::Renamed
    } else {
        ChangeKind::Modified
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = git(dir).args(args).output().unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn identity(dir: &Path) {
        sh(dir, &["config", "user.name", "Test"]);
        sh(dir, &["config", "user.email", "test@example.invalid"]);
        sh(dir, &["config", "commit.gpgsign", "false"]);
    }

    fn write(dir: &Path, p: &str, s: &str) {
        let f = dir.join(p);
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, s).unwrap();
    }

    #[test]
    fn no_repository() {
        let d = tempfile::tempdir().unwrap();
        assert!(available());
        assert!(Repo::open(d.path()).is_none());
    }

    #[test]
    fn a_state_read_during_commits_never_breaks_them() {
        // The panel reads the state while a sync commits; the second must not
        // fail on the index lock (seen in the e2e test, about 1 run in 4).
        let d = tempfile::tempdir().unwrap();
        let r = Repo::init(d.path()).unwrap();
        identity(d.path());
        let root = d.path().to_path_buf();
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let reader = {
            let (root, stop) = (root.clone(), stop.clone());
            std::thread::spawn(move || {
                let r = Repo::open(&root).unwrap();
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    r.info().unwrap();
                }
            })
        };
        for i in 0..40 {
            write(&root, &format!("n{i}.md"), &format!("note {i}\n"));
            r.commit_all(&format!("c{i}")).unwrap().unwrap();
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        reader.join().unwrap();
        assert_eq!(r.log(None, 100).unwrap().len(), 40);
    }

    #[test]
    fn status_commit_log_show() {
        let d = tempfile::tempdir().unwrap();
        let r = Repo::init(d.path()).unwrap();
        identity(d.path());
        let i = r.info().unwrap();
        assert!(i.empty && i.changes.is_empty() && i.upstream.is_none());
        assert!(r.log(None, 10).unwrap().is_empty());
        write(d.path(), "a.md", "one\n");
        write(d.path(), "dir/b é.md", "b\n");
        let kinds: Vec<_> = r
            .info()
            .unwrap()
            .changes
            .into_iter()
            .map(|c| (c.path, c.kind))
            .collect();
        assert_eq!(
            kinds,
            vec![
                ("a.md".into(), ChangeKind::Untracked),
                ("dir/b é.md".into(), ChangeKind::Untracked)
            ]
        );
        let first = r.commit_all("first").unwrap().unwrap();
        assert_eq!(r.commit_all("nothing").unwrap(), None);
        write(d.path(), "a.md", "two\n");
        fs::remove_file(d.path().join("dir/b é.md")).unwrap();
        let kinds: Vec<_> = r
            .info()
            .unwrap()
            .changes
            .into_iter()
            .map(|c| (c.path, c.kind))
            .collect();
        assert_eq!(
            kinds,
            vec![
                ("a.md".into(), ChangeKind::Modified),
                ("dir/b é.md".into(), ChangeKind::Deleted)
            ]
        );
        r.commit_all("second").unwrap().unwrap();
        let log = r.log(Some("a.md"), 10).unwrap();
        assert_eq!(
            log.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(),
            vec!["second", "first"]
        );
        assert_eq!(log[1].hash, first);
        assert_eq!(log[0].author, "Test");
        assert_eq!(r.show(&first, "a.md").unwrap(), b"one\n");
        assert!(r.show("--output=x", "a.md").is_err());
        // Renames are followed.
        sh(d.path(), &["mv", "a.md", "c.md"]);
        let i = r.info().unwrap();
        assert_eq!(
            i.changes,
            vec![Change {
                path: "c.md".into(),
                kind: ChangeKind::Renamed,
                from: Some("a.md".into())
            }]
        );
        r.commit_all("rename").unwrap();
        assert_eq!(r.log(Some("c.md"), 10).unwrap().len(), 3);
        assert_eq!(r.path_at(&first, "c.md").unwrap(), "a.md");
        assert_eq!(
            r.show(&first, &r.path_at(&first, "c.md").unwrap()).unwrap(),
            b"one\n"
        );
    }

    #[test]
    fn vault_in_a_subfolder_only_commits_the_vault() {
        let d = tempfile::tempdir().unwrap();
        sh(d.path(), &["init", "--quiet"]);
        identity(d.path());
        write(d.path(), "code/main.rs", "fn main() {}\n");
        write(d.path(), "notes/n.md", "note\n");
        let r = Repo::open(&d.path().join("notes")).unwrap();
        let i = r.info().unwrap();
        assert_eq!(
            i.changes
                .iter()
                .map(|c| c.path.as_str())
                .collect::<Vec<_>>(),
            vec!["n.md"]
        );
        r.commit_all("notes").unwrap().unwrap();
        // The code folder is still untracked.
        assert!(sh(d.path(), &["status", "--porcelain"]).contains("code/"));
        assert_eq!(r.log(None, 5).unwrap().len(), 1);
        assert_eq!(r.show("HEAD", "n.md").unwrap(), b"note\n");
    }

    /// A bare remote and two clones, as two computers sharing a vault.
    fn two_computers() -> (tempfile::TempDir, Repo, Repo) {
        let d = tempfile::tempdir().unwrap();
        let remote = d.path().join("remote.git");
        sh(
            d.path(),
            &[
                "init",
                "--quiet",
                "--bare",
                "-b",
                "main",
                remote.to_str().unwrap(),
            ],
        );
        let a = d.path().join("a");
        sh(
            d.path(),
            &[
                "clone",
                "--quiet",
                remote.to_str().unwrap(),
                a.to_str().unwrap(),
            ],
        );
        identity(&a);
        sh(&a, &["checkout", "--quiet", "-b", "main"]);
        write(&a, "n.md", "1\n2\n3\n4\n5\n");
        write(&a, "p.md", "x\n");
        sh(&a, &["add", "."]);
        sh(&a, &["commit", "--quiet", "-m", "init"]);
        sh(&a, &["push", "--quiet", "-u", "origin", "main"]);
        let b = d.path().join("b");
        sh(
            d.path(),
            &[
                "clone",
                "--quiet",
                remote.to_str().unwrap(),
                b.to_str().unwrap(),
            ],
        );
        identity(&b);
        let ra = Repo::open(&a).unwrap();
        let rb = Repo::open(&b).unwrap();
        (d, ra, rb)
    }

    #[test]
    fn sync_merges_and_never_loses_text() {
        let (_d, a, b) = two_computers();
        assert_eq!(a.info().unwrap().upstream.as_deref(), Some("origin/main"));
        // Different lines of the same note: combined.
        write(a.vault(), "n.md", "1 from a\n2\n3\n4\n5\n");
        a.commit_all("a").unwrap();
        assert_eq!(
            a.sync("s").unwrap(),
            SyncOutcome::Done {
                pulled: 0,
                pushed: 1,
                merged: vec![],
                copies: vec![]
            }
        );
        write(b.vault(), "n.md", "1\n2\n3\n4\n5 from b\n");
        b.commit_all("b").unwrap();
        let out = b.sync("s").unwrap();
        assert_eq!(
            out,
            SyncOutcome::Done {
                pulled: 1,
                pushed: 2,
                merged: vec![],
                copies: vec![]
            },
            "git's own merge handles this"
        );
        assert_eq!(
            fs::read_to_string(b.vault().join("n.md")).unwrap(),
            "1 from a\n2\n3\n4\n5 from b\n"
        );
        // Same line on both sides: b keeps its line, a's goes to a copy.
        a.sync("s").unwrap();
        write(a.vault(), "p.md", "x from a\n");
        a.commit_all("a2").unwrap();
        a.sync("s").unwrap();
        write(b.vault(), "p.md", "x from b\n");
        b.commit_all("b2").unwrap();
        let SyncOutcome::Done { copies, .. } = b.sync("2026-12-13 0100").unwrap() else {
            panic!()
        };
        assert_eq!(
            copies,
            vec!["p (conflict 2026-12-13 0100 remote).md".to_string()]
        );
        assert_eq!(
            fs::read_to_string(b.vault().join("p.md")).unwrap(),
            "x from b\n"
        );
        assert_eq!(
            fs::read_to_string(b.vault().join(&copies[0])).unwrap(),
            "x from a\n"
        );
        assert!(b.info().unwrap().changes.is_empty(), "everything committed");
        // And a gets both after its next sync.
        a.sync("s").unwrap();
        assert!(a.vault().join(&copies[0]).exists());
        assert_eq!(
            fs::read_to_string(a.vault().join("p.md")).unwrap(),
            "x from b\n"
        );
    }

    #[test]
    fn sync_resolves_deleted_against_changed_and_adjacent_lines() {
        let (_d, a, b) = two_computers();
        // Adjacent lines changed on both sides: kept here, remote copy beside.
        write(a.vault(), "n.md", "1\n2 a\n3\n4\n5\n");
        fs::remove_file(a.vault().join("p.md")).unwrap();
        a.commit_all("a").unwrap();
        a.sync("s").unwrap();
        write(b.vault(), "n.md", "1\n2\n3 b\n4\n5\n");
        write(b.vault(), "p.md", "x changed on b\n");
        b.commit_all("b").unwrap();
        let SyncOutcome::Done { copies, .. } = b.sync("s").unwrap() else {
            panic!()
        };
        assert_eq!(copies, vec!["n (conflict s remote).md".to_string()]);
        assert_eq!(
            fs::read_to_string(b.vault().join("n.md")).unwrap(),
            "1\n2\n3 b\n4\n5\n"
        );
        assert_eq!(
            fs::read_to_string(b.vault().join(&copies[0])).unwrap(),
            "1\n2 a\n3\n4\n5\n"
        );
        // Deleted remotely but edited here: the edited note stays.
        assert_eq!(
            fs::read_to_string(b.vault().join("p.md")).unwrap(),
            "x changed on b\n"
        );
        assert!(b.info().unwrap().changes.is_empty());
        // A second conflict at the same stamp gets a numbered copy.
        a.sync("s").unwrap();
        write(a.vault(), "n.md", "1\n2 a2\n3 b\n4\n5\n");
        a.commit_all("a2").unwrap();
        a.sync("s").unwrap();
        write(b.vault(), "n.md", "1\n2 b2\n3 b\n4\n5\n");
        b.commit_all("b2").unwrap();
        let SyncOutcome::Done { copies, .. } = b.sync("s").unwrap() else {
            panic!()
        };
        assert_eq!(copies, vec!["n (conflict s remote 2).md".to_string()]);
    }

    #[test]
    fn no_remote_and_errors() {
        let d = tempfile::tempdir().unwrap();
        let r = Repo::init(d.path()).unwrap();
        assert_eq!(r.sync("s").unwrap(), SyncOutcome::NoRemote);
        assert!(r.show("HEAD", "missing.md").is_err());
    }
}
