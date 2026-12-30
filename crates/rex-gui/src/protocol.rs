//! Per-tab protocol selection and lazy background parsing. User overlays are
//! managed independently by Document and never contain these derived fields.
use std::{
    fs::File,
    io::Read,
    path::Path,
    sync::{
        Arc,
        mpsc::{self, Receiver, TryRecvError},
    },
    thread,
};

use rex_core::{
    ByteBuffer,
    protocol::{self, Builtin, Report},
};

#[derive(Clone, PartialEq)]
enum Source {
    Auto,
    Builtin(Builtin),
    Custom(String, Arc<str>),
}

pub struct ProtocolState {
    enabled: bool,
    source: Source,
    revision: Option<u64>,
    worker: Option<Receiver<Result<Report, String>>>,
    report: Report,
    label: String,
}

impl Default for ProtocolState {
    fn default() -> Self {
        Self {
            enabled: true,
            source: Source::Auto,
            revision: None,
            worker: None,
            report: Report::default(),
            label: String::new(),
        }
    }
}

impl ProtocolState {
    fn invalidate(&mut self) {
        self.revision = None;
        self.report = Report::default();
        self.label.clear();
    }

    pub fn load(&mut self, path: &Path) -> Result<(), String> {
        let mut schema = String::new();
        File::open(path)
            .and_then(|f| {
                f.take(protocol::MAX_SCHEMA_BYTES as u64 + 1)
                    .read_to_string(&mut schema)
            })
            .map_err(|e| format!("Could not load {}: {e}", path.display()))?;
        if schema.len() > protocol::MAX_SCHEMA_BYTES {
            return Err("Kaitai schema exceeds 256 KiB".into());
        }
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        self.source = Source::Custom(name, schema.into());
        self.enabled = true;
        self.invalidate();
        Ok(())
    }

    /// Returns true if the host should open a file dialog.
    pub fn menu(&mut self, ui: &mut egui::Ui) -> bool {
        if ui
            .checkbox(&mut self.enabled, "Highlight protocol fields")
            .changed()
        {
            self.invalidate();
        }
        ui.separator();
        let mut changed = ui
            .radio_value(&mut self.source, Source::Auto, "Auto-detect")
            .changed();
        for &builtin in protocol::BUILTINS {
            changed |= ui
                .radio_value(&mut self.source, Source::Builtin(builtin), builtin.name)
                .changed();
        }
        if changed {
            self.enabled = true;
            self.invalidate();
        }
        ui.separator();
        if let Source::Custom(name, _) = &self.source {
            ui.label(format!("Schema: {name}"));
        }
        if let Some(msg) = &self.report.warning {
            ui.label(egui::RichText::new(msg).color(ui.visuals().warn_fg_color));
        } else if self.enabled && self.source == Source::Auto && self.revision.is_some() {
            ui.weak(if self.label.is_empty() {
                "No protocol detected"
            } else {
                &self.label
            });
        }
        ui.button("Load Kaitai schema (.ksy)…").clicked()
    }

    /// Coalesce edits while parsing. Discard any result that no longer
    /// corresponds to the selected schema and current document revision.
    pub fn poll(&mut self, buffer: &ByteBuffer) -> bool {
        let revision = Some(buffer.revision());
        if let Some(worker) = &self.worker {
            let result = match worker.try_recv() {
                Err(TryRecvError::Empty) => return true,
                Err(TryRecvError::Disconnected) => Err("Protocol worker stopped".into()),
                Ok(result) => result,
            };
            self.worker = None;
            if self.revision == revision {
                match result {
                    Ok(report) => self.report = report,
                    Err(e) => self.report.warning = Some(e),
                }
            }
        }
        if !self.enabled || self.revision == revision {
            return false;
        }
        self.invalidate();
        self.revision = revision;
        let (schema, entry) = match &self.source {
            Source::Custom(name, schema) => {
                self.label = name.clone();
                (schema.clone(), None)
            }
            source => {
                let builtin = if let Source::Builtin(b) = source {
                    *b
                } else if let Some(b) = protocol::detect(buffer) {
                    b
                } else {
                    return false;
                };
                self.label = builtin.name.into();
                (Arc::from(builtin.schema), builtin.entry)
            }
        };
        let snapshot = buffer.clone();
        let (tx, rx) = mpsc::channel();
        match thread::Builder::new()
            .name("kaitai".into())
            .stack_size(8 * 1024 * 1024)
            .spawn(move || {
                let result = protocol::parse(&snapshot, &schema, entry);
                let _ = tx.send(result);
            }) {
            Ok(_) => self.worker = Some(rx),
            Err(e) => self.report.warning = Some(e.to_string()),
        }
        self.worker.is_some()
    }

