//! Small GUI preferences remembered across runs, stored as JSON next to the overlay data
//! (`<data dir>/rexedit/gui-state.json`).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct GuiState {
    /// Folder of the most recently opened binary; the Open dialog starts here.
    pub last_open_dir: Option<PathBuf>,
    /// The most recently opened binary (preselected by the zenity dialog).
    pub last_open_file: Option<PathBuf>,
}

impl GuiState {
    pub fn default_path() -> PathBuf {
        rex_core::rexedit_data_dir("").join("gui-state.json")
    }

    /// Reads the state, falling back to defaults if the file is missing or unreadable.
    pub fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// Writes the state atomically (temporary file, then rename).
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        std::fs::rename(&tmp, path)
    }

    /// The remembered Open folder, if it still exists.
    pub fn open_dir(&self) -> Option<&Path> {
        self.last_open_dir.as_deref().filter(|d| d.is_dir())
    }

    /// Path to hand zenity as `--filename` so its dialog opens inside the remembered
    /// folder: the last opened file (preselected if it still exists; zenity still opens the
    /// folder if it was deleted). `None` if the folder itself is gone.
    pub fn open_dialog_file_hint(&self) -> Option<PathBuf> {
        let dir = self.open_dir()?;
        match &self.last_open_file {
            Some(file) if file.parent() == Some(dir) => Some(file.clone()),
            _ => Some(dir.join("")),
        }
    }

    /// Records an opened file and its folder. Returns true if anything changed.
    pub fn record_open(&mut self, file: &Path) -> bool {
        let Ok(file) = std::fs::canonicalize(file) else {
            return false;
        };
        let dir = file.parent().map(Path::to_path_buf);
        let changed = dir != self.last_open_dir || Some(&file) != self.last_open_file.as_ref();
        self.last_open_dir = dir;
        self.last_open_file = Some(file);
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rex-guistate-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn records_the_folder_of_opened_files_and_round_trips() {
        let dir = temp_dir("roundtrip");
        std::fs::create_dir_all(dir.join("bins")).unwrap();
        let file = dir.join("bins/fw.bin");
        std::fs::write(&file, b"x").unwrap();

        let mut state = GuiState::default();
        assert!(state.record_open(&file));
        assert!(!state.record_open(&file), "same file is not a change");
        let expected = std::fs::canonicalize(dir.join("bins")).unwrap();
        assert_eq!(state.open_dir(), Some(expected.as_path()));
        assert_eq!(state.open_dialog_file_hint(), Some(expected.join("fw.bin")));
        std::fs::write(dir.join("bins/other.bin"), b"y").unwrap();
        assert!(state.record_open(&dir.join("bins/other.bin")), "new file, same folder");
        assert_eq!(state.open_dialog_file_hint(), Some(expected.join("other.bin")));

        let path = dir.join("state/gui-state.json");
        state.save(&path).unwrap();
        assert_eq!(GuiState::load(&path), state);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_or_corrupt_state_falls_back_to_defaults() {
        let dir = temp_dir("corrupt");
        assert_eq!(GuiState::load(&dir.join("nope.json")), GuiState::default());
        std::fs::write(dir.join("bad.json"), b"{not json").unwrap();
        assert_eq!(GuiState::load(&dir.join("bad.json")), GuiState::default());
        // A remembered folder that was deleted is ignored.
        let gone = GuiState {
            last_open_dir: Some(dir.join("deleted")),
            last_open_file: Some(dir.join("deleted/a.bin")),
        };
        assert_eq!(gone.open_dir(), None);
        assert_eq!(gone.open_dialog_file_hint(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
