//! `web/dist` is a build product. Without it the crate must still compile (for `cargo test`);
//! the server then explains how to build the UI.
fn main() {
    println!("cargo:rerun-if-changed=web/dist");
    std::fs::create_dir_all("web/dist").expect("create web/dist");
}
