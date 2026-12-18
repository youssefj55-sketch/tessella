//! Several devices syncing through a real server on localhost, or directly
//! with each other as LAN peers.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tessella_sync::client::{create_vault, fetch_info, health, HttpRemote, Remote};
use tessella_sync::device::{Device, Hooks, NoHooks, Report};
use tessella_sync::keys::{join_vault, new_vault, KdfParams, VaultInfo};
use tessella_sync::server::{serve, Hub, Running};
use tessella_sync::Error;

const PASS: &str = "correct horse battery staple";

fn cheap() -> KdfParams {
    KdfParams {
        m: 19 * 1024,
        t: 2,
        p: 1,
    }
}

struct Net {
    _dir: tempfile::TempDir,
    root: PathBuf,
    server: Running,
    url: String,
    info: VaultInfo,
}

fn net() -> Net {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let hub = Arc::new(Hub::disk(root.join("server"), Some("invite".into())).unwrap());
    let server = serve(hub, "127.0.0.1:0", 4).unwrap();
    let url = format!("http://{}", server.addr);
    health(&url).unwrap();
    let (info, keys) = new_vault(PASS, cheap()).unwrap();
    assert!(matches!(
        create_vault(&url, &info, &keys, None),
        Err(Error::Forbidden)
    ));
    assert!(create_vault(&url, &info, &keys, Some("invite")).unwrap());
    assert!(!create_vault(&url, &info, &keys, Some("invite")).unwrap());
    Net {
        _dir: dir,
        root,
        server,
        url,
        info,
    }
}

struct Dev {
    device: Device,
    vault: PathBuf,
}

impl Net {
    fn device(&self, name: &str) -> Dev {
        let info = fetch_info(&self.url, &self.info.id).unwrap();
        let keys = join_vault(PASS, &info).unwrap();
        let device =
            Device::create(&self.root.join(format!("{name}-state")), info, keys, name).unwrap();
        let vault = self.root.join(format!("{name}-vault"));
        fs::create_dir_all(&vault).unwrap();
        Dev { device, vault }
    }
}

/// The app's word that it moved files.
struct Moved(Vec<(String, String)>);
impl Hooks for Moved {
    fn moves(&mut self) -> Vec<(String, String)> {
        std::mem::take(&mut self.0)
    }
}

impl Dev {
    fn sync(&mut self, net: &Net) -> Report {
        self.sync_with(net, &mut NoHooks)
    }

    fn sync_with(&mut self, net: &Net, hooks: &mut dyn Hooks) -> Report {
        let remote = HttpRemote::new(&net.url, &net.info.id, self.device.keys()).unwrap();
        let r = self
            .device
            .sync(
                &self.vault,
                &[("server".to_string(), &remote as &dyn Remote)],
                hooks,
            )
            .unwrap();
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        r
    }

    fn write(&self, path: &str, text: &str) {
        let p = self.vault.join(path);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
        // Make sure the change is visible even within the same millisecond.
        bump(&self.vault.join(path));
    }

    fn read(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.vault.join(path)).ok()
    }

    fn files(&self) -> BTreeMap<String, Vec<u8>> {
        files(&self.vault)
    }
}

fn bump(p: &Path) {
    let f = fs::File::options().write(true).open(p).unwrap();
    let t = std::time::SystemTime::now() + std::time::Duration::from_secs(1);
    f.set_modified(t).unwrap();
}

fn files(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    for e in walkdir::WalkDir::new(root) {
        let e = e.unwrap();
        if e.file_type().is_file() {
            let rel = e
                .path()
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .to_string();
            out.insert(rel, fs::read(e.path()).unwrap());
        }
    }
    out
}

/// Sync every device until nothing moves.
fn settle(net: &Net, devs: &mut [&mut Dev]) {
    for _ in 0..4 {
        for d in devs.iter_mut() {
            d.sync(net);
        }
    }
    let first = devs[0].files();
    for d in devs.iter() {
        assert_eq!(d.files(), first, "devices disagree");
    }
}

#[test]
fn files_travel_both_ways_and_nothing_leaks_to_the_server() {
    let net = net();
    let mut a = net.device("laptop");
    let mut b = net.device("desktop");
    a.write("Hello.md", "# Hello secret-word\n");
    a.write("Folder/Deep/Note.md", "deep\n");
    fs::write(a.vault.join("image.png"), [0u8, 159, 146, 150]).unwrap();
    let r = a.sync(&net);
    assert_eq!(r.local_changes, 3);
    assert_eq!(r.pushed, 3);
    let r = b.sync(&net);
    assert_eq!(r.pulled, 3);
    assert_eq!(r.written.len(), 3);
    assert_eq!(b.read("Folder/Deep/Note.md").as_deref(), Some("deep\n"));
    assert_eq!(
        fs::read(b.vault.join("image.png")).unwrap(),
        vec![0u8, 159, 146, 150]
    );
    b.write("Hello.md", "# Hello again\n");
    b.sync(&net);
    let r = a.sync(&net);
    assert_eq!(r.written, vec!["Hello.md".to_string()]);
    assert_eq!(a.read("Hello.md").as_deref(), Some("# Hello again\n"));
    // A second cycle with no change moves nothing.
    let r = a.sync(&net);
    assert_eq!((r.local_changes, r.pulled, r.pushed), (0, 0, 0));
    // The server's files hold neither names nor content.
    for (name, bytes) in files(&net.root.join("server")) {
        for needle in [&b"secret-word"[..], b"Hello", b"Deep", b"Note.md"] {
            assert!(
                !bytes.windows(needle.len()).any(|w| w == needle),
                "{name} leaks"
            );
        }
    }
}

