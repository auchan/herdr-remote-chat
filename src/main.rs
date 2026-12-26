use herdr_remote_chat::app::App;
use herdr_remote_chat::auth::load_or_create_token;
use herdr_remote_chat::config::{AccessMode, Config};
use herdr_remote_chat::{hc, server};
use std::path::PathBuf;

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
    let port: u16 = match std::env::var("PORT") {
        Ok(port) => port.parse().map_err(|_| format!("invalid PORT: {port}"))?,
        Err(_) => 8787,
    };
    let data_dir = data_dir(&home);
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("cannot create {}: {e}", data_dir.display()))?;
    let token = load_or_create_token(&data_dir).map_err(|e| format!("cannot store the token: {e}"))?;
    let config = Config::load(&data_dir);

    let listener = tokio::net::TcpListener::bind((host.as_str(), port))
        .await
        .map_err(|e| format!("cannot listen on {host}:{port}: {e}"))?;

    let app = App::new(token, port, home, &data_dir, config.clone());
    tokio::spawn(hc::watch_terminals(app.terminals.clone(), app.home.clone()));
    if config.auto_start && config.access_mode != AccessMode::Off {
        let app = app.clone();
        tokio::spawn(async move { app.access.start(&config).await });
    }

    println!("[herdr-remote-chat] http://{host}:{port}/#pair={}", app.pairing.issue());
    println!(
        "[herdr-remote-chat] the link works once, for 5 minutes; the token is in {}",
        data_dir.join("token.txt").display()
    );

    let mut stop = app.shutdown.subscribe();
    let signal_app = app.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            signal_app.shutdown.send_replace(true);
        }
    });
    axum::serve(listener, server::router(app.clone()))
        .with_graceful_shutdown(async move {
            let _ = stop.wait_for(|stopping| *stopping).await;
        })
        .await
        .map_err(|e| e.to_string())?;
    app.access.stop().await;
    Ok(())
}