    pub fn visible(&self, buffer: &ByteBuffer) -> Option<(&str, &Report)> {
        (self.enabled && self.revision == Some(buffer.revision()) && !self.label.is_empty())
            .then_some((&self.label, &self.report))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{Harness, find_text};
    use rex_core::Document;

    fn finish(state: &mut ProtocolState, buffer: &ByteBuffer) {
        let start = std::time::Instant::now();
        while state.poll(buffer) {
            assert!(start.elapsed().as_secs() < 5);
            thread::sleep(std::time::Duration::from_millis(1));
        }
    }

    #[test]
    fn menu_selects_manual_protocol_and_toggles_independently() {
        let mut state = ProtocolState::default();
        let bytes = ByteBuffer::from_bytes([0, 53, 0, 25, 0, 9, 0, 0, 1]);
        assert!(!state.poll(&bytes));
        assert!(state.visible(&bytes).is_none());
        let mut h = Harness::new(320.0, 500.0);
        for (label, enabled) in [
            ("UDP", true),
            ("Highlight protocol fields", false),
            ("Highlight protocol fields", true),
        ] {
            let mut draw = |h: &mut Harness| {
                h.frame(|ui| {
                    state.menu(ui);
                })
            };
            let pos = find_text(&draw(&mut h), label).unwrap().center();
            h.press(pos);
            draw(&mut h);
            h.release(pos);
            draw(&mut h);
            finish(&mut state, &bytes);
            assert_eq!(state.visible(&bytes).is_some(), enabled);
            if enabled {
                let (name, r) = state.visible(&bytes).unwrap();
                assert_eq!(name, "UDP");
                assert_eq!(r.at(8)[0].path, "data");
            }
        }
    }

    #[test]
    fn loading_custom_ksy_supersedes_auto_even_with_a_worker_in_flight() {
        let mut state = ProtocolState::default();
        let bytes = ByteBuffer::from_bytes([22, 3, 3, 0, 2, 1, 2]);
        assert!(state.poll(&bytes));
        let path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../rex-core/src/protocol/schemas/png.ksy");
        state.load(&path).unwrap();
        finish(&mut state, &bytes);
        let (name, report) = state.visible(&bytes).unwrap();
        assert_eq!(name, "png.ksy");
        assert!(report.fields.is_empty());
        assert!(
            report
                .warning
                .as_ref()
                .unwrap()
                .contains("signature mismatch")
        );
        state.load(&path.with_file_name("tls.ksy")).unwrap();
        finish(&mut state, &bytes);
        assert_eq!(state.report.at(6)[0].path, "records[0].fragment");
    }

    #[test]
    fn edits_and_undo_invalidate_pending_and_completed_results() {
        let mut state = ProtocolState::default();
        let mut doc = Document::from_bytes("record.bin".into(), vec![22, 3, 3, 0, 2, 1, 2]);
        assert!(state.poll(&doc.buffer));
        doc.overwrite_bytes(4, &[1]);
        assert!(state.visible(&doc.buffer).is_none());
        finish(&mut state, &doc.buffer);
        assert_eq!(state.report.at(5)[0].range, 5..6);
        doc.undo();
        assert!(state.visible(&doc.buffer).is_none());
        finish(&mut state, &doc.buffer);
        assert_eq!(state.report.at(5)[0].range, 5..7);
        doc.redo();
        finish(&mut state, &doc.buffer);
        assert_eq!(state.report.at(5)[0].range, 5..6);
        doc.insert_bytes(0, &[0]);
        finish(&mut state, &doc.buffer);
        assert!(state.visible(&doc.buffer).is_none());
        assert!(doc.fields.is_empty());
    }
}
