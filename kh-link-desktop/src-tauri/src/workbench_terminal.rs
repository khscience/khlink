use base64::{Engine as _, engine::general_purpose::STANDARD};
use portable_pty::{Child, ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
};
use tauri::{State, ipc::Channel};

type Reader = Box<dyn Read + Send>;
type Shell = Box<dyn Child + Send + Sync>;

struct Session {
    master: Mutex<Box<dyn MasterPty + Send>>,
    input: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
}

enum Slot {
    Opening,
    Open(Arc<Session>),
}

type Sessions = Mutex<HashMap<String, Slot>>;

#[derive(Default)]
pub struct Terminals(Arc<Sessions>);

fn terminate_session(session: &Session) {
    if let Some(pid) = session.pid {
        crate::workbench::kill_process_tree(pid);
    }
    let _ = session
        .killer
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .kill();
}

impl Terminals {
    fn get(&self, id: &str) -> Result<Arc<Session>, String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .and_then(|slot| match slot {
                Slot::Open(session) => Some(Arc::clone(session)),
                Slot::Opening => None,
            })
            .ok_or_else(|| "终端已结束".into())
    }

    fn take(&self, id: &str) -> Option<Arc<Session>> {
        match self
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id)
        {
            Some(Slot::Open(session)) => Some(session),
            _ => None,
        }
    }

    pub fn close_all(&self) {
        let active: Vec<Arc<Session>> = {
            let mut registry = self.0.lock().unwrap_or_else(|e| e.into_inner());
            registry
                .drain()
                .filter_map(|(_, slot)| match slot {
                    Slot::Open(session) => Some(session),
                    Slot::Opening => None,
                })
                .collect()
        };
        for session in active {
            terminate_session(&session);
            drop(session);
        }
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.clamp(2, 500),
        rows: rows.clamp(2, 300),
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn start_shell(cwd: &str, dims: PtySize) -> Result<(Session, Reader, Shell), String> {
    let cwd = cwd.trim();
    let directory = if cwd.is_empty() {
        dirs::home_dir().ok_or("无法定位用户目录")?
    } else {
        let path = Path::new(cwd);
        if !path.is_absolute() || !path.is_dir() {
            return Err(format!("无法打开项目目录：{cwd}"));
        }
        path.to_path_buf()
    };
    let powershell = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut command = CommandBuilder::new(powershell);
    command.args(["-NoLogo", "-NoProfile"]);
    command.cwd(directory);
    command.env("TERM", "xterm-256color");
    let pair = native_pty_system()
        .openpty(dims)
        .map_err(|e| format!("无法创建终端：{e}"))?;
    let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let input = pair.master.take_writer().map_err(|e| e.to_string())?;
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|e| format!("无法启动 PowerShell：{e}"))?;
    let pid = child.process_id();
    let session = Session {
        input: Mutex::new(input),
        master: Mutex::new(pair.master),
        killer: Mutex::new(child.clone_killer()),
        pid,
    };
    Ok((session, reader, child))
}

