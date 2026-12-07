//! The account's theme for the desktop window: fetched by Rust, cached on
//! disk, handed to the webview as text.
//!
//! The webview injects the CSS into a `<style>` element. Fetching it here
//! rather than from the page keeps the desktop's content security from
//! depending on the server origin (the design's rule: never widen the CSP to
//! load a theme). The server inlines a desktop theme's images and fonts as
//! data: URLs, so the one cached file is the whole theme and the window
//! starts with it offline.
//!
//! Cache-then-network: the UI first asks for the cached copy and applies it,
//! then asks for a refresh. A refresh that fails leaves the cached copy in
//! place; with neither, the bundled stylesheet (the built-in theme) is all
//! there is, which is the correct default.
//!
//! The cache is keyed by the server it came from, so pointing the app at a
//! different server never shows the previous server's theme.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Larger than any stylesheet the server will produce for the desktop (its
/// inlined assets are capped at 2 MB in total), small enough that a broken
/// or hostile response cannot fill the disk or the webview.
pub const MAX_THEME_CSS_BYTES: usize = 4 * 1024 * 1024;

const CSS_FILE: &str = "desktop.css";
const META_FILE: &str = "meta.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Meta {
    /// The API base the CSS was fetched from.
    server: String,
    etag: Option<String>,
}

/// The theme cache in one directory (`<app data>/theme`).
pub struct ThemeCache {
    dir: PathBuf,
}

impl ThemeCache {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn meta(&self) -> Option<Meta> {
        let raw = std::fs::read_to_string(self.dir.join(META_FILE)).ok()?;
        serde_json::from_str(&raw).ok()
    }

    /// The cached CSS for this server, if any.
    pub fn load(&self, server: &str) -> Option<String> {
        let meta = self.meta()?;
        if meta.server != server {
            return None;
        }
        let css = std::fs::read_to_string(self.dir.join(CSS_FILE)).ok()?;
        (css.len() <= MAX_THEME_CSS_BYTES).then_some(css)
    }

    /// The ETag of the cached copy for this server, to revalidate with.
    pub fn etag(&self, server: &str) -> Option<String> {
        self.meta().filter(|m| m.server == server).and_then(|m| m.etag)
    }

    /// Replace the cached copy. The CSS is written before the metadata that
    /// points at it, each through a temporary file and a rename, so a crash
    /// leaves either the old pair or a CSS file the old metadata does not
    /// vouch for under a different server - never a torn file.
    pub fn store(&self, server: &str, etag: Option<String>, css: &str) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.dir)?;
        write_atomic(&self.dir.join(CSS_FILE), css.as_bytes())?;
        let meta = Meta { server: server.to_string(), etag };
        let raw = serde_json::to_vec(&meta).map_err(std::io::Error::other)?;
        write_atomic(&self.dir.join(META_FILE), &raw)
    }
}

fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, data)?;
    std::fs::rename(&tmp, path)
}

/// The desktop stylesheet's URL under an API base such as
/// `https://example.invalid/api`.
pub fn theme_url(api_url: &str) -> String {
    format!("{}/theme.css?target=desktop", api_url.trim_end_matches('/'))
}

#[derive(Debug, PartialEq)]
pub enum Fetched {
    /// The cached copy is current (304).
    NotModified,
    Fresh { css: String, etag: Option<String> },
}

/// One request for the theme. `api_key` lets the server pick this machine's
/// own account; `etag` makes an unchanged theme a 304.
pub async fn fetch(
    client: &reqwest::Client,
    url: &str,
    api_key: Option<&str>,
    etag: Option<&str>,
) -> Result<Fetched, String> {
    let mut request = client.get(url);
    if let Some(key) = api_key {
        request = request.header("X-API-Key", key);
    }
    if let Some(tag) = etag {
        request = request.header(reqwest::header::IF_NONE_MATCH, tag);
    }
    let response = request.send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    if status == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(Fetched::NotModified);
    }
    if !status.is_success() {
        return Err(format!("theme request failed: HTTP {}", status.as_u16()));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !content_type.starts_with("text/css") {
        return Err(format!("theme response is not CSS ({content_type})"));
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_THEME_CSS_BYTES as u64)
    {
        return Err("theme stylesheet is too large".into());
    }
    let new_etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let body = response.bytes().await.map_err(|e| e.to_string())?;
    if body.len() > MAX_THEME_CSS_BYTES {
        return Err("theme stylesheet is too large".into());
    }
    let css = String::from_utf8(body.to_vec()).map_err(|_| "theme stylesheet is not UTF-8".to_string())?;
    Ok(Fetched::Fresh { css, etag: new_etag })
}

