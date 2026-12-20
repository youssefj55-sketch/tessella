//! The link graph shown by the graph view: which nodes and edges to draw,
//! chosen with filters written in the search syntax, coloured by groups that
//! are also search queries, globally or around one note (the local graph).
//!
//! The answer is compact on purpose (parallel arrays, edges as a flat list of
//! node indices) because a 100 000-note vault crosses the IPC bridge in one go.

use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::index::{FileId, Index, NO_FILE};
use crate::normalize::fold;
use crate::query;
use crate::vault::FileKind;
use crate::Error;

/// What a node stands for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum NodeKind {
    Note = 0,
    Attachment = 1,
    Unresolved = 2,
    Tag = 3,
}

/// A colour group: the notes matching `query` are drawn in `color`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupRule {
    pub query: String,
    pub color: String,
}

/// The local graph: the notes within `depth` links of `path`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalOptions {
    pub path: String,
    pub depth: u32,
    /// Follow links pointing to the note (backlinks).
    pub incoming: bool,
    /// Follow links leaving the note.
    pub outgoing: bool,
}

impl Default for LocalOptions {
    fn default() -> Self {
        LocalOptions {
            path: String::new(),
            depth: 1,
            incoming: true,
            outgoing: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphOptions {
    /// Search query selecting the notes to show; empty shows them all.
    pub filter: String,
    pub attachments: bool,
    pub unresolved: bool,
    pub orphans: bool,
    pub tags: bool,
    pub groups: Vec<GroupRule>,
    pub local: Option<LocalOptions>,
}

impl Default for GraphOptions {
    fn default() -> Self {
        GraphOptions {
            filter: String::new(),
            attachments: false,
            unresolved: false,
            orphans: true,
            tags: false,
            groups: Vec::new(),
            local: None,
        }
    }
}

/// Nodes as parallel arrays, edges as pairs of node indices (source, target).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphData {
    /// Vault path of notes and attachments, the target as written for an
    /// unresolved link, `#tag` for a tag.
    pub ids: Vec<String>,
    /// [`NodeKind`] as a number (0 note, 1 attachment, 2 unresolved link, 3 tag).
    pub kinds: Vec<u8>,
    /// Index of the first matching group, or -1.
    pub groups: Vec<i32>,
    /// Links away from the centre of a local graph; 0 everywhere for the global graph.
    pub hops: Vec<u32>,
    pub edges: Vec<u32>,
    /// One message per group whose query does not parse (index, message).
    pub group_errors: Vec<(usize, String)>,
}

impl GraphData {
    pub fn len(&self) -> usize {
        self.ids.len()
    }
    pub fn is_empty(&self) -> bool {
        self.ids.is_empty()
    }
    /// (source id, target id) pairs, for tests and diagnostics.
    pub fn edge_ids(&self) -> Vec<(&str, &str)> {
        self.edges
            .as_chunks::<2>()
            .0
            .iter()
            .map(|e| {
                (
                    self.ids[e[0] as usize].as_str(),
                    self.ids[e[1] as usize].as_str(),
                )
            })
            .collect()
    }
}

struct Builder {
    data: GraphData,
    by_key: HashMap<(NodeKind, String), u32>,
    edges: Vec<(u32, u32)>,
}

impl Builder {
    fn node(&mut self, kind: NodeKind, key: String, id: impl FnOnce() -> String) -> u32 {
        if let Some(i) = self.by_key.get(&(kind, key.clone())) {
            return *i;
        }
        let i = self.data.ids.len() as u32;
        self.data.ids.push(id());
        self.data.kinds.push(kind as u8);
        self.by_key.insert((kind, key), i);
        i
    }
}

/// Builds the graph described by `opts`.
pub fn build(idx: &Index, opts: &GraphOptions) -> Result<GraphData, Error> {
    let filter = match opts.filter.trim() {
        "" => None,
        q => Some(query::parse(q)?),
    };
    // Notes kept by the filter, by doc id.
    let kept_docs: Option<Vec<bool>> = filter.as_ref().map(|q| {
        let ids = query::eval_ids(idx, q);
        let mut v = vec![false; ids.iter().copied().max().map_or(0, |m| m as usize + 1)];
        for d in ids {
            v[d as usize] = true;
        }
        v
    });
    let keeps = |fid: FileId| match &kept_docs {
        None => true,
        Some(v) => idx
            .doc_of(fid)
            .is_some_and(|d| v.get(d as usize).copied().unwrap_or(false)),
    };

    let mut b = Builder {
        data: GraphData::default(),
        by_key: HashMap::new(),
        edges: Vec::new(),
    };
    // Notes first, sorted by path, so the order is stable from one call to the next.
    let mut notes: Vec<(FileId, &str, &crate::index::NoteEntry)> =
        idx.notes().filter(|(fid, _, _)| keeps(*fid)).collect();
    notes.sort_unstable_by(|a, b| a.1.cmp(b.1));
    let mut node_of_file: HashMap<FileId, u32> = HashMap::with_capacity(notes.len());
    for (i, (fid, path, _)) in notes.iter().enumerate() {
        b.data.ids.push(path.to_string());
        b.data.kinds.push(NodeKind::Note as u8);
        node_of_file.insert(*fid, i as u32);
    }
    // Without a filter every attachment is shown; with one, only those the kept notes link to.
    if opts.attachments && filter.is_none() {
        for f in idx.files() {
            if f.kind != FileKind::Note {
                if let Some(fid) = idx.file_id(&f.path) {
                    let i = b.node(NodeKind::Attachment, f.path.clone(), || f.path.clone());
                    node_of_file.insert(fid, i);
                }
            }
        }
    }
    for (s, (_, _, note)) in notes.iter().enumerate() {
        let s = s as u32;
        for (l, r) in note.links.iter().zip(note.resolved.iter()) {
            if *r == NO_FILE {
                if opts.unresolved {
                    let target = idx.str(l.target);
                    if target.is_empty() {
                        continue;
                    }
                    let t = b.node(NodeKind::Unresolved, fold(target), || target.to_string());
                    b.edges.push((s, t));
                }
                continue;
            }
            let t = match node_of_file.get(r) {
                Some(t) => *t,
                None => {
                    let is_note = idx.note_by_id(*r).is_some();
                    if is_note || !opts.attachments {
                        continue;
                    }
                    let Some(p) = idx.path_of(*r) else { continue };
                    let t = b.node(NodeKind::Attachment, p.to_string(), || p.to_string());
                    node_of_file.insert(*r, t);
                    t
                }
            };
            if t != s {
                b.edges.push((s, t));
            }
        }
        if opts.tags {
            for tag in idx.tags_of(note) {
                // `#a/b/c` hangs from `#a/b`, which hangs from `#a`.
                let mut child = s;
                let mut end = tag.len();
                loop {
                    let part = &tag[..end];
                    let t = b.node(NodeKind::Tag, fold(part), || format!("#{part}"));
                    b.edges.push((child, t));
                    child = t;
                    match part.rfind('/') {
                        Some(k) if k > 0 => end = k,
                        _ => break,
                    }
                }
            }
        }
    }
    b.edges.sort_unstable();
    b.edges.dedup();
    let n = b.data.ids.len();
    b.data.hops = vec![0; n];

    // Keep only what the local graph or the orphan setting allows.
    let mut keep = vec![true; n];
    if let Some(local) = &opts.local {
        let center = idx
            .file_id(&local.path)
            .and_then(|f| node_of_file.get(&f).copied());
        keep = vec![false; n];
        if let Some(c) = center {
            let mut adj: Vec<Vec<u32>> = vec![Vec::new(); n];
            for &(s, t) in &b.edges {
                if local.outgoing {
                    adj[s as usize].push(t);
                }
                if local.incoming {
                    adj[t as usize].push(s);
                }
            }
            let mut dist = vec![u32::MAX; n];
            dist[c as usize] = 0;
            let mut queue = VecDeque::from([c]);
            while let Some(u) = queue.pop_front() {
                let d = dist[u as usize];
                if d >= local.depth {
                    continue;
                }
                for &v in &adj[u as usize] {
                    if dist[v as usize] == u32::MAX {
                        dist[v as usize] = d + 1;
                        queue.push_back(v);
                    }
                }
            }
            for i in 0..n {
                if dist[i] != u32::MAX {
                    keep[i] = true;
                    b.data.hops[i] = dist[i];
                }
            }
        }
    } else if !opts.orphans {
        let mut linked = vec![false; n];
        for &(s, t) in &b.edges {
            linked[s as usize] = true;
            linked[t as usize] = true;
        }
        keep = linked;
    }

    // Colour groups: the first group a note matches wins.
    let mut groups = vec![-1i32; n];
    for (gi, rule) in opts.groups.iter().enumerate() {
        if rule.query.trim().is_empty() {
            continue;
        }
        match query::parse(&rule.query) {
            Err(e) => b.data.group_errors.push((gi, e.to_string())),
            Ok(q) => {
                let docs = query::eval_ids(idx, &q);
                let mut hit = vec![false; docs.iter().copied().max().map_or(0, |m| m as usize + 1)];
                for d in docs {
                    hit[d as usize] = true;
                }
                for (fid, node) in &node_of_file {
                    if groups[*node as usize] == -1
                        && idx
                            .doc_of(*fid)
                            .is_some_and(|d| hit.get(d as usize).copied().unwrap_or(false))
                    {
                        groups[*node as usize] = gi as i32;
                    }
                }
            }
        }
    }
    b.data.groups = groups;
    Ok(compact(b, &keep))
}

/// Drops the nodes not kept and renumbers the edges.
fn compact(b: Builder, keep: &[bool]) -> GraphData {
    let mut map = vec![u32::MAX; keep.len()];
    let d = b.data;
    let mut out = GraphData {
        group_errors: d.group_errors,
        ..GraphData::default()
    };
    for (i, ((id, kind), (group, hops))) in d
        .ids
        .into_iter()
        .zip(d.kinds)
        .zip(d.groups.into_iter().zip(d.hops))
        .enumerate()
    {
        if keep[i] {
            map[i] = out.ids.len() as u32;
            out.ids.push(id);
            out.kinds.push(kind);
            out.groups.push(group);
            out.hops.push(hops);
        }
    }
    out.edges.reserve(b.edges.len() * 2);
    for (s, t) in b.edges {
        let (s, t) = (map[s as usize], map[t as usize]);
        if s != u32::MAX && t != u32::MAX {
            out.edges.push(s);
            out.edges.push(t);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::Vault;
    use std::fs;

    fn vault(files: &[(&str, &[u8])]) -> (tempfile::TempDir, Index) {
        let d = tempfile::tempdir().unwrap();
        for (p, s) in files {
            let f = d.path().join(p);
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, s).unwrap();
        }
        let idx = Index::build(Vault::open(d.path()).unwrap()).unwrap();
        (d, idx)
    }

    fn sample() -> (tempfile::TempDir, Index) {
        vault(&[
            (
                "A.md",
                b"# A\n[[B]] [[C]] [[Nowhere]] ![[pic.png]] #proj/web\n",
            ),
            ("B.md", b"---\nstatut: fini\n---\n[[A]] [[B]] #proj\n"),
            ("C.md", b"[[D]]\n"),
            ("Dir/D.md", b"rien\n"),
            ("Lone.md", b"seul\n"),
            ("pic.png", b"\x89PNG"),
            ("unused.pdf", b"%PDF"),
        ])
    }

    #[test]
    fn global_graph_has_notes_and_links_only_by_default() {
        let (_d, idx) = sample();
        let g = build(&idx, &GraphOptions::default()).unwrap();
        assert_eq!(g.ids, ["A.md", "B.md", "C.md", "Dir/D.md", "Lone.md"]);
        assert!(g.kinds.iter().all(|k| *k == NodeKind::Note as u8));
        assert_eq!(
            g.edge_ids(),
            [
                ("A.md", "B.md"),
                ("A.md", "C.md"),
                ("B.md", "A.md"),
                ("C.md", "Dir/D.md")
            ]
        );
        assert_eq!(g.groups, [-1; 5]);
        assert_eq!(g.hops, [0; 5]);
    }

    #[test]
    fn options_add_attachments_unresolved_links_and_tags() {
        let (_d, idx) = sample();
        let opts = GraphOptions {
            attachments: true,
            unresolved: true,
            tags: true,
            orphans: false,
            ..GraphOptions::default()
        };
        let g = build(&idx, &opts).unwrap();
        let has = |a: &str, b: &str| g.edge_ids().contains(&(a, b));
        assert!(has("A.md", "pic.png"));
        assert!(has("A.md", "Nowhere"));
        assert!(has("A.md", "#proj/web"));
        assert!(has("#proj/web", "#proj"));
        assert!(has("B.md", "#proj"));
        // Orphans are hidden: the unused PDF and the lonely note.
        assert!(!g.ids.contains(&"unused.pdf".to_string()));
        assert!(!g.ids.contains(&"Lone.md".to_string()));
        let kind = |id: &str| g.kinds[g.ids.iter().position(|x| x == id).unwrap()];
        assert_eq!(kind("pic.png"), NodeKind::Attachment as u8);
        assert_eq!(kind("Nowhere"), NodeKind::Unresolved as u8);
        assert_eq!(kind("#proj"), NodeKind::Tag as u8);
        // Every edge index is in range.
        assert!(g.edges.iter().all(|e| (*e as usize) < g.len()));
    }

    #[test]
    fn filter_uses_the_search_syntax() {
        let (_d, idx) = sample();
        let opts = GraphOptions {
            filter: "-path:Dir".into(),
            attachments: true,
            ..GraphOptions::default()
        };
        let g = build(&idx, &opts).unwrap();
        assert_eq!(g.ids, ["A.md", "B.md", "C.md", "Lone.md", "pic.png"]);
        assert!(!g.edge_ids().iter().any(|(_, t)| *t == "Dir/D.md"));
        let bad = GraphOptions {
            filter: "\"open".into(),
            ..GraphOptions::default()
        };
        assert!(build(&idx, &bad).is_err());
    }

    #[test]
    fn groups_colour_the_first_matching_rule_and_report_errors() {
        let (_d, idx) = sample();
        let opts = GraphOptions {
            groups: vec![
                GroupRule {
                    query: "[statut:fini]".into(),
                    color: "#f00".into(),
                },
                GroupRule {
                    query: "\"broken".into(),
                    color: "#0f0".into(),
                },
                GroupRule {
                    query: "tag:proj".into(),
                    color: "#00f".into(),
                },
            ],
            ..GraphOptions::default()
        };
        let g = build(&idx, &opts).unwrap();
        assert_eq!(g.groups, [2, 0, -1, -1, -1]);
        assert_eq!(g.group_errors.len(), 1);
        assert_eq!(g.group_errors[0].0, 1);
    }

    #[test]
    fn local_graph_follows_links_to_the_chosen_depth_and_direction() {
        let (_d, idx) = sample();
        let local = |depth, incoming, outgoing| GraphOptions {
            local: Some(LocalOptions {
                path: "C.md".into(),
                depth,
                incoming,
                outgoing,
            }),
            ..GraphOptions::default()
        };
        let g = build(&idx, &local(1, true, true)).unwrap();
        assert_eq!(g.ids, ["A.md", "C.md", "Dir/D.md"]);
        assert_eq!(g.hops, [1, 0, 1]);
        let g = build(&idx, &local(2, true, true)).unwrap();
        assert_eq!(g.ids, ["A.md", "B.md", "C.md", "Dir/D.md"]);
        assert_eq!(g.hops, [1, 2, 0, 1]);
        let g = build(&idx, &local(3, false, true)).unwrap();
        assert_eq!(g.ids, ["C.md", "Dir/D.md"]);
        let g = build(&idx, &local(3, true, false)).unwrap();
        assert_eq!(g.ids, ["A.md", "B.md", "C.md"]);
        // An unknown centre gives an empty graph rather than an error.
        let mut o = local(1, true, true);
        o.local.as_mut().unwrap().path = "Missing.md".into();
        assert!(build(&idx, &o).unwrap().is_empty());
    }

    #[test]
    fn options_read_from_partial_json() {
        let o: GraphOptions =
            serde_json::from_str(r#"{"tags":true,"local":{"path":"A.md"}}"#).unwrap();
        assert!(o.tags && o.orphans);
        let l = o.local.unwrap();
        assert_eq!((l.depth, l.incoming, l.outgoing), (1, true, true));
    }
}
