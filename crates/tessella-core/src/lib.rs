//! Tessella core engine.
#![forbid(unsafe_code)]

pub mod bitset;
pub mod cache;
pub mod codec;
pub mod error;
pub mod facets;
pub mod index;
pub mod intern;
pub mod normalize;
pub mod parse;
pub mod props;
pub mod query;
pub mod textindex;
pub mod vault;

pub use error::Error;