#[tauri::command]
pub async fn terminal_open(
    terminals: State<'_, Terminals>,
    id: String,
    cwd: String,
    cols: u16,
    rows: u16,
    output: Channel<String>,
) -> Result<(), String> {
    if id.len() != 36 || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("终端编号无效".into());
    }
    let sessions = Arc::clone(&terminals.0);
    tauri::async_runtime::spawn_blocking(move || {
        {
            let mut registry = sessions.lock().unwrap_or_else(|e| e.into_inner());
            if registry.contains_key(&id) {
                return Err("终端已打开".into());
            }
            if registry.len() >= 24 {
                return Err("已打开 24 个终端，请关闭一个后再新建".into());
            }
            registry.insert(id.clone(), Slot::Opening);
        }
        let started = start_shell(&cwd, size(cols, rows));
        let (session, mut reader, mut child) = match started {
            Ok(parts) => parts,
            Err(err) => {
                let mut registry = sessions.lock().unwrap_or_else(|e| e.into_inner());
                if matches!(registry.get(&id), Some(Slot::Opening)) {
                    registry.remove(&id);
                }
                return Err(err);
            }
        };
        let session = Arc::new(session);
        let weak_session = Arc::downgrade(&session);
        {
            let mut registry = sessions.lock().unwrap_or_else(|e| e.into_inner());
            if matches!(registry.get(&id), Some(Slot::Opening)) {
                registry.insert(id.clone(), Slot::Open(Arc::clone(&session)));
            } else {
                drop(registry);
                terminate_session(&session);
                let _ = child.wait();
                return Err("终端已关闭".into());
            }
        }
        thread::spawn(move || {
            let mut chunk = [0; 8192];
            while let Ok(n) = reader.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                let _ = output.send(STANDARD.encode(&chunk[..n]));
            }
            let _ = output.send(String::new());
        });
        let sessions = Arc::downgrade(&sessions);
        thread::spawn(move || {
            let _ = child.wait();
            if let Some(sessions) = sessions.upgrade() {
                let mut registry = sessions.lock().unwrap_or_else(|e| e.into_inner());
                let closed = if matches!(
                    registry.get(&id),
                    Some(Slot::Open(session)) if Arc::as_ptr(session) == weak_session.as_ptr()
                ) {
                    match registry.remove(&id) {
                        Some(Slot::Open(session)) => Some(session),
                        _ => None,
                    }
                } else {
                    None
                };
                drop(registry);
                // Closing the master can wait for the output reader to drain.
                drop(closed);
            }
        });
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn terminal_write(
    terminals: State<'_, Terminals>,
    id: String,
    data: String,
) -> Result<(), String> {
    if data.len() > 1024 * 1024 {
        return Err("一次粘贴的内容过长".into());
    }
    let session = terminals.get(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        session
            .input
            .lock()
            .unwrap()
            .write_all(data.as_bytes())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn terminal_resize(
    terminals: State<'_, Terminals>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = terminals.get(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        session
            .master
            .lock()
            .unwrap()
            .resize(size(cols, rows))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn terminal_close(terminals: State<'_, Terminals>, id: String) -> Result<(), String> {
    let session = terminals.take(&id);
    if let Some(session) = session {
        tauri::async_runtime::spawn_blocking(move || {
            terminate_session(&session);
            drop(session);
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn powershell_streams_and_retains_state_in_a_real_pseudoconsole() {
        let cwd = std::env::current_dir().unwrap();
        let (session, mut output, mut process) =
            start_shell(cwd.to_str().unwrap(), size(96, 18)).unwrap();
        let (tx, rx) = mpsc::channel();
        let reader = thread::spawn(move || {
            let mut chunk = [0; 4096];
            while let Ok(n) = output.read(&mut chunk) {
                if n == 0 || tx.send(chunk[..n].to_vec()).is_err() {
                    break;
                }
            }
        });
        let mut all = Vec::new();
        let mut expect = |needle: &str| {
            let deadline = std::time::Instant::now() + Duration::from_secs(12);
            while !all
                .windows(needle.len())
                .any(|chunk| chunk == needle.as_bytes())
            {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                all.extend(
                    rx.recv_timeout(remaining)
                        .expect("terminal output within the deadline"),
                );
            }
        };
        let send = |line: &str| {
            session
                .input
                .lock()
                .unwrap()
                .write_all(line.as_bytes())
                .unwrap()
        };
        // ConPTY queries the emulator's cursor before showing the first prompt.
        expect("\x1b[6n");
        send("\x1b[1;1R");
        expect("PS ");
        send("$check=137\r");
        send(
            "Write-Host ('VALUE=' + $check); Start-Sleep -Milliseconds 1200; Write-Host ('DONE=' + $check)\r",
        );
        expect("VALUE=137");
        expect("DONE=137");
        session
            .master
            .lock()
            .unwrap()
            .resize(size(110, 24))
            .unwrap();
        send("Write-Host ('WIDTH=' + $Host.UI.RawUI.WindowSize.Width)\r");
        expect("WIDTH=110");
        send("exit\r");
        assert!(process.wait().unwrap().success());
        drop(session);
        reader.join().unwrap();
    }

    #[test]
    fn close_all_kills_active_session_tree_and_cancels_opening_slots() {
        let cwd = std::env::current_dir().unwrap();
        let (session, mut output, mut process) =
            start_shell(cwd.to_str().unwrap(), size(80, 20)).unwrap();
        assert!(session.pid.is_some(), "expected real child pid");
        let drain = thread::spawn(move || {
            let mut buf = [0u8; 1024];
            while let Ok(n) = output.read(&mut buf) {
                if n == 0 {
                    break;
                }
            }
        });
        let terminals = Terminals::default();
        let open_id = "11111111-1111-1111-1111-111111111111".to_string();
        let opening_id = "22222222-2222-2222-2222-222222222222".to_string();
        {
            let mut reg = terminals.0.lock().unwrap();
            reg.insert(open_id.clone(), Slot::Open(Arc::new(session)));
            reg.insert(opening_id.clone(), Slot::Opening);
        }
        assert!(terminals.get(&open_id).is_ok());
        assert!(terminals.get(&opening_id).is_err());

        terminals.close_all();
        assert!(terminals.0.lock().unwrap().is_empty());
        assert!(terminals.get(&open_id).is_err());

        let _ = process.wait();
        drain.join().unwrap();
    }
}
