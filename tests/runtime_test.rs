use herdr_remote_chat::runtime::{self, Hold, Runtime};
use tempfile::tempdir;
use tokio::net::TcpListener;

const HOST: &str = "127.0.0.1";

#[tokio::test]
async fn only_one_bridge_has_a_data_folder() {
    let dir = tempdir().unwrap();
    // Left by one that crashed.
    let old = Runtime { url: "http://127.0.0.1:1234".into(), pid: 1, key: "old".into(), error: None };
    std::fs::write(dir.path().join("runtime.json"), serde_json::to_vec(&old).unwrap()).unwrap();
    let first = Hold::take(dir.path()).await.unwrap().expect("nobody has it");
    assert_eq!(runtime::read(dir.path()), None);

    // The second waits for the first to say where it is.
    let path = dir.path().to_path_buf();
    let second = tokio::spawn(async move { Hold::take(&path).await.unwrap().is_none() });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    let now = Runtime { url: "http://127.0.0.1:4321".into(), ..old };
    first.write(&now).unwrap();
    assert!(second.await.unwrap());
    assert_eq!(runtime::read(dir.path()), Some(now));

    // One that starts while the first is stopping takes over.
    first.clear();
    let path = dir.path().to_path_buf();
    let next = tokio::spawn(async move { Hold::take(&path).await.unwrap().is_some() });
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    drop(first);
    assert!(next.await.unwrap());
}

#[tokio::test]
async fn a_taken_port_is_given_up_unless_it_is_fixed() {
    let other = TcpListener::bind((HOST, 0)).await.unwrap();
    let port = other.local_addr().unwrap().port();
    let error = runtime::listen(HOST, port, true).await.unwrap_err();
    assert!(runtime::is_taken(&error));
    let ours = runtime::listen(HOST, port, false).await.unwrap();
    assert_ne!(ours.local_addr().unwrap().port(), port);
    drop(other);
    let ours = runtime::listen(HOST, port, true).await.unwrap();
    assert_eq!(ours.local_addr().unwrap().port(), port);
}

#[test]
fn the_panel_is_told_the_address_itself() {
    let of = |address: &str| runtime::url_of(address.parse().unwrap());
    assert_eq!(of("127.0.0.1:8787"), "http://127.0.0.1:8787");
    assert_eq!(of("0.0.0.0:8787"), "http://127.0.0.1:8787");
    assert_eq!(of("192.168.1.5:8787"), "http://192.168.1.5:8787");
    assert_eq!((of("[::1]:8787"), of("[::]:8787")), ("http://[::1]:8787".into(), "http://[::1]:8787".into()));
}
