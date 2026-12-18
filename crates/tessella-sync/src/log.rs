//! An append-only file of sealed entries, used by servers and devices alike.
//!
//! Record: `T`, 16-byte id, u32 length, sealed bytes, 16-byte blake3 checksum
//! of the id, length and bytes. An entry is stored once; its position (from 1)
//! is its sequence number in this log, until the log is compacted: then a
//! side file (`<log>.seq`) keeps the sequence numbers of the records kept, so
//! that cursors held by other devices stay valid.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::os::unix::fs::FileExt;
use std::path::{Path, PathBuf};

use crate::entry::EntryId;
use crate::Error;

const MAGIC: u8 = b'T';
const HEAD: u64 = 1 + 16 + 4;
const TAIL: u64 = 16;
/// Largest sealed entry accepted.
pub const MAX_BLOB: u32 = 600 * 1024 * 1024;

#[derive(Debug, Clone, Copy)]
struct Rec {
    id: EntryId,
    offset: u64,
    len: u32,
    seq: u64,
}

const SEQ_MAGIC: &[u8; 8] = b"TSEQv1\0\0";

pub struct Log {
    path: PathBuf,
    file: File,
    end: u64,
    recs: Vec<Rec>,
    by_id: HashMap<EntryId, u64>,
    /// Bytes cut from a torn last record when the log was opened.
    pub repaired: u64,
}