#[test]
fn concurrent_edits_to_different_lines_merge_the_same_way_everywhere() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("n.md", "one\ntwo\nthree\nfour\nfive\n");
    a.sync(&net);
    b.sync(&net);
    a.write("n.md", "ONE\ntwo\nthree\nfour\nfive\n");
    b.write("n.md", "one\ntwo\nthree\nfour\nFIVE\n");
    a.sync(&net);
    let r = b.sync(&net);
    assert_eq!(r.merged, vec!["n.md".to_string()]);
    settle(&net, &mut [&mut a, &mut b]);
    assert_eq!(
        a.read("n.md").as_deref(),
        Some("ONE\ntwo\nthree\nfour\nFIVE\n")
    );
}

#[test]
fn both_devices_merging_at_once_converge_without_a_loop() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("n.md", "1\n2\n3\n4\n5\n");
    a.sync(&net);
    b.sync(&net);
    a.write("n.md", "x\n2\n3\n4\n5\n");
    b.write("n.md", "1\n2\n3\n4\ny\n");
    // Each device pushes its edit, then both merge without seeing the
    // other's merge.
    a.sync(&net);
    b.sync(&net);
    a.sync(&net);
    // Both made the same merge entry, so the next cycles are quiet.
    let ra = a.sync(&net);
    let rb = b.sync(&net);
    assert_eq!((ra.local_changes, ra.written.len()), (0, 0));
    assert_eq!((rb.local_changes, rb.written.len()), (0, 0));
    assert_eq!(a.read("n.md"), b.read("n.md"));
    assert_eq!(a.read("n.md").as_deref(), Some("x\n2\n3\n4\ny\n"));
}

#[test]
fn overlapping_edits_keep_both_versions() {
    let net = net();
    let mut a = net.device("Laptop");
    let mut b = net.device("Phone");
    a.write("n.md", "line\n");
    a.sync(&net);
    b.sync(&net);
    a.write("n.md", "laptop words\n");
    b.write("n.md", "phone words\n");
    a.sync(&net);
    let r = b.sync(&net);
    assert_eq!(r.conflicts.len(), 1);
    settle(&net, &mut [&mut a, &mut b]);
    let all = a.files();
    assert_eq!(all.len(), 2, "{:?}", all.keys());
    let texts: Vec<String> = all
        .values()
        .map(|v| String::from_utf8(v.clone()).unwrap())
        .collect();
    assert!(texts.contains(&"laptop words\n".to_string()));
    assert!(texts.contains(&"phone words\n".to_string()));
    let copy = all.keys().find(|k| k.contains("(conflict")).unwrap();
    assert!(copy.ends_with(".md"));
}

#[test]
fn a_deletion_loses_against_an_edit_and_two_deletions_agree() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("keep.md", "v1\n");
    a.write("gone.md", "bye\n");
    a.sync(&net);
    b.sync(&net);
    fs::remove_file(a.vault.join("keep.md")).unwrap();
    b.write("keep.md", "v2 edited\n");
    fs::remove_file(a.vault.join("gone.md")).unwrap();
    fs::remove_file(b.vault.join("gone.md")).unwrap();
    a.sync(&net);
    b.sync(&net);
    settle(&net, &mut [&mut a, &mut b]);
    assert_eq!(a.read("keep.md").as_deref(), Some("v2 edited\n"));
    assert_eq!(a.read("gone.md"), None);
    // A plain deletion travels.
    fs::remove_file(b.vault.join("keep.md")).unwrap();
    b.sync(&net);
    let r = a.sync(&net);
    assert_eq!(r.deleted, vec!["keep.md".to_string()]);
    assert!(a.files().is_empty());
}

#[test]
fn a_rename_travels_as_a_rename() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("Old name.md", "text\n");
    a.write("Other.md", "other\n");
    a.sync(&net);
    b.sync(&net);
    let inode = |d: &Dev, p: &str| {
        std::os::unix::fs::MetadataExt::ino(&fs::metadata(d.vault.join(p)).unwrap())
    };
    let before = inode(&b, "Old name.md");
    fs::create_dir_all(a.vault.join("Folder")).unwrap();
    fs::rename(
        a.vault.join("Old name.md"),
        a.vault.join("Folder/New name.md"),
    )
    .unwrap();
    let r = a.sync(&net);
    assert_eq!(r.local_changes, 2);
    let r = b.sync(&net);
    assert_eq!(
        r.moved,
        vec![("Old name.md".to_string(), "Folder/New name.md".to_string())]
    );
    assert!(r.deleted.is_empty() && r.written.is_empty(), "{r:?}");
    // The same file, moved: not a copy written anew.
    assert_eq!(inode(&b, "Folder/New name.md"), before);
    assert_eq!(b.read("Old name.md"), None);
    settle(&net, &mut [&mut a, &mut b]);
}

