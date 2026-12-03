//! Configuration DevPilot : schéma TOML versionné des projets, chemins de
//! stockage Windows et détection automatique d'un projet existant.

pub mod detect;
pub mod paths;
pub mod project;

pub use detect::{detect_project, Detection};
pub use paths::AppPaths;
pub use project::*;
