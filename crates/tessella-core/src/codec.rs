//! Minimal binary encoding for the on-disk index cache (no external format
//! dependency, versioned by the cache header).

use crate::Error;

#[derive(Default)]
pub struct Writer {
    pub buf: Vec<u8>,
}

impl Writer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn u8(&mut self, v: u8) {
        self.buf.push(v);
    }

    /// LEB128 unsigned integer.
    pub fn uv(&mut self, mut v: u64) {
        loop {
            let b = (v & 0x7f) as u8;
            v >>= 7;
            if v == 0 {
                self.buf.push(b);
                return;
            }
            self.buf.push(b | 0x80);
        }
    }

    pub fn u32(&mut self, v: u32) {
        self.uv(v as u64);
    }

    pub fn usize(&mut self, v: usize) {
        self.uv(v as u64);
    }

    /// Zig-zag signed integer.
    pub fn iv(&mut self, v: i64) {
        self.uv(((v << 1) ^ (v >> 63)) as u64);
    }

    pub fn f64(&mut self, v: f64) {
        self.buf.extend_from_slice(&v.to_bits().to_le_bytes());
    }

    pub fn bytes(&mut self, b: &[u8]) {
        self.usize(b.len());
        self.buf.extend_from_slice(b);
    }

    pub fn str(&mut self, s: &str) {
        self.bytes(s.as_bytes());
    }

    pub fn raw(&mut self, b: &[u8]) {
        self.buf.extend_from_slice(b);
    }
}

pub struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

fn corrupt() -> Error {
    Error::Other("index cache is corrupt".into())
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Reader { data, pos: 0 }
    }

    pub fn at_end(&self) -> bool {
        self.pos >= self.data.len()
    }

    pub fn u8(&mut self) -> Result<u8, Error> {
        let b = *self.data.get(self.pos).ok_or_else(corrupt)?;
        self.pos += 1;
        Ok(b)
    }

    pub fn uv(&mut self) -> Result<u64, Error> {
        let mut v = 0u64;
        let mut shift = 0;
        loop {
            let b = self.u8()?;
            if shift >= 64 {
                return Err(corrupt());
            }
            v |= ((b & 0x7f) as u64) << shift;
            if b & 0x80 == 0 {
                return Ok(v);
            }
            shift += 7;
        }
    }

    pub fn u32(&mut self) -> Result<u32, Error> {
        u32::try_from(self.uv()?).map_err(|_| corrupt())
    }

    pub fn usize(&mut self) -> Result<usize, Error> {
        usize::try_from(self.uv()?).map_err(|_| corrupt())
    }

    /// A length that must fit in the remaining data (guards huge allocations).
    pub fn len(&mut self, min_item_bytes: usize) -> Result<usize, Error> {
        let n = self.usize()?;
        if n.saturating_mul(min_item_bytes.max(1)) > self.data.len() - self.pos {
            return Err(corrupt());
        }
        Ok(n)
    }

    pub fn iv(&mut self) -> Result<i64, Error> {
        let u = self.uv()?;
        Ok(((u >> 1) as i64) ^ -((u & 1) as i64))
    }

    pub fn f64(&mut self) -> Result<f64, Error> {
        let b = self.raw(8)?;
        Ok(f64::from_bits(u64::from_le_bytes(
            b.try_into().map_err(|_| corrupt())?,
        )))
    }

    pub fn raw(&mut self, n: usize) -> Result<&'a [u8], Error> {
        let end = self.pos.checked_add(n).ok_or_else(corrupt)?;
        let s = self.data.get(self.pos..end).ok_or_else(corrupt)?;
        self.pos = end;
        Ok(s)
    }

    pub fn bytes(&mut self) -> Result<&'a [u8], Error> {
        let n = self.usize()?;
        self.raw(n)
    }

    pub fn str(&mut self) -> Result<&'a str, Error> {
        std::str::from_utf8(self.bytes()?).map_err(|_| corrupt())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip() {
        let mut w = Writer::new();
        w.u8(7);
        w.uv(u64::MAX);
        w.u32(300);
        w.iv(-5);
        w.iv(i64::MIN);
        w.f64(-1.5);
        w.str("héllo");
        w.raw(&[1, 2]);
        let mut r = Reader::new(&w.buf);
        assert_eq!(r.u8().unwrap(), 7);
        assert_eq!(r.uv().unwrap(), u64::MAX);
        assert_eq!(r.u32().unwrap(), 300);
        assert_eq!(r.iv().unwrap(), -5);
        assert_eq!(r.iv().unwrap(), i64::MIN);
        assert_eq!(r.f64().unwrap(), -1.5);
        assert_eq!(r.str().unwrap(), "héllo");
        assert_eq!(r.raw(2).unwrap(), &[1, 2]);
        assert!(r.at_end());
        assert!(r.u8().is_err());
    }

    #[test]
    fn rejects_garbage() {
        let mut r = Reader::new(&[0xff; 20]);
        assert!(r.uv().is_err());
        let mut w = Writer::new();
        w.usize(1 << 40);
        let mut r = Reader::new(&w.buf);
        assert!(r.len(1).is_err());
        let mut r = Reader::new(&[5, b'a']);
        assert!(r.str().is_err());
        let mut r = Reader::new(&[2, 0xff, 0xfe]);
        assert!(r.str().is_err());
    }
}