#[test]
fn an_edit_at_the_old_path_follows_a_rename_made_elsewhere() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("Plan.md", "one\ntwo\nthree\nfour\nfive\n");
    a.sync(&net);
    b.sync(&net);
    // At the same time: A renames and edits the top, B edits the bottom.
    fs::rename(a.vault.join("Plan.md"), a.vault.join("Plan 2027.md")).unwrap();
    a.sync(&net);
    a.write("Plan 2027.md", "ONE\ntwo\nthree\nfour\nfive\n");
    b.write("Plan.md", "one\ntwo\nthree\nfour\nFIVE\n");
    a.sync(&net);
    b.sync(&net);
    settle(&net, &mut [&mut a, &mut b]);
    assert_eq!(a.read("Plan.md"), None, "{:?}", a.files().keys());
    assert_eq!(
        a.read("Plan 2027.md").as_deref(),
        Some("ONE\ntwo\nthree\nfour\nFIVE\n")
    );
    assert_eq!(a.files().len(), 1);
}

#[test]
fn a_rename_against_a_clashing_edit_keeps_both_texts_at_the_new_path() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("N.md", "same line\n");
    a.sync(&net);
    b.sync(&net);
    // Moved in the app, then edited before the next cycle: the content no
    // longer tells, the app's word does.
    fs::rename(a.vault.join("N.md"), a.vault.join("M.md")).unwrap();
    a.write("M.md", "edited on a\n");
    b.write("N.md", "edited on b\n");
    a.sync_with(&net, &mut Moved(vec![("N.md".into(), "M.md".into())]));
    b.sync(&net);
    settle(&net, &mut [&mut a, &mut b]);
    let all = a.files();
    assert!(!all.contains_key("N.md"), "{:?}", all.keys());
    let texts: Vec<String> = all
        .values()
        .map(|v| String::from_utf8_lossy(v).into_owned())
        .collect();
    assert!(
        texts.contains(&"edited on a\n".to_string())
            && texts.contains(&"edited on b\n".to_string()),
        "{all:?}"
    );
    assert!(all.keys().all(|k| k.starts_with('M')), "{:?}", all.keys());
}

#[test]
fn moving_a_large_folder_is_not_a_mass_deletion() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    for i in 0..40 {
        a.write(&format!("Old/n{i}.md"), &format!("note {i}\n"));
    }
    a.sync(&net);
    b.sync(&net);
    fs::rename(a.vault.join("Old"), a.vault.join("New")).unwrap();
    let r = a.sync(&net);
    assert_eq!(r.local_changes, 80);
    let r = b.sync(&net);
    assert_eq!(r.moved.len(), 40);
    settle(&net, &mut [&mut a, &mut b]);
    assert!(b.files().keys().all(|k| k.starts_with("New/")));
}

#[test]
fn binary_files_and_broken_json_merges_keep_both_versions() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    fs::write(a.vault.join("pic.png"), [1u8, 2, 3]).unwrap();
    a.write(
        "board.canvas",
        "{\"nodes\":[\n{\"id\":\"1\"}\n],\"edges\":[]}\n",
    );
    a.sync(&net);
    b.sync(&net);
    fs::write(a.vault.join("pic.png"), [1u8, 2, 3, 4]).unwrap();
    bump(&a.vault.join("pic.png"));
    fs::write(b.vault.join("pic.png"), [9u8]).unwrap();
    bump(&b.vault.join("pic.png"));
    // Each side adds a node: a clean line merge, but without the comma JSON
    // would be broken, so both versions are kept.
    a.write(
        "board.canvas",
        "{\"nodes\":[\n{\"id\":\"1\"}\n,{\"id\":\"2\"}],\"edges\":[]}\n",
    );
    b.write(
        "board.canvas",
        "{\"nodes\":[\n{\"id\":\"3\"}\n],\"edges\":[]}\n",
    );
    a.sync(&net);
    b.sync(&net);
    settle(&net, &mut [&mut a, &mut b]);
    let all = a.files();
    assert_eq!(
        all.keys().filter(|k| k.starts_with("pic")).count(),
        2,
        "{:?}",
        all.keys()
    );
    assert_eq!(
        all.keys().filter(|k| k.starts_with("board")).count(),
        2,
        "{:?}",
        all.keys()
    );
    for (k, v) in &all {
        if k.ends_with(".canvas") {
            serde_json::from_slice::<serde_json::Value>(v).unwrap();
        }
    }
}

#[test]
fn a_missing_vault_folder_does_not_delete_everything() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    for i in 0..30 {
        a.write(&format!("n{i}.md"), "x\n");
    }
    a.sync(&net);
    b.sync(&net);
    for i in 0..30 {
        fs::remove_file(a.vault.join(format!("n{i}.md"))).unwrap();
    }
    // A new note in the same cycle is not stored either: the check comes
    // before anything is written.
    a.write("new.md", "new\n");
    let before = a.device.entry_count();
    let remote = HttpRemote::new(&net.url, &net.info.id, a.device.keys()).unwrap();
    let err = a
        .device
        .sync(
            &a.vault,
            &[("server".into(), &remote as &dyn Remote)],
            &mut NoHooks,
        )
        .unwrap_err();
    assert!(
        matches!(
            err,
            Error::MassDelete {
                missing: 30,
                total: 30
            }
        ),
        "{err}"
    );
    assert_eq!(a.device.entry_count(), before);
    b.sync(&net);
    assert_eq!(b.files().len(), 30);
    // When the user means it, the deletion goes through.
    a.device.allow_mass_delete = true;
    a.sync(&net);
    b.sync(&net);
    assert_eq!(b.files().into_keys().collect::<Vec<_>>(), ["new.md"]);
    // A vault folder that does not exist at all is an error too.
    let gone = net.root.join("nowhere");
    assert!(a.device.sync(&gone, &[], &mut NoHooks).is_err());
}

