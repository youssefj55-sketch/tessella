//! Two devices of one vault find each other on the local network, and a
//! device of another vault stays out. Needs multicast on a real interface.

use std::time::{Duration, Instant};

use tessella_sync::lan::Lan;

#[test]
fn peers_of_the_same_vault_find_each_other() {
    let a = Lan::start("tag-one", "aaaa1111", 41001).unwrap();
    let b = Lan::start("tag-one", "bbbb2222", 41002).unwrap();
    let c = Lan::start("tag-two", "cccc3333", 41003).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if !a.peers().is_empty() && !b.peers().is_empty() {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    let pa = a.peers();
    let pb = b.peers();
    assert_eq!(pa.len(), 1, "{pa:?}");
    assert_eq!(pa[0].id, "bbbb2222");
    assert!(pa[0].urls()[0].ends_with(":41002"));
    assert_eq!(pb.len(), 1, "{pb:?}");
    assert_eq!(pb[0].id, "aaaa1111");
    assert!(c.peers().is_empty());
    a.stop();
    b.stop();
    c.stop();
}

#[test]
fn devices_sync_directly_over_the_local_network() {
    use std::fs;
    use std::sync::Arc;
    use tessella_sync::client::{HttpRemote, Remote};
    use tessella_sync::device::{Device, NoHooks};
    use tessella_sync::keys::{join_vault, new_vault, KdfParams};
    use tessella_sync::server::{serve, Hub};

    let dir = tempfile::tempdir().unwrap();
    let cheap = KdfParams {
        m: 19 * 1024,
        t: 2,
        p: 1,
    };
    let (info, keys) = new_vault("correct horse battery staple", cheap).unwrap();
    let keys_b = join_vault("correct horse battery staple", &info).unwrap();
    let tag = keys.lan_tag();
    let mut a = Device::create(&dir.path().join("a"), info.clone(), keys, "laptop").unwrap();
    let mut b = Device::create(&dir.path().join("b"), info.clone(), keys_b, "desktop").unwrap();
    let (va, vb) = (dir.path().join("va"), dir.path().join("vb"));
    fs::create_dir_all(&va).unwrap();
    fs::create_dir_all(&vb).unwrap();
    fs::write(va.join("from laptop.md"), "# Hello\n").unwrap();

    let sa = serve(Arc::new(Hub::Peer(a.store())), "0.0.0.0:0", 2).unwrap();
    let sb = serve(Arc::new(Hub::Peer(b.store())), "0.0.0.0:0", 2).unwrap();
    let la = Lan::start(&tag, a.device_id(), sa.addr.port()).unwrap();
    let lb = Lan::start(&tag, b.device_id(), sb.addr.port()).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while (la.peers().is_empty() || lb.peers().is_empty()) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(200));
    }
    let to_b = la.peers().remove(0);
    let to_a = lb.peers().remove(0);
    assert_eq!(to_b.id, b.device_id());
    assert_eq!(to_a.id, a.device_id());

    // A records its change; B pulls it from A's peer server.
    let ra = HttpRemote::new_lan(&to_b.urls()[0], &info.id, a.keys()).unwrap();
    let r = a
        .sync(&va, &[(to_b.id.clone(), &ra as &dyn Remote)], &mut NoHooks)
        .unwrap();
    assert!(r.errors.is_empty(), "{r:?}");
    let rb = HttpRemote::new_lan(&to_a.urls()[0], &info.id, b.keys()).unwrap();
    let r = b
        .sync(&vb, &[(to_a.id.clone(), &rb as &dyn Remote)], &mut NoHooks)
        .unwrap();
    assert!(r.errors.is_empty(), "{r:?}");
    assert_eq!(
        fs::read_to_string(vb.join("from laptop.md")).unwrap(),
        "# Hello\n"
    );
    la.stop();
    lb.stop();
}
