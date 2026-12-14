//! Two devices syncing through a server that runs elsewhere, such as the
//! Docker image. Run with:
//!   TESSELLA_TEST_SERVER=http://127.0.0.1:8080 TESSELLA_TEST_INVITE=... \
//!   cargo test -p tessella-sync --test external -- --ignored

use std::fs;

use tessella_sync::client::{create_vault, fetch_info, health, HttpRemote, Remote};
use tessella_sync::device::{Device, NoHooks};
use tessella_sync::keys::{join_vault, new_vault, KdfParams};

#[test]
#[ignore = "needs TESSELLA_TEST_SERVER"]
fn two_devices_through_an_external_server() {
    let url = std::env::var("TESSELLA_TEST_SERVER").expect("TESSELLA_TEST_SERVER");
    let invite = std::env::var("TESSELLA_TEST_INVITE").ok();
    health(&url).unwrap();
    let pass = "a long enough test passphrase";
    let (info, keys) = new_vault(pass, KdfParams::default()).unwrap();
    assert!(create_vault(&url, &info, &keys, invite.as_deref()).unwrap());
    let dir = tempfile::tempdir().unwrap();
    let mut a = Device::create(&dir.path().join("a"), info.clone(), keys, "a").unwrap();
    let joined = fetch_info(&url, &info.id).unwrap();
    let kb = join_vault(pass, &joined).unwrap();
    let mut b = Device::create(&dir.path().join("b"), joined, kb, "b").unwrap();
    let (va, vb) = (dir.path().join("va"), dir.path().join("vb"));
    fs::create_dir_all(va.join("sub")).unwrap();
    fs::create_dir_all(&vb).unwrap();
    for i in 0..200 {
        fs::write(va.join(format!("sub/note {i}.md")), format!("# Note {i}\n")).unwrap();
    }
    let ra = HttpRemote::new(&url, &info.id, a.keys()).unwrap();
    let r = a
        .sync(&va, &[("s".into(), &ra as &dyn Remote)], &mut NoHooks)
        .unwrap();
    assert_eq!((r.local_changes, r.errors.len()), (200, 0), "{r:?}");
    let rb = HttpRemote::new(&url, &info.id, b.keys()).unwrap();
    let r = b
        .sync(&vb, &[("s".into(), &rb as &dyn Remote)], &mut NoHooks)
        .unwrap();
    assert_eq!((r.written.len(), r.errors.len()), (200, 0), "{r:?}");
    assert_eq!(
        fs::read_to_string(vb.join("sub/note 7.md")).unwrap(),
        "# Note 7\n"
    );
}
