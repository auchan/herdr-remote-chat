use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

/// A command that opens no console window and dies with the handle.
pub fn command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    cmd.stdin(Stdio::null()).kill_on_drop(true);
    cmd
}

/// Finds a program on PATH, then in its usual install locations: a program installed after
/// Herdr started is not on the PATH we inherited.
pub fn find_program(name: &str, fallbacks: &[&str]) -> Option<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .map(|dir| dir.join(&file))
        .chain(fallbacks.iter().map(PathBuf::from))
        .find(|p| p.is_file())
}

#[derive(Debug)]
pub struct Failure {
    pub code: Option<i32>,
    pub message: String,
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self { code: None, message }
    }
}

pub async fn run(cmd: Command, timeout: Duration) -> Result<String, Failure> {
    Ok(String::from_utf8_lossy(&run_bytes(cmd, timeout).await?).into_owned())
}

/// What it printed, as it is.
pub async fn run_bytes(mut cmd: Command, timeout: Duration) -> Result<Vec<u8>, Failure> {
    let mut child = cmd
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot start the program: {e}"))?;
    let (mut stdout, mut stderr) = (child.stdout.take().expect("piped"), child.stderr.take().expect("piped"));
    let (mut out, mut err) = (Vec::new(), Vec::new());
    let finished = tokio::time::timeout(timeout, async {
        let (_, _, status) = tokio::join!(stdout.read_to_end(&mut out), stderr.read_to_end(&mut err), child.wait());
        status
    })
    .await;

    if let Ok(Ok(status)) = &finished
        && status.success()
    {
        return Ok(out);
    }
    let (out, err) = (String::from_utf8_lossy(&out), String::from_utf8_lossy(&err));
    let said = [err.trim(), out.trim()].into_iter().find(|s| !s.is_empty()).unwrap_or("");
    match finished {
        // What it printed so far usually says what it is waiting for.
        Err(_) => Err(format!("not finished within {} seconds. {said}", timeout.as_secs()).into()),
        Ok(Err(e)) => Err(format!("the program failed: {e}").into()),
        Ok(Ok(status)) => Err(Failure {
            code: status.code(),
            message: if said.is_empty() { format!("the program ended ({status})") } else { said.to_string() },
        }),
    }
}