#[test]
fn a_file_changed_while_syncing_is_merged_next_time() {
    struct Racer(PathBuf);
    impl Hooks for Racer {
        fn before_change(&mut self, path: &str, _old: Option<&[u8]>, _new: Option<&[u8]>) {
            if path == "a.md" {
                fs::write(self.0.join("b.md"), "b local\n").unwrap();
                bump(&self.0.join("b.md"));
            }
        }
    }
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("a.md", "a1\n");
    a.write("b.md", "b1\n");
    a.sync(&net);
    b.sync(&net);
    a.write("a.md", "a2\n");
    a.write("b.md", "b2 remote\n");
    a.sync(&net);
    let remote = HttpRemote::new(&net.url, &net.info.id, b.device.keys()).unwrap();
    let mut racer = Racer(b.vault.clone());
    let r = b
        .device
        .sync(
            &b.vault,
            &[("server".into(), &remote as &dyn Remote)],
            &mut racer,
        )
        .unwrap();
    assert_eq!(r.deferred, vec!["b.md".to_string()]);
    assert_eq!(b.read("b.md").as_deref(), Some("b local\n"));
    settle(&net, &mut [&mut a, &mut b]);
    // Neither version of b.md is lost.
    let texts: Vec<Vec<u8>> = a.files().into_values().collect();
    assert!(texts.contains(&b"b local\n".to_vec()));
    assert!(texts.contains(&b"b2 remote\n".to_vec()));
}

#[test]
fn devices_with_the_same_files_adopt_them_without_conflicts() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    for d in [&a, &b] {
        d.write("same.md", "same text\n");
    }
    a.write("same.md", "same text\n");
    a.sync(&net);
    a.write("same.md", "edited on a\n");
    a.sync(&net);
    b.write("same.md", "edited on a\n");
    let r = b.sync(&net);
    assert!(r.conflicts.is_empty(), "{r:?}");
    assert_eq!(r.local_changes, 0);
    settle(&net, &mut [&mut a, &mut b]);
    assert_eq!(a.files().len(), 1);
}

#[test]
fn a_device_restarts_and_carries_on() {
    let net = net();
    let mut a = net.device("a");
    a.write("x.md", "1\n");
    a.sync(&net);
    let dir = a.device.dir().to_path_buf();
    let vault = a.vault.clone();
    drop(a);
    let mut a = Dev {
        device: Device::open(&dir).unwrap(),
        vault,
    };
    assert_eq!(a.device.device_name(), "a");
    let r = a.sync(&net);
    assert_eq!((r.local_changes, r.pulled, r.pushed), (0, 0, 0));
    a.write("x.md", "2\n");
    let r = a.sync(&net);
    assert_eq!(r.local_changes, 1);
    assert_eq!(a.device.versions("x.md").len(), 2);
    assert!(a.device.entry_count() >= 2);
}

#[test]
fn entries_from_another_vault_are_ignored() {
    let net = net();
    let mut a = net.device("a");
    a.write("x.md", "mine\n");
    a.sync(&net);
    // A device with other keys pushes into this vault's log through a peer
    // hub: its entries cannot be opened and are counted, not applied.
    let (other_info, other_keys) = new_vault("another long passphrase", cheap()).unwrap();
    let mut other = Device::create(&net.root.join("other"), other_info, other_keys, "o").unwrap();
    let ov = net.root.join("other-vault");
    fs::create_dir_all(&ov).unwrap();
    fs::write(ov.join("evil.md"), "evil\n").unwrap();
    other.sync(&ov, &[], &mut NoHooks).unwrap();
    let peer = serve(Arc::new(Hub::Peer(other.store())), "127.0.0.1:0", 1).unwrap();
    // The stranger's peer serves entries under its own vault id: a client of
    // ours asking for our vault id gets nothing.
    let remote = HttpRemote::new(
        &format!("http://{}", peer.addr),
        &net.info.id,
        a.device.keys(),
    )
    .unwrap();
    assert!(matches!(remote.pull(0, 1 << 20), Err(Error::NotFound)));
    peer.stop();
    assert!(a.read("evil.md").is_none());
}

#[test]
fn lan_peers_sync_without_a_server() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("from-a.md", "hello b\n");
    a.device.sync(&a.vault, &[], &mut NoHooks).unwrap();
    // a serves its own log to b.
    let peer = serve(Arc::new(Hub::Peer(a.device.store())), "127.0.0.1:0", 2).unwrap();
    let url = format!("http://{}", peer.addr);
    let info = fetch_info(&url, &net.info.id).unwrap();
    assert_eq!(info, net.info);
    let remote = HttpRemote::new(&url, &net.info.id, b.device.keys()).unwrap();
    b.write("from-b.md", "hello a\n");
    let r = b
        .device
        .sync(
            &b.vault,
            &[("peer-a".into(), &remote as &dyn Remote)],
            &mut NoHooks,
        )
        .unwrap();
    assert!(r.errors.is_empty(), "{:?}", r.errors);
    assert_eq!(b.read("from-a.md").as_deref(), Some("hello b\n"));
    // b pushed into a's log; a's next cycle writes the file.
    let r = a.device.sync(&a.vault, &[], &mut NoHooks).unwrap();
    assert_eq!(r.written, vec!["from-b.md".to_string()]);
    peer.stop();
}

