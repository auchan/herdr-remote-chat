//! Which of these files does a process have open? Agents hold their session files open, which
//! ties a terminal to its session without guessing.

use std::path::PathBuf;

#[cfg(windows)]
pub fn held_by(pid: u32, candidates: &[PathBuf]) -> Option<PathBuf> {
    candidates.iter().find(|path| holders(path).contains(&pid)).cloned()
}

/// Asks the Restart Manager, which only reads: nothing is closed or restarted.
#[cfg(windows)]
fn holders(path: &std::path::Path) -> Vec<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::RestartManager::{
        CCH_RM_SESSION_KEY, RM_PROCESS_INFO, RmEndSession, RmGetList, RmRegisterResources, RmStartSession,
    };

    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let files = [wide.as_ptr()];
    let mut session = 0u32;
    let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
    // SAFETY: every pointer refers to a live local, and the counts match the buffers.
    unsafe {
        if RmStartSession(&mut session, 0, key.as_mut_ptr()) != 0 {
            return Vec::new();
        }
        let mut infos: [RM_PROCESS_INFO; 8] = std::mem::zeroed();
        let mut count = 0u32;
        if RmRegisterResources(session, 1, files.as_ptr(), 0, std::ptr::null(), 0, std::ptr::null()) == 0 {
            let (mut needed, mut reasons) = (0u32, 0u32);
            count = infos.len() as u32;
            if RmGetList(session, &mut needed, &mut count, infos.as_mut_ptr(), &mut reasons) != 0 {
                count = 0;
            }
        }
        RmEndSession(session);
        infos[..count as usize].iter().map(|info| info.Process.dwProcessId).collect()
    }
}

/// The system reports real paths, so links on the way to a candidate (such as macOS's /var) are
/// resolved before comparing.
#[cfg(not(windows))]
pub fn held_by(pid: u32, candidates: &[PathBuf]) -> Option<PathBuf> {
    let open = open_files(pid)?;
    candidates.iter().find(|path| path.canonicalize().is_ok_and(|real| open.contains(&real))).cloned()
}

#[cfg(target_os = "linux")]
fn open_files(pid: u32) -> Option<Vec<PathBuf>> {
    let fds = std::fs::read_dir(format!("/proc/{pid}/fd")).ok()?;
    Some(fds.flatten().filter_map(|fd| std::fs::read_link(fd.path()).ok()).collect())
}

#[cfg(not(any(windows, target_os = "linux")))]
fn open_files(pid: u32) -> Option<Vec<PathBuf>> {
    let out = std::process::Command::new("lsof").args(["-Fn", "-p", &pid.to_string()]).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    Some(text.lines().filter_map(|line| line.strip_prefix('n')).map(PathBuf::from).collect())
}
