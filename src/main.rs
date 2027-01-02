use axum::serve::ListenerExt;
use herdr_remote_chat::app::App;
use herdr_remote_chat::auth::load_or_create_token;
use herdr_remote_chat::config::{AccessMode, Config};
use herdr_remote_chat::runtime::{self, DEFAULT_PORT, Hold, Runtime};
use herdr_remote_chat::{graphics, hc, remote, server};
use std::path::PathBuf;
use std::sync::atomic::Ordering;

fn data_dir(home: &std::path::Path) -> PathBuf {
    if let Some(custom) = std::env::var_os("HERDR_REMOTE_DATA_DIR").filter(|v| !v.is_empty()) {
        return custom.into();
    }
    // Run from a checkout, keep the data beside it. Started with Windows, the current folder is
    // some system folder, so also look around the program: <checkout>/target/release.
    let is_checkout = |dir: &PathBuf| dir.join(".data").is_dir() || dir.join("Cargo.toml").is_file();
    let exe = std::env::current_exe().ok();
    let around_exe = exe.iter().flat_map(|exe| exe.ancestors().skip(1).take(3)).map(PathBuf::from);
    match std::env::current_dir().into_iter().chain(around_exe).find(is_checkout) {
        Some(checkout) => checkout.join(".data"),
        None => home.join(".config").join("herdr-remote-chat"),
    }
}

#[tokio::main]
async fn main() {
    // How the desktop panel tells whether the program is there and runs on this computer.
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if let Err(message) = run().await {
        eprintln!("[herdr-remote-chat] {message}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    let home = dirs::home_dir().ok_or("no home directory")?;
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let chosen: Option<u16> = match std::env::var("PORT") {
        Ok(port) => Some(port.parse().map_err(|_| format!("invalid PORT: {port}"))?),
        Err(_) => None,
    };
    let data_dir = data_dir(&home);
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("cannot create {}: {e}", data_dir.display()))?;
    let Some(hold) = Hold::take(&data_dir).await.map_err(|e| format!("cannot use {}: {e}", data_dir.display()))? else {
        let url = runtime::read(&data_dir).map(|r| r.url).unwrap_or_default();
        println!("[herdr-remote-chat] already running {url}");
        return Ok(());
    };
    // Copies from an earlier run.
    let _ = std::fs::remove_dir_all(remote::folder(&data_dir));
    let token = load_or_create_token(&data_dir).map_err(|e| format!("cannot store the token: {e}"))?;
    let config = Config::load(&data_dir);

    // The tunnel's route names a port, which is set at Cloudflare.
    let fixed = chosen.is_some() || config.access_mode == AccessMode::Named;
    let wanted = chosen.unwrap_or(DEFAULT_PORT);
    let listener = match runtime::listen(&host, wanted, fixed).await {
        Ok(listener) => listener,
        Err(e) if runtime::is_taken(&e) => {
            let _ = hold.write(&Runtime { error: Some("port_taken".into()), ..Runtime::default() });
            return Err(format!(
                "port {wanted} is used by another program. Close that program, or choose a port with PORT; \
                 a Cloudflare route must then name the same one ({e})"
            ));
        }
        Err(e) => return Err(format!("cannot listen on {host}:{wanted}: {e}")),
    };
    let address = listener.local_addr().map_err(|e| e.to_string())?;
    let (port, url) = (address.port(), runtime::url_of(address));

    let app = App::new(token, port, home, &data_dir, config.clone());
    app.access.moved.store(port != wanted, Ordering::Relaxed);
    let runtime = Runtime { url: url.clone(), pid: std::process::id(), key: app.key.clone(), error: None };
    hold.write(&runtime).map_err(|e| format!("cannot write to {}: {e}", data_dir.display()))?;
    tokio::spawn(hc::watch_terminals(app.terminals.clone(), app.home.clone()));
    tokio::spawn(graphics::watch(app.clone()));
    if config.auto_start && config.access_mode != AccessMode::Off {
        let app = app.clone();
        tokio::spawn(async move { app.access.start(&config).await });
    }

    println!("[herdr-remote-chat] {url}/#pair={}", app.pairing.issue());
    println!(
        "[herdr-remote-chat] the link works once, for 5 minutes; the token is in {}",
        data_dir.join("token.txt").display()
    );

    let hold = std::sync::Arc::new(hold);
    let ours = hold.clone(); // until the connection to the phones is closed too
    let mut stop = app.shutdown.subscribe();
    let signal_app = app.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            signal_app.shutdown.send_replace(true);
        }
    });
    // Each key and its echo are small, and must not wait for more to go with them.
    let listener = listener.tap_io(|tcp| drop(tcp.set_nodelay(true)));
    axum::serve(listener, server::router(app.clone()))
        .with_graceful_shutdown(async move {
            let _ = stop.wait_for(|stopping| *stopping).await;
            hold.clear();
        })
        .await
        .map_err(|e| e.to_string())?;
    app.access.stop().await;
    drop(ours);
    Ok(())
}