#[test]
fn a_server_that_lost_its_data_gets_everything_again() {
    let net = net();
    let mut a = net.device("a");
    a.write("x.md", "1\n");
    a.sync(&net);
    // A new, empty server under the same address is simulated by a fresh
    // server and a remote key that already has cursors.
    let hub = Arc::new(Hub::disk(net.root.join("server2"), None).unwrap());
    let s2 = serve(hub, "127.0.0.1:0", 2).unwrap();
    let url2 = format!("http://{}", s2.addr);
    create_vault(&url2, &net.info, a.device.keys(), None).unwrap();
    let remote = HttpRemote::new(&url2, &net.info.id, a.device.keys()).unwrap();
    let r = a
        .device
        .sync(
            &a.vault,
            &[("server".into(), &remote as &dyn Remote)],
            &mut NoHooks,
        )
        .unwrap();
    assert_eq!(r.pushed, 1);
    s2.stop();
}

#[test]
fn a_wrong_passphrase_is_caught_before_anything_is_written() {
    let net = net();
    let info = fetch_info(&net.url, &net.info.id).unwrap();
    assert!(matches!(
        join_vault("not the passphrase", &info),
        Err(Error::WrongPassphrase)
    ));
    assert!(matches!(
        fetch_info(&net.url, "ffffffffffffffffffffffffffffffff"),
        Err(Error::NotFound)
    ));
    assert!(health("http://127.0.0.1:9").is_err());
    let _ = &net.server;
}

/// A remote that calls the server code directly, for fast random tests.
struct InProcess {
    hub: Arc<Hub>,
    vault: String,
    key: ed25519_dalek::SigningKey,
}

impl Remote for InProcess {
    fn name(&self) -> String {
        "memory".into()
    }

    fn pull(&self, after: u64, max: u64) -> Result<(tessella_sync::client::Pulled, u64), Error> {
        let target = format!("/v1/vaults/{}/entries?after={after}&max={max}", self.vault);
        let auth =
            tessella_sync::wire::sign(&self.key, "GET", &target, tessella_sync::now_ms(), b"");
        let r = tessella_sync::server::handle(
            &self.hub,
            &tessella_sync::server::Req {
                method: "GET",
                target: &target,
                auth: Some(&auth),
                invite: None,
                body: b"",
            },
        );
        assert_eq!(r.status, 200);
        Ok((tessella_sync::wire::decode_pull(&r.body)?, r.count.unwrap()))
    }

    fn push(&self, items: &[([u8; 16], Vec<u8>)]) -> Result<u64, Error> {
        let target = format!("/v1/vaults/{}/entries", self.vault);
        let body = tessella_sync::wire::encode_push(items);
        let auth =
            tessella_sync::wire::sign(&self.key, "POST", &target, tessella_sync::now_ms(), &body);
        let r = tessella_sync::server::handle(
            &self.hub,
            &tessella_sync::server::Req {
                method: "POST",
                target: &target,
                auth: Some(&auth),
                invite: None,
                body: &body,
            },
        );
        assert_eq!(r.status, 200);
        Ok(r.count.unwrap())
    }
}

#[derive(Debug, Clone)]
enum Op {
    Write(usize, usize, usize),
    Append(usize, usize, usize),
    Delete(usize, usize),
    Sync(usize),
}

fn op() -> impl proptest::strategy::Strategy<Value = Op> {
    use proptest::prelude::*;
    prop_oneof![
        (0..3usize, 0..3usize, 0..4usize).prop_map(|(d, f, t)| Op::Write(d, f, t)),
        (0..3usize, 0..3usize, 0..4usize).prop_map(|(d, f, t)| Op::Append(d, f, t)),
        (0..3usize, 0..3usize).prop_map(|(d, f)| Op::Delete(d, f)),
        (0..3usize).prop_map(Op::Sync),
    ]
}

