//! Tessella core engine.
#![forbid(unsafe_code)]

pub mod bitset;
pub mod error;
pub mod index;
pub mod normalize;
pub mod parse;
pub mod props;
pub mod query;
pub mod textindex;
pub mod vault;

pub use error::Error;