/// Refresh the cache from the server and return what the window should use:
/// the fresh CSS, the still-current cached copy, or an error (the caller then
/// keeps whatever it already applied).
pub async fn refresh(
    cache: &ThemeCache,
    client: &reqwest::Client,
    api_url: &str,
    api_key: Option<&str>,
) -> Result<String, String> {
    let etag = cache.etag(api_url);
    let cached = cache.load(api_url);
    // Only revalidate against a copy that is actually there.
    let etag = if cached.is_some() { etag } else { None };
    match fetch(client, &theme_url(api_url), api_key, etag.as_deref()).await? {
        Fetched::NotModified => cached.ok_or_else(|| "server answered 304 with nothing cached".into()),
        Fetched::Fresh { css, etag } => {
            if let Err(e) = cache.store(api_url, etag, &css) {
                // Still usable for this run; it just will not start offline.
                tracing::warn!("could not cache the theme: {e}");
            }
            Ok(css)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pd-theme-cache-{}-{}-{}",
            name,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn url_targets_the_desktop() {
        assert_eq!(
            theme_url("https://example.invalid/api/"),
            "https://example.invalid/api/theme.css?target=desktop"
        );
    }

    #[test]
    fn cache_round_trips_per_server() {
        let dir = temp_dir("roundtrip");
        let cache = ThemeCache::new(dir.clone());
        assert_eq!(cache.load("https://a.invalid/api"), None);

        cache
            .store("https://a.invalid/api", Some("\"e1\"".into()), ":root{--accent:#123456}")
            .unwrap();
        assert_eq!(
            cache.load("https://a.invalid/api").as_deref(),
            Some(":root{--accent:#123456}")
        );
        assert_eq!(cache.etag("https://a.invalid/api").as_deref(), Some("\"e1\""));
        // Another server never sees this server's theme.
        assert_eq!(cache.load("https://b.invalid/api"), None);
        assert_eq!(cache.etag("https://b.invalid/api"), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_oversized_cache_file_is_ignored() {
        let dir = temp_dir("oversized");
        let cache = ThemeCache::new(dir.clone());
        cache.store("s", None, "x").unwrap();
        std::fs::write(dir.join(CSS_FILE), vec![b'a'; MAX_THEME_CSS_BYTES + 1]).unwrap();
        assert_eq!(cache.load("s"), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A one-request HTTP server answering with `response`, returning the
    /// request it received.
    async fn serve_once(response: String) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = socket.read(&mut buf).await.unwrap();
            socket.write_all(response.as_bytes()).await.unwrap();
            socket.shutdown().await.ok();
            String::from_utf8_lossy(&buf[..n]).to_string()
        });
        (format!("http://{addr}/api"), handle)
    }

    fn css_response(body: &str, etag: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/css; charset=utf-8\r\nETag: {etag}\r\n\
             Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[tokio::test]
    async fn refresh_fetches_caches_and_sends_the_key() {
        let dir = temp_dir("refresh");
        let cache = ThemeCache::new(dir.clone());
        let (api, server) = serve_once(css_response(":root{--accent:#abcdef}", "\"v1\"")).await;

        let css = refresh(&cache, &reqwest::Client::new(), &api, Some("pd_testkey")).await.unwrap();

        assert_eq!(css, ":root{--accent:#abcdef}");
        let request = server.await.unwrap().to_ascii_lowercase();
        assert!(request.starts_with("get /api/theme.css?target=desktop "));
        assert!(request.contains("x-api-key: pd_testkey"));
        assert_eq!(cache.load(&api).as_deref(), Some(":root{--accent:#abcdef}"));
        assert_eq!(cache.etag(&api).as_deref(), Some("\"v1\""));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn an_unchanged_theme_is_revalidated_with_the_etag() {
        let dir = temp_dir("revalidate");
        let cache = ThemeCache::new(dir.clone());
        let (api, server) = serve_once(
            "HTTP/1.1 304 Not Modified\r\nETag: \"v1\"\r\nConnection: close\r\n\r\n".into(),
        )
        .await;
        cache.store(&api, Some("\"v1\"".into()), "cached").unwrap();

        let css = refresh(&cache, &reqwest::Client::new(), &api, None).await.unwrap();

        assert_eq!(css, "cached");
        let request = server.await.unwrap().to_ascii_lowercase();
        assert!(request.contains("if-none-match: \"v1\""));
        assert!(!request.contains("x-api-key"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_failed_refresh_keeps_the_cached_copy() {
        let dir = temp_dir("failed");
        let cache = ThemeCache::new(dir.clone());
        let (api, _server) = serve_once(
            "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
        )
        .await;
        cache.store(&api, Some("\"v1\"".into()), "cached").unwrap();

        assert!(refresh(&cache, &reqwest::Client::new(), &api, None).await.is_err());
        assert_eq!(cache.load(&api).as_deref(), Some("cached"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_response_that_is_not_css_is_refused() {
        let dir = temp_dir("notcss");
        let cache = ThemeCache::new(dir.clone());
        let (api, _server) = serve_once(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 6\r\nConnection: close\r\n\r\n<html>"
                .into(),
        )
        .await;

        assert!(refresh(&cache, &reqwest::Client::new(), &api, None).await.is_err());
        assert_eq!(cache.load(&api), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn an_unreachable_server_is_an_error_not_a_panic() {
        let cache = ThemeCache::new(temp_dir("unreachable"));
        // Port 9 (discard) on localhost: nothing listens in a test environment.
        let result = refresh(&cache, &reqwest::Client::new(), "http://127.0.0.1:9/api", None).await;
        assert!(result.is_err());
    }
}