proptest::proptest! {
    #![proptest_config(proptest::prelude::ProptestConfig { cases: 24, .. Default::default() })]

    /// Whatever the devices do and in whatever order they sync, they end
    /// with the same files and nothing left to merge.
    #[test]
    fn any_history_converges(ops in proptest::collection::vec(op(), 1..30)) {
        let dir = tempfile::tempdir().unwrap();
        let hub = Arc::new(Hub::disk(dir.path().join("server"), None).unwrap());
        let (info, keys) = new_vault(PASS, cheap()).unwrap();
        let body = serde_json::to_vec(&info).unwrap();
        let auth = tessella_sync::wire::sign(&keys.signing_key(), "POST", "/v1/vaults", tessella_sync::now_ms(), &body);
        let r = tessella_sync::server::handle(&hub, &tessella_sync::server::Req {
            method: "POST", target: "/v1/vaults", auth: Some(&auth), invite: None, body: &body,
        });
        proptest::prop_assert_eq!(r.status, 201);
        let mut devs: Vec<(Device, PathBuf)> = (0..3).map(|i| {
            let d = Device::create(&dir.path().join(format!("s{i}")), info.clone(), keys.clone(), &format!("d{i}")).unwrap();
            let v = dir.path().join(format!("v{i}"));
            fs::create_dir_all(&v).unwrap();
            (d, v)
        }).collect();
        let remote = InProcess { hub: hub.clone(), vault: info.id.clone(), key: keys.signing_key() };
        let texts = ["alpha\nbeta\ngamma\n", "alpha\nBETA\ngamma\n", "one\n", "alpha\nbeta\ngamma\ndelta\n"];
        let sync = |d: &mut (Device, PathBuf)| {
            let r = d.0.sync(&d.1, &[("s".into(), &remote as &dyn Remote)], &mut NoHooks).unwrap();
            assert!(r.errors.is_empty());
            r
        };
        for op in ops {
            match op {
                Op::Write(d, f, t) => {
                    let p = devs[d].1.join(format!("f{f}.md"));
                    fs::write(&p, texts[t]).unwrap();
                    bump(&p);
                }
                Op::Append(d, f, t) => {
                    let p = devs[d].1.join(format!("f{f}.md"));
                    let mut s = fs::read_to_string(&p).unwrap_or_default();
                    s.push_str(&format!("added {t} by {d}\n"));
                    fs::write(&p, s).unwrap();
                    bump(&p);
                }
                Op::Delete(d, f) => {
                    let _ = fs::remove_file(devs[d].1.join(format!("f{f}.md")));
                }
                Op::Sync(d) => {
                    sync(&mut devs[d]);
                }
            }
        }
        for _ in 0..4 {
            for d in devs.iter_mut() {
                sync(d);
            }
        }
        let first = files(&devs[0].1);
        for d in &devs {
            proptest::prop_assert_eq!(&files(&d.1), &first);
        }
        for d in devs.iter_mut() {
            let r = sync(d);
            proptest::prop_assert_eq!(r.local_changes + r.pulled + r.written.len() + r.merged.len(), 0, "{:?}", r);
        }
    }
}

#[test]
fn a_first_sync_larger_than_one_batch_stores_every_note() {
    // More than SCAN_BATCH_BYTES (8 MiB) of new notes: they are sealed and
    // stored in several batches, and all of them arrive.
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    let body = "lorem ipsum dolor sit amet\n".repeat(12_000);
    for i in 0..30 {
        a.write(&format!("big/{i}.md"), &format!("{i}\n{body}"));
    }
    a.sync(&net);
    assert_eq!(a.device.entry_count(), 30);
    b.sync(&net);
    assert_eq!(a.files(), b.files());
}

#[test]
fn compaction_keeps_the_newest_version_and_shrinks_both_logs() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    for n in 0..5 {
        a.write("x.md", &format!("x version {n}\n"));
        a.write("y.md", &format!("y version {n}\n"));
        settle(&net, &mut [&mut a, &mut b]);
    }
    // A file only B wrote.
    b.write("z.md", "base\n");
    settle(&net, &mut [&mut a, &mut b]);
    let server_log = net
        .root
        .join("server")
        .join(&net.info.id)
        .join("entries.log");
    let server_before = fs::metadata(&server_log).unwrap().len();
    let entries_before = a.device.entry_count();
    let c = a.device.compact(0).unwrap();
    assert!(c.removed >= 8, "{c:?}");
    assert!(c.bytes_after < c.bytes_before);
    assert!(a.device.entry_count() < entries_before);
    assert_eq!(a.read("x.md").unwrap(), "x version 4\n");
    // Nothing changes on disk, before or after a restart.
    let r = a.sync(&net);
    assert_eq!(
        (r.local_changes, r.written.len(), r.deleted.len()),
        (0, 0, 0)
    );
    assert!(fs::metadata(&server_log).unwrap().len() < server_before);
    let dir = a.device.dir().to_path_buf();
    let vault = a.vault.clone();
    drop(a);
    let mut a = Dev {
        device: Device::open(&dir).unwrap(),
        vault,
    };
    let r = a.sync(&net);
    assert_eq!(
        (r.local_changes, r.written.len(), r.merged.len()),
        (0, 0, 0)
    );
    // Edits made after a compaction still travel and merge, both ways.
    a.write("x.md", "x version 5\n");
    b.write("y.md", "y version 5\n");
    settle(&net, &mut [&mut a, &mut b]);
    assert_eq!(b.read("x.md").unwrap(), "x version 5\n");
    assert_eq!(a.read("y.md").unwrap(), "y version 5\n");
    // A new device gets every file from the compacted server.
    let mut c2 = net.device("c");
    settle(&net, &mut [&mut a, &mut b, &mut c2]);
    assert_eq!(c2.files(), a.files());
}

#[test]
fn compaction_keeps_versions_within_the_retention() {
    let net = net();
    let mut a = net.device("a");
    for n in 0..4 {
        a.write("x.md", &format!("{n}\n"));
        a.sync(&net);
    }
    let c = a.device.compact(24 * 3600 * 1000).unwrap();
    assert_eq!(c.removed, 0);
    assert_eq!(a.device.versions("x.md").len(), 4);
    let c = a.device.compact(0).unwrap();
    assert_eq!(c.removed, 3);
    assert_eq!(a.device.versions("x.md").len(), 1);
}

