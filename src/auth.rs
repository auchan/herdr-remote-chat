use crate::config::write_private;
use axum::http::{HeaderMap, header};
use rand::Rng;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const COOKIE_NAME: &str = "herdr_bridge_token";
pub const PAIRING_TTL: Duration = Duration::from_secs(300);

pub fn load_or_create_token(data_dir: &Path) -> std::io::Result<String> {
    if let Ok(token) = std::env::var("BRIDGE_TOKEN")
        && !token.trim().is_empty()
    {
        return Ok(token.trim().to_string());
    }
    let path = data_dir.join("token.txt");
    if let Ok(existing) = std::fs::read_to_string(&path)
        && existing.trim().len() >= 16
    {
        return Ok(existing.trim().to_string());
    }
    let token = new_secret();
    write_private(&path, format!("{token}\n").as_bytes())?;
    Ok(token)
}

pub fn new_secret() -> String {
    rand::rng().random::<[u8; 24]>().iter().map(|b| format!("{b:02x}")).collect()
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |diff, (x, y)| diff | (x ^ y)) == 0
}

pub fn is_authorized(headers: &HeaderMap, expected: &str) -> bool {
    let header = |name| headers.get(name).and_then(|v: &header::HeaderValue| v.to_str().ok());
    let bearer = header(header::AUTHORIZATION).and_then(|v| v.strip_prefix("Bearer "));
    let cookie = header(header::COOKIE).and_then(|raw| {
        raw.split(';').filter_map(|part| part.trim().split_once('=')).find(|(k, _)| *k == COOKIE_NAME).map(|(_, v)| v)
    });
    bearer.into_iter().chain(cookie).any(|token| constant_time_eq(token.trim(), expected))
}

pub fn auth_cookie(token: &str, https: bool) -> String {
    let secure = if https { "; Secure" } else { "" };
    format!("{COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=15552000{secure}")
}

/// One short-lived, single-use code, so that links and QR codes never carry the token.
#[derive(Default)]
pub struct Pairing(Mutex<Option<(String, Instant)>>);

impl Pairing {
    pub fn issue(&self) -> String {
        // No 0/O or 1/I: the code may be typed by hand. 32 symbols ^ 10 = 50 bits.
        const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let mut rng = rand::rng();
        let code: String = (0..10).map(|_| ALPHABET[rng.random_range(0..32)] as char).collect();
        *self.0.lock().unwrap() = Some((code.clone(), Instant::now() + PAIRING_TTL));
        code
    }

    pub fn redeem(&self, code: &str) -> bool {
        let mut slot = self.0.lock().unwrap();
        let code = code.trim().to_ascii_uppercase();
        let valid = slot.as_ref().is_some_and(|(c, until)| Instant::now() < *until && constant_time_eq(c, &code));
        if valid {
            *slot = None;
        }
        valid
    }
}
