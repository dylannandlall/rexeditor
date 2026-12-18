//! Clipboard support for the terminal UI.
//!
//! The TUI always sends OSC 52 (the terminal sets the clipboard; works over SSH in
//! terminals that support it), but many terminals ignore it: QTerminal, xfce4-terminal and
//! GNOME Terminal, for example. So when the process can reach the local desktop, the text
//! is also put on the system clipboard directly:
//!
//! 1. a clipboard tool: `clip.exe` (Windows, WSL), `pbcopy` (macOS), `wl-copy` (Wayland),
//!    `xclip` / `xsel` (X11). These keep the text after RexEditor exits;
//! 2. otherwise, in builds that include the GUI, the `arboard` library (on X11 the text then
//!    lasts while RexEditor is running, unless a clipboard manager takes it over).

use std::io::Write;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// How copied text reached the system clipboard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Copied {
    /// Through the named clipboard tool.
    Tool(&'static str),
    /// Through the in-process clipboard library (GUI builds only).
    #[cfg_attr(not(feature = "gui"), allow(dead_code))]
    Library,
    /// Only the OSC 52 request to the terminal was possible.
    TerminalOnly,
}

/// A clipboard command and its arguments.
pub struct ToolCommand {
    pub name: &'static str,
    pub program: &'static str,
    pub args: &'static [&'static str],
}

const fn tool(
    name: &'static str,
    program: &'static str,
    args: &'static [&'static str],
) -> ToolCommand {
    ToolCommand {
        name,
        program,
        args,
    }
}

/// Whether we run under WSL, where `clip.exe` reaches the Windows clipboard.
fn is_wsl() -> bool {
    std::env::var_os("WSL_DISTRO_NAME").is_some()
        || std::path::Path::new("/proc/sys/fs/binfmt_misc/WSLInterop").exists()
}

fn env_set(var: &str) -> bool {
    std::env::var_os(var).is_some_and(|v| !v.is_empty())
}

/// What the environment offers, for choosing clipboard tools.
#[derive(Clone, Copy, Debug, Default)]
pub struct Env {
    pub windows: bool,
    pub macos: bool,
    pub wsl: bool,
    pub wayland: bool,
    pub x11: bool,
    pub termux: bool,
}

impl Env {
    pub fn current() -> Self {
        Self {
            windows: cfg!(windows),
            macos: cfg!(target_os = "macos"),
            wsl: is_wsl(),
            wayland: env_set("WAYLAND_DISPLAY"),
            x11: env_set("DISPLAY"),
            termux: env_set("TERMUX_VERSION"),
        }
    }
}

/// Clipboard tools worth trying in `env`, most specific first.
pub fn candidate_tools(env: Env) -> Vec<ToolCommand> {
    if env.windows {
        return vec![tool("clip", "clip", &[])];
    }
    if env.macos {
        return vec![tool("pbcopy", "pbcopy", &[])];
    }
    let mut tools = Vec::new();
    if env.wsl {
        tools.push(tool("clip.exe", "clip.exe", &[]));
    }
    if env.wayland {
        tools.push(tool("wl-copy", "wl-copy", &[]));
    }
    if env.x11 {
        tools.push(tool("xclip", "xclip", &["-selection", "clipboard"]));
        tools.push(tool("xsel", "xsel", &["--clipboard", "--input"]));
    }
    if env.termux {
        tools.push(tool("termux-clipboard-set", "termux-clipboard-set", &[]));
    }
    tools
}

/// Pipes `text` into a clipboard tool. Tools like `xclip` and `wl-copy` fork a background
/// process to keep serving the selection, so only the foreground process is waited on,
/// for at most a second; the tool's output never reaches the terminal UI.
fn run_tool(cmd: &ToolCommand, text: &str) -> bool {
    let mut command = Command::new(cmd.program);
    command
        .args(cmd.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Own process group, so the background process that keeps serving the selection
    // (xclip, wl-copy) isn't killed by the terminal's hang-up when the terminal closes.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    let Ok(mut child) = command.spawn() else {
        return false;
    };
    let wrote = child
        .stdin
        .take()
        .is_some_and(|mut stdin| stdin.write_all(text.as_bytes()).is_ok());
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return wrote && status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            // Still running after a second: it holds the selection itself (e.g. an xclip
            // built not to fork), which also means the copy worked.
            Ok(None) => return wrote,
            Err(_) => return false,
        }
    }
}

/// System clipboard writer that keeps its library handle alive for the session.
#[derive(Default)]
pub struct SystemClipboard {
    #[cfg(feature = "gui")]
    library: Option<arboard::Clipboard>,
}

impl SystemClipboard {
    /// Puts `text` on the system clipboard if any route is available.
    pub fn copy(&mut self, text: &str) -> Copied {
        for cmd in candidate_tools(Env::current()) {
            if run_tool(&cmd, text) {
                return Copied::Tool(cmd.name);
            }
        }
        #[cfg(feature = "gui")]
        if crate::cli::graphical_session_available() || cfg!(windows) {
            if self.library.is_none() {
                self.library = arboard::Clipboard::new().ok();
            }
            if let Some(cb) = &mut self.library
                && cb.set_text(text.to_owned()).is_ok()
            {
                return Copied::Library;
            }
        }
        Copied::TerminalOnly
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(env: Env) -> Vec<&'static str> {
        candidate_tools(env).iter().map(|t| t.name).collect()
    }

    #[test]
    fn picks_tools_for_each_environment() {
        assert_eq!(
            names(Env {
                windows: true,
                x11: true,
                ..Env::default()
            }),
            ["clip"]
        );
        assert_eq!(
            names(Env {
                macos: true,
                ..Env::default()
            }),
            ["pbcopy"]
        );
        assert_eq!(
            names(Env {
                x11: true,
                ..Env::default()
            }),
            ["xclip", "xsel"]
        );
        assert_eq!(
            names(Env {
                wayland: true,
                x11: true,
                ..Env::default()
            }),
            ["wl-copy", "xclip", "xsel"],
            "Wayland first, XWayland tools as fallback"
        );
        assert_eq!(
            names(Env {
                wsl: true,
                wayland: true,
                x11: true,
                ..Env::default()
            }),
            ["clip.exe", "wl-copy", "xclip", "xsel"],
            "WSL prefers the Windows clipboard"
        );
        assert!(
            names(Env::default()).is_empty(),
            "plain SSH session: OSC 52 only"
        );
    }

    #[cfg(unix)]
    #[test]
    fn tool_success_depends_on_exit_status() {
        // The stand-in must read stdin like a real clipboard tool: `true` exits without
        // reading, so writing to it can fail with a broken pipe depending on timing.
        assert!(run_tool(&tool("ok", "cat", &[]), "x"));
        assert!(!run_tool(&tool("fails", "false", &[]), "x"));
        assert!(!run_tool(
            &tool("missing", "rexeditor-no-such-tool", &[]),
            "x"
        ));
    }

    #[cfg(unix)]
    #[test]
    fn tool_receives_the_text_on_stdin() {
        let out = std::env::temp_dir().join(format!("rex-clip-{}", std::process::id()));
        let script: &'static str = Box::leak(format!("cat > '{}'", out.display()).into_boxed_str());
        assert!(run_tool(
            &tool("sh", "sh", Box::leak(Box::new(["-c", script]))),
            "A1B2C3"
        ));
        assert_eq!(std::fs::read_to_string(&out).unwrap(), "A1B2C3");
        let _ = std::fs::remove_file(&out);
    }
}