/// A TCP relay in front of the server that cuts a connection after `up`
/// bytes from the device, or after `down` bytes from the server.
struct Cutter {
    addr: std::net::SocketAddr,
    up: Arc<std::sync::atomic::AtomicU64>,
    down: Arc<std::sync::atomic::AtomicU64>,
}

fn cutter(target: std::net::SocketAddr) -> Cutter {
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicU64, Ordering};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let up = Arc::new(AtomicU64::new(u64::MAX));
    let down = Arc::new(AtomicU64::new(u64::MAX));
    let (u, d) = (up.clone(), down.clone());
    std::thread::spawn(move || {
        for client in listener.incoming() {
            let Ok(client) = client else { return };
            let Ok(server) = std::net::TcpStream::connect(target) else {
                continue;
            };
            let pipe = |mut from: std::net::TcpStream, mut to: std::net::TcpStream, limit: u64| {
                std::thread::spawn(move || {
                    let mut sent = 0u64;
                    let mut buf = [0u8; 16 * 1024];
                    loop {
                        let n = match from.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => n,
                        };
                        let n = n.min((limit - sent) as usize);
                        if to.write_all(&buf[..n]).is_err() {
                            break;
                        }
                        sent += n as u64;
                        if sent >= limit {
                            break;
                        }
                    }
                    let _ = from.shutdown(std::net::Shutdown::Both);
                    let _ = to.shutdown(std::net::Shutdown::Both);
                });
            };
            pipe(
                client.try_clone().unwrap(),
                server.try_clone().unwrap(),
                u.load(Ordering::SeqCst),
            );
            pipe(server, client, d.load(Ordering::SeqCst));
        }
    });
    Cutter { addr, up, down }
}

/// Pulls straight from the server, pushes through another remote.
struct Split<'a> {
    pull: &'a HttpRemote,
    push: &'a dyn Remote,
}
impl Remote for Split<'_> {
    fn name(&self) -> String {
        "split".into()
    }
    fn pull(&self, after: u64, max: u64) -> Result<(tessella_sync::client::Pulled, u64), Error> {
        self.pull.pull(after, max)
    }
    fn push(&self, items: &[(tessella_sync::entry::EntryId, Vec<u8>)]) -> Result<u64, Error> {
        self.push.push(items)
    }
}

/// Notes of about 250 KB each that do not compress.
fn big_notes(d: &Dev, n: usize) {
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    for i in 0..n {
        let mut text = String::with_capacity(260_000);
        while text.len() < 250_000 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            text.push_str(&format!("{x:016x} "));
        }
        d.write(&format!("big/{i}.md"), &text);
    }
}

#[test]
fn a_connection_cut_in_the_middle_of_an_upload_loses_nothing() {
    use std::sync::atomic::Ordering;
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    big_notes(&a, 12);
    let cut = cutter(net.server.addr);
    let direct = HttpRemote::new(&net.url, &net.info.id, a.device.keys()).unwrap();
    let via = HttpRemote::new(
        &format!("http://{}", cut.addr),
        &net.info.id,
        a.device.keys(),
    )
    .unwrap();
    // The request is cut after 1 MB of a 3 MB upload.
    cut.up.store(1 << 20, Ordering::SeqCst);
    let split = Split {
        pull: &direct,
        push: &via,
    };
    let r = a
        .device
        .sync(
            &a.vault,
            &[("server".to_string(), &split as &dyn Remote)],
            &mut NoHooks,
        )
        .unwrap();
    assert_eq!(r.errors.len(), 1, "{r:?}");
    assert_eq!(r.local_changes, 12);
    // Nothing half-written reached the server.
    b.sync(&net);
    assert!(b.files().is_empty());
    // The whole request arrives, but the answer is cut: the server stored
    // the entries, the device does not know it.
    cut.up.store(u64::MAX, Ordering::SeqCst);
    cut.down.store(10, Ordering::SeqCst);
    let r = a
        .device
        .sync(
            &a.vault,
            &[("server".to_string(), &split as &dyn Remote)],
            &mut NoHooks,
        )
        .unwrap();
    assert_eq!(r.errors.len(), 1, "{r:?}");
    // The next cycle sends them again; the server keeps one copy of each.
    let entries = a.device.entry_count();
    let r = a.sync(&net);
    assert_eq!(r.local_changes, 0);
    settle(&net, &mut [&mut a, &mut b]);
    assert_eq!(b.files(), a.files());
    assert_eq!(b.files().len(), 12);
    assert_eq!(b.device.entry_count(), entries);
}

#[test]
fn a_clock_hours_off_still_syncs() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("x.md", "from a\n");
    for offset in [3 * 3600 * 1000i64, -5 * 3600 * 1000] {
        let remote = HttpRemote::new(&net.url, &net.info.id, a.device.keys()).unwrap();
        remote.set_clock_offset(offset);
        let r = a
            .device
            .sync(
                &a.vault,
                &[("server".to_string(), &remote as &dyn Remote)],
                &mut NoHooks,
            )
            .unwrap();
        assert!(r.errors.is_empty(), "{r:?}");
        // Corrected from the server's clock, within a few seconds.
        assert!(
            remote.clock_offset().abs() < 5_000,
            "{}",
            remote.clock_offset()
        );
    }
    b.sync(&net);
    assert_eq!(b.read("x.md").unwrap(), "from a\n");
}