impl Log {
    /// Open or create a log. A last record cut short by a crash is removed;
    /// damage anywhere else is an error, and nothing is removed.
    pub fn open(path: &Path) -> Result<Log, Error> {
        let mut file = OpenOptions::new()
            .read(true)
            .append(true)
            .create(true)
            .open(path)?;
        let size = file.metadata()?.len();
        let mut recs = Vec::new();
        let mut by_id = HashMap::new();
        let mut r = BufReader::with_capacity(1 << 20, &file);
        let mut pos = 0u64;
        let mut good = 0u64;
        let mut head = [0u8; HEAD as usize];
        let mut buf = Vec::new();
        while pos < size {
            if size - pos < HEAD + TAIL || r.read_exact(&mut head).is_err() {
                break;
            }
            let len = u32::from_le_bytes(head[17..21].try_into().unwrap());
            let end = pos + HEAD + len as u64 + TAIL;
            if head[0] != MAGIC || len > MAX_BLOB {
                return damaged(path, pos);
            }
            if end > size {
                break;
            }
            buf.resize(len as usize + TAIL as usize, 0);
            r.read_exact(&mut buf)?;
            let (blob, sum) = buf.split_at(len as usize);
            if checksum(&head[1..], blob) != sum {
                if end == size {
                    break;
                }
                return damaged(path, pos);
            }
            let mut id = [0u8; 16];
            id.copy_from_slice(&head[1..17]);
            if let std::collections::hash_map::Entry::Vacant(v) = by_id.entry(id) {
                v.insert(recs.len() as u64 + 1);
                recs.push(Rec {
                    id,
                    offset: pos + HEAD,
                    len,
                    seq: recs.len() as u64 + 1,
                });
            }
            pos = end;
            good = end;
        }
        drop(r);
        let repaired = size - good;
        if repaired > 0 {
            file.set_len(good)?;
            file.sync_all()?;
        }
        file.seek(SeekFrom::End(0))?;
        if let Some(seqs) = read_seqs(&seq_path(path), &recs) {
            let mut last = 0;
            for (i, r) in recs.iter_mut().enumerate() {
                r.seq = match seqs.get(i) {
                    Some(s) => *s,
                    None => last + 1,
                };
                last = r.seq;
            }
            by_id = recs.iter().map(|r| (r.id, r.seq)).collect();
        }
        Ok(Log {
            path: path.to_path_buf(),
            file,
            end: good,
            recs,
            by_id,
            repaired,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Sequence number of the last entry (the number of entries, unless the
    /// log was compacted).
    pub fn len(&self) -> u64 {
        self.recs.last().map(|r| r.seq).unwrap_or(0)
    }

    /// Number of entries held.
    pub fn count(&self) -> u64 {
        self.recs.len() as u64
    }

    pub fn is_empty(&self) -> bool {
        self.recs.is_empty()
    }

    pub fn bytes(&self) -> u64 {
        self.end
    }

    pub fn contains(&self, id: &EntryId) -> bool {
        self.by_id.contains_key(id)
    }

    pub fn seq_of(&self, id: &EntryId) -> Option<u64> {
        self.by_id.get(id).copied()
    }

    /// Store entries not already here, durably, and return how many were new.
    /// Either all new entries are stored or none are.
    pub fn append<'a>(
        &mut self,
        items: impl IntoIterator<Item = (EntryId, &'a [u8])>,
    ) -> Result<usize, Error> {
        let start = self.end;
        let mut added: Vec<Rec> = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for (id, blob) in items {
            if self.by_id.contains_key(&id) || !seen.insert(id) {
                continue;
            }
            if blob.len() > MAX_BLOB as usize {
                return Err(Error::TooLarge);
            }
            let len = blob.len() as u32;
            let mut head = [0u8; HEAD as usize];
            head[0] = MAGIC;
            head[1..17].copy_from_slice(&id);
            head[17..21].copy_from_slice(&len.to_le_bytes());
            let offset = start + out.len() as u64 + HEAD;
            out.extend_from_slice(&head);
            out.extend_from_slice(blob);
            out.extend_from_slice(&checksum(&head[1..], blob));
            let seq = added.last().map(|r: &Rec| r.seq).unwrap_or(self.len()) + 1;
            added.push(Rec {
                id,
                offset,
                len,
                seq,
            });
        }
        if added.is_empty() {
            return Ok(0);
        }
        let res = self
            .file
            .write_all(&out)
            .and_then(|_| self.file.sync_data());
        if let Err(e) = res {
            let _ = self.file.set_len(start);
            return Err(e.into());
        }
        self.end = start + out.len() as u64;
        for r in &added {
            self.recs.push(*r);
            self.by_id.insert(r.id, r.seq);
        }
        Ok(added.len())
    }

    fn rec(&self, seq: u64) -> Option<&Rec> {
        let i = self.recs.partition_point(|r| r.seq < seq);
        self.recs.get(i).filter(|r| r.seq == seq)
    }

    /// The entry at a sequence number (from 1).
    pub fn get(&self, seq: u64) -> Result<(EntryId, Vec<u8>), Error> {
        let r = self.rec(seq).ok_or(Error::NotFound)?;
        let mut blob = vec![0u8; r.len as usize];
        self.file.read_exact_at(&mut blob, r.offset)?;
        Ok((r.id, blob))
    }

    pub fn id_at(&self, seq: u64) -> Option<EntryId> {
        self.rec(seq).map(|r| r.id)
    }

    /// Keep only the entries `keep` says yes to, with their sequence numbers.
    /// The new log is written beside the old one and moved over it; a crash
    /// leaves one of the two whole. Returns the number of entries removed.
    pub fn compact(&mut self, keep: impl Fn(&EntryId) -> bool) -> Result<usize, Error> {
        let mut kept: Vec<Rec> = self.recs.iter().filter(|r| keep(&r.id)).copied().collect();
        // The last record always stays: it carries the number new entries
        // follow.
        if let Some(last) = self.recs.last() {
            if kept.last().map(|r| r.seq) != Some(last.seq) {
                kept.push(*last);
            }
        }
        let removed = self.recs.len() - kept.len();
        if removed == 0 {
            return Ok(0);
        }
        let tmp = self.path.with_extension("log.compacting");
        let tmp_seq = self.path.with_extension("seq.compacting");
        let mut out = std::io::BufWriter::with_capacity(1 << 20, File::create(&tmp)?);
        let mut new_recs = Vec::with_capacity(kept.len());
        let mut pos = 0u64;
        let mut blob = Vec::new();
        for r in &kept {
            blob.resize(r.len as usize, 0);
            self.file.read_exact_at(&mut blob, r.offset)?;
            let mut head = [0u8; HEAD as usize];
            head[0] = MAGIC;
            head[1..17].copy_from_slice(&r.id);
            head[17..21].copy_from_slice(&r.len.to_le_bytes());
            out.write_all(&head)?;
            out.write_all(&blob)?;
            out.write_all(&checksum(&head[1..], &blob))?;
            new_recs.push(Rec {
                offset: pos + HEAD,
                ..*r
            });
            pos += HEAD + r.len as u64 + TAIL;
        }
        let file = out.into_inner().map_err(|e| e.into_error())?;
        file.sync_all()?;
        let mut side = Vec::with_capacity(40 + 8 * new_recs.len());
        side.extend_from_slice(SEQ_MAGIC);
        side.extend_from_slice(&pos.to_le_bytes());
        side.extend_from_slice(&new_recs.last().map(|r| r.id).unwrap_or_default());
        side.extend_from_slice(&(new_recs.len() as u64).to_le_bytes());
        for r in &new_recs {
            side.extend_from_slice(&r.seq.to_le_bytes());
        }
        let mut f = File::create(&tmp_seq)?;
        f.write_all(&side)?;
        f.sync_all()?;
        // The side file first: with the old log it does not match (it names
        // the new log's last record and length) and is ignored, so a crash in
        // between leaves the old log with its own numbering.
        std::fs::rename(&tmp_seq, seq_path(&self.path))?;
        std::fs::rename(&tmp, &self.path)?;
        if let Some(dir) = self.path.parent() {
            File::open(dir)?.sync_all()?;
        }
        let mut file = OpenOptions::new()
            .read(true)
            .append(true)
            .open(&self.path)?;
        file.seek(SeekFrom::End(0))?;
        self.file = file;
        self.end = pos;
        self.by_id = new_recs.iter().map(|r| (r.id, r.seq)).collect();
        self.recs = new_recs;
        Ok(removed)
    }

    /// Entries after `after`, up to about `max_bytes` (at least one).
    pub fn read_after(
        &self,
        after: u64,
        max_bytes: u64,
    ) -> Result<Vec<(u64, EntryId, Vec<u8>)>, Error> {
        let mut out = Vec::new();
        let mut total = 0u64;
        // Numbers that compaction removed are skipped.
        let from = self.recs.partition_point(|r| r.seq <= after);
        for r in &self.recs[from..] {
            let mut blob = vec![0u8; r.len as usize];
            self.file.read_exact_at(&mut blob, r.offset)?;
            total += blob.len() as u64;
            out.push((r.seq, r.id, blob));
            if total >= max_bytes {
                break;
            }
        }
        Ok(out)
    }
}

fn seq_path(log: &Path) -> PathBuf {
    log.with_extension("seq")
}

/// The sequence numbers kept by the last compaction, if the side file matches
/// this log (the same length of compacted records, ending with the same id).
fn read_seqs(path: &Path, recs: &[Rec]) -> Option<Vec<u64>> {
    let b = std::fs::read(path).ok()?;
    if b.len() < 48 || &b[..8] != SEQ_MAGIC {
        return None;
    }
    let u = |at: usize| u64::from_le_bytes(b[at..at + 8].try_into().unwrap());
    let bytes = u(8);
    let last_id: EntryId = b[16..32].try_into().unwrap();
    let n = u(32) as usize;
    if n == 0 || b.len() != 40 + 8 * n || n > recs.len() {
        return None;
    }
    let seqs: Vec<u64> = (0..n).map(|i| u(40 + 8 * i)).collect();
    let r = &recs[n - 1];
    if r.id != last_id || r.offset + r.len as u64 + TAIL != bytes {
        return None;
    }
    if seqs.windows(2).any(|w| w[0] >= w[1]) {
        return None;
    }
    Some(seqs)
}

fn checksum(head: &[u8], blob: &[u8]) -> [u8; 16] {
    let mut h = blake3::Hasher::new();
    h.update(head);
    h.update(blob);
    let mut out = [0u8; 16];
    out.copy_from_slice(&h.finalize().as_bytes()[..16]);
    out
}

fn damaged(path: &Path, pos: u64) -> Result<Log, Error> {
    Err(Error::Damaged(format!(
        "{} is damaged at byte {pos}; it was left as it is",
        path.display()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> EntryId {
        [n; 16]
    }

    #[test]
    fn append_dedup_read_and_reopen() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("entries.log");
        let mut log = Log::open(&p).unwrap();
        assert!(log.is_empty());
        let n = log
            .append([
                (id(1), &b"one"[..]),
                (id(2), &b"two"[..]),
                (id(1), &b"dup"[..]),
            ])
            .unwrap();
        assert_eq!(n, 2);
        assert_eq!(log.append([(id(2), &b"again"[..])]).unwrap(), 0);
        assert_eq!(log.len(), 2);
        assert_eq!(log.get(2).unwrap(), (id(2), b"two".to_vec()));
        assert!(log.get(0).is_err());
        assert!(log.get(3).is_err());
        assert_eq!(log.seq_of(&id(1)), Some(1));
        assert_eq!(log.id_at(2), Some(id(2)));
        let all = log.read_after(0, 1).unwrap();
        assert_eq!(all.len(), 1);
        let all = log.read_after(0, 1 << 20).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(log.read_after(2, 10).unwrap().len(), 0);
        let bytes = log.bytes();
        drop(log);
        let log = Log::open(&p).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!(log.bytes(), bytes);
        assert_eq!(log.repaired, 0);
        assert!(log.contains(&id(1)));
        assert_eq!(log.path(), p);
    }

    #[test]
    fn a_torn_last_record_is_removed_and_the_rest_kept() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("entries.log");
        let mut log = Log::open(&p).unwrap();
        log.append([(id(1), &b"one"[..])]).unwrap();
        log.append([(id(2), &b"two two two"[..])]).unwrap();
        let full = log.bytes();
        drop(log);
        for cut in [1u64, 5, 20, 30] {
            let f = OpenOptions::new().write(true).open(&p).unwrap();
            f.set_len(full - cut).unwrap();
            drop(f);
            let mut log = Log::open(&p).unwrap();
            assert_eq!(log.len(), 1, "cut {cut}");
            assert!(log.repaired > 0);
            log.append([(id(2), &b"two two two"[..])]).unwrap();
            assert_eq!(log.bytes(), full);
        }
        // A bad checksum on the last record is a torn write too.
        let f = OpenOptions::new().write(true).open(&p).unwrap();
        f.write_all_at(b"X", full - 3).unwrap();
        drop(f);
        assert_eq!(Log::open(&p).unwrap().len(), 1);
    }

    #[test]
    fn compaction_keeps_sequence_numbers_and_survives_reopening() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("entries.log");
        let mut log = Log::open(&p).unwrap();
        for n in 1..=6u8 {
            log.append([(id(n), &[n; 10][..])]).unwrap();
        }
        let before = log.bytes();
        assert_eq!(log.compact(|i| i[0] % 2 == 0).unwrap(), 3);
        assert!(log.bytes() < before);
        assert_eq!((log.len(), log.count()), (6, 3));
        assert!(log.get(1).is_err());
        assert_eq!(log.get(4).unwrap(), (id(4), vec![4; 10]));
        assert_eq!(log.seq_of(&id(6)), Some(6));
        let after: Vec<u64> = log
            .read_after(2, 1 << 20)
            .unwrap()
            .iter()
            .map(|e| e.0)
            .collect();
        assert_eq!(after, vec![4, 6]);
        // New entries go on after the last number, before and after reopening.
        log.append([(id(7), &b"seven"[..])]).unwrap();
        assert_eq!(log.seq_of(&id(7)), Some(7));
        drop(log);
        let mut log = Log::open(&p).unwrap();
        assert_eq!((log.len(), log.count()), (7, 4));
        assert_eq!(log.get(6).unwrap().0, id(6));
        log.append([(id(8), &b"eight"[..])]).unwrap();
        assert_eq!(log.seq_of(&id(8)), Some(8));
        // A second compaction keeps the numbers again; the last entry stays.
        assert_eq!(log.compact(|_| false).unwrap(), 4);
        drop(log);
        let log = Log::open(&p).unwrap();
        assert_eq!((log.len(), log.count()), (8, 1));
        assert_eq!(log.get(8).unwrap().0, id(8));
    }

    #[test]
    fn a_side_file_that_does_not_match_the_log_is_ignored() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("entries.log");
        let mut log = Log::open(&p).unwrap();
        for n in 1..=4u8 {
            log.append([(id(n), &[n; 10][..])]).unwrap();
        }
        let old = std::fs::read(&p).unwrap();
        log.compact(|i| i[0] > 2).unwrap();
        drop(log);
        // A crash between the two renames: the new side file, the old log.
        std::fs::write(&p, &old).unwrap();
        let log = Log::open(&p).unwrap();
        assert_eq!((log.len(), log.count()), (4, 4));
        assert_eq!(log.get(1).unwrap().0, id(1));
    }

    #[test]
    fn damage_in_the_middle_is_reported_and_left_alone() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("entries.log");
        let mut log = Log::open(&p).unwrap();
        log.append([(id(1), &b"one"[..]), (id(2), &b"two"[..])])
            .unwrap();
        drop(log);
        let before = std::fs::read(&p).unwrap();
        let f = OpenOptions::new().write(true).open(&p).unwrap();
        f.write_all_at(b"Q", HEAD + 1).unwrap();
        drop(f);
        assert!(matches!(Log::open(&p), Err(Error::Damaged(_))));
        assert_eq!(std::fs::read(&p).unwrap().len(), before.len());
        let f = OpenOptions::new().write(true).open(&p).unwrap();
        f.write_all_at(b"Z", 0).unwrap();
        drop(f);
        assert!(matches!(Log::open(&p), Err(Error::Damaged(_))));
    }
}
