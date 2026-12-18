//! Tessella core engine.
#![forbid(unsafe_code)]

pub mod attach;
pub mod bases;
pub mod bitset;
pub mod cache;
pub mod codec;
pub mod dirs;
pub mod error;
pub mod facets;
pub mod fuzzy;
pub mod git;
pub mod graph;
pub mod guess;
pub mod history;
pub mod index;
pub mod intern;
pub mod merge;
pub mod normalize;
pub mod obsidian;
pub mod parse;
pub mod periodic;
pub mod propedit;
pub mod props;
pub mod publish;
pub mod query;
pub mod recovery;
pub mod refactor;
pub mod render;
pub mod template;
pub mod textindex;
pub mod tql;
pub mod vault;
pub mod views;
pub mod watch;

pub use error::Error;