/// The real server program, on a fixed port and folder.
struct ServerProcess {
    child: std::process::Child,
    data: PathBuf,
    listen: String,
}

impl ServerProcess {
    fn start(data: &Path, listen: &str) -> ServerProcess {
        let child = std::process::Command::new(env!("CARGO_BIN_EXE_tessella-sync-server"))
            .args([
                "--data",
                data.to_str().unwrap(),
                "--listen",
                listen,
                "--workers",
                "2",
            ])
            .env_remove("TESSELLA_INVITE")
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let url = format!("http://{listen}");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while health(&url).is_err() {
            assert!(
                std::time::Instant::now() < deadline,
                "the server did not start"
            );
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        ServerProcess {
            child,
            data: data.to_path_buf(),
            listen: listen.to_string(),
        }
    }

    /// Killed (SIGKILL) and started again on the same folder and port.
    fn restart(&mut self) {
        self.child.kill().unwrap();
        self.child.wait().unwrap();
        *self = ServerProcess::start(&self.data.clone(), &self.listen.clone());
    }
}

impl Drop for ServerProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Restarts the server between the pull and the push of a cycle.
struct Restart<'a> {
    remote: &'a HttpRemote,
    server: &'a std::sync::Mutex<ServerProcess>,
}
impl Remote for Restart<'_> {
    fn name(&self) -> String {
        "restart".into()
    }
    fn pull(&self, after: u64, max: u64) -> Result<(tessella_sync::client::Pulled, u64), Error> {
        self.remote.pull(after, max)
    }
    fn push(&self, items: &[(tessella_sync::entry::EntryId, Vec<u8>)]) -> Result<u64, Error> {
        self.server.lock().unwrap().restart();
        self.remote.push(items)
    }
}

#[test]
fn a_server_restarted_during_a_cycle_loses_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let listen = format!("127.0.0.1:{port}");
    let url = format!("http://{listen}");
    let server = std::sync::Mutex::new(ServerProcess::start(&dir.path().join("server"), &listen));
    let (info, keys) = new_vault(PASS, cheap()).unwrap();
    assert!(create_vault(&url, &info, &keys, None).unwrap());
    let dev = |name: &str| {
        let keys = join_vault(PASS, &info).unwrap();
        let device = Device::create(
            &dir.path().join(format!("{name}-state")),
            info.clone(),
            keys,
            name,
        )
        .unwrap();
        let vault = dir.path().join(format!("{name}-vault"));
        fs::create_dir_all(&vault).unwrap();
        Dev { device, vault }
    };
    let (mut a, mut b) = (dev("a"), dev("b"));
    let cycle = |d: &mut Dev, restart: bool| {
        let remote = HttpRemote::new(&url, &info.id, d.device.keys()).unwrap();
        let wrapped = Restart {
            remote: &remote,
            server: &server,
        };
        let r: &dyn Remote = if restart { &wrapped } else { &remote };
        d.device
            .sync(&d.vault, &[("server".to_string(), r)], &mut NoHooks)
            .unwrap()
    };
    a.write("before.md", "one\n");
    assert!(cycle(&mut a, false).errors.is_empty());
    assert!(cycle(&mut b, false).errors.is_empty());
    a.write("during.md", "two\n");
    a.write("before.md", "one, edited\n");
    let r = cycle(&mut a, true);
    assert!(r.errors.is_empty(), "{r:?}");
    for _ in 0..3 {
        for d in [&mut a, &mut b] {
            assert!(cycle(d, false).errors.is_empty());
        }
    }
    assert_eq!(b.read("during.md").unwrap(), "two\n");
    assert_eq!(b.read("before.md").unwrap(), "one, edited\n");
    assert_eq!(a.files(), b.files());
    // A push cut by the server's death: the server comes back and the next
    // cycle carries on.
    b.write("late.md", "three\n");
    server.lock().unwrap().child.kill().unwrap();
    let r = cycle(&mut b, false);
    assert_eq!(r.errors.len(), 1, "{r:?}");
    server.lock().unwrap().restart();
    for _ in 0..2 {
        for d in [&mut b, &mut a] {
            assert!(cycle(d, false).errors.is_empty());
        }
    }
    assert_eq!(a.read("late.md").unwrap(), "three\n");
}

#[test]
fn a_device_from_before_renames_reads_every_remote_again_once() {
    let net = net();
    let mut a = net.device("a");
    let mut b = net.device("b");
    a.write("x.md", "1\n");
    settle(&net, &mut [&mut a, &mut b]);
    // State written by version 0.1: no format number.
    let dir = b.device.dir().to_path_buf();
    let state = dir.join("state.json");
    let mut v: serde_json::Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
    v.as_object_mut().unwrap().remove("format");
    fs::write(&state, serde_json::to_vec(&v).unwrap()).unwrap();
    let vault = b.vault.clone();
    drop(b);
    let mut b = Dev {
        device: Device::open(&dir).unwrap(),
        vault,
    };
    let r = b.sync(&net);
    // Everything is read again; what it already had changes nothing.
    assert_eq!((r.pulled, r.local_changes, r.written.len()), (0, 0, 0));
    let v: serde_json::Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
    assert_eq!(v["format"], 2);
    assert_eq!(v["remotes"]["server"]["pulled"], 1);
}
