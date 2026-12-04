use std::path::PathBuf;
use std::sync::OnceLock;

use reqwest::{Client, ClientBuilder, Proxy, Url};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, Result};

static APP_PROXY: OnceLock<Option<Proxy>> = OnceLock::new();

#[derive(Default, Serialize, Deserialize)]
pub struct HttpProxyConfig {
    enabled: bool,
    url: String,
    port: Option<u16>,
}

impl HttpProxyConfig {
    fn endpoint(&self) -> Result<Url> {
        let invalid = || {
            AppError::Validation(
                "Enter an HTTP or HTTPS proxy URL with no path or credentials".into(),
            )
        };
        let mut url = Url::parse(self.url.trim()).map_err(|_| invalid())?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(invalid());
        }
        if self.port == Some(0) || (self.port.is_none() && url.port() == Some(0)) {
            return Err(AppError::Validation("Proxy port must be 1–65535".into()));
        }
        if let Some(port) = self.port {
            url.set_port(Some(port)).map_err(|_| invalid())?;
        }
        Ok(url)
    }

    fn proxy(&self) -> Result<Option<Proxy>> {
        if !self.enabled {
            return Ok(None);
        }
        Proxy::all(self.endpoint()?)
            .map(Some)
            .map_err(|_| AppError::Validation("Invalid HTTP proxy endpoint".into()))
    }
}

fn config_path() -> Result<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Internal("Failed to get home directory".into()))?;
    Ok(home.join(".rss-reader").join("http_proxy.json"))
}

// FlClash writes its effective core configuration here, not in the feed profile.
#[cfg(any(target_os = "macos", test))]
fn macos_default(home: &std::path::Path) -> HttpProxyConfig {
    for relative in [
        "Library/Application Support/com.follow.clash/config.yaml",
        "Library/Containers/com.follow.clash/Data/Library/Application Support/com.follow.clash/config.yaml",
        ".config/mihomo/config.yaml",
    ] {
        let Ok(config) = std::fs::read_to_string(home.join(relative)) else {
            continue;
        };
        // Only top-level scalar ports are listeners; nested ports belong to upstream nodes.
        let port_for = |name: &str| config.lines().find_map(|line| {
            let (key, raw) = line.split_once(':')?;
            if key.trim_end() != name { return None; }
            let raw = raw.split('#').next()?.trim();
            let raw = raw.strip_prefix('\'').and_then(|s| s.strip_suffix('\''))
                .or_else(|| raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')))
                .unwrap_or(raw);
            raw.parse::<u16>().ok().filter(|&p| p != 0)
        });
        if let Some(port) = port_for("mixed-port").or_else(|| port_for("port")) {
            return HttpProxyConfig { enabled: true, url: "http://127.0.0.1".into(), port: Some(port) };
        }
    }
    HttpProxyConfig::default()
}

fn load_config() -> Result<HttpProxyConfig> {
    load_or_default(&config_path()?, || {
        #[cfg(target_os = "macos")]
        if let Some(home) = dirs::home_dir() {
            return macos_default(&home);
        }
        HttpProxyConfig::default()
    })
}

fn load_or_default(
    path: &std::path::Path,
    default: impl FnOnce() -> HttpProxyConfig,
) -> Result<HttpProxyConfig> {
    match std::fs::read(path) {
        Ok(contents) => serde_json::from_slice(&contents)
            .map_err(|_| AppError::Parse("Failed to read HTTP proxy settings".into())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(default()),
        Err(err) => Err(AppError::Internal(format!(
            "Failed to read proxy settings: {err}"
        ))),
    }
}

pub fn initialize() -> Result<()> {
    let _ = APP_PROXY.set(load_config()?.proxy()?);
    Ok(())
}

pub fn client_builder() -> ClientBuilder {
    with_proxy(APP_PROXY.get().and_then(Option::as_ref))
}

fn with_proxy(proxy: Option<&Proxy>) -> ClientBuilder {
    let builder = Client::builder();
    match proxy {
        Some(proxy) => builder.proxy(proxy.clone()),
        None if cfg!(target_os = "macos") => builder.no_proxy(),
        None => builder, // Preserve existing behavior on other platforms.
    }
}

#[tauri::command]
pub async fn get_http_proxy_config() -> Result<HttpProxyConfig> {
    load_config()
}

#[tauri::command]
pub async fn set_http_proxy_config(mut config: HttpProxyConfig) -> Result<()> {
    config.url = config.url.trim().to_owned();
    if config.enabled || !config.url.is_empty() {
        config.endpoint()?;
    }
    let path = config_path()?;
    if let Some(directory) = path.parent() {
        std::fs::create_dir_all(directory)
            .map_err(|e| AppError::Internal(format!("Failed to create config directory: {e}")))?;
    }
    let contents = serde_json::to_string_pretty(&config)
        .map_err(|e| AppError::Internal(format!("Failed to serialize proxy settings: {e}")))?;
    crate::commands::ai_commands::write_private_atomic(&path, &contents)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    #[test]
    fn macos_discovery_prefers_flclash_and_respects_saved_disable() {
        let home = std::env::temp_dir().join(format!(
            "rss-mihomo-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        let flclash = home.join("Library/Application Support/com.follow.clash/config.yaml");
        let mihomo = home.join(".config/mihomo/config.yaml");
        let saved = home.join("http_proxy.json");
        assert!(!macos_default(&home).enabled);
        for path in [&flclash, &mihomo] {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        }
        std::fs::write(&mihomo, "socks-port: 1080\nport: 3128\n").unwrap();
        std::fs::write(&flclash, "port: 7891\nmixed-port: '17890' # HTTP + SOCKS\n").unwrap();
        let detected = load_or_default(&saved, || macos_default(&home)).unwrap();
        assert_eq!(
            detected.endpoint().unwrap().as_str(),
            "http://127.0.0.1:17890/"
        );
        std::fs::write(&flclash, "mixed-port: 0\nproxies:\n  - name: test\n    port: 443\nexternal-controller: 127.0.0.1:9090").unwrap();
        assert_eq!(macos_default(&home).port, Some(3128));
        std::fs::write(&saved, r#"{"enabled":false,"url":"","port":null}"#).unwrap();
        assert!(
            !load_or_default(&saved, || panic!("saved settings must win"))
                .unwrap()
                .enabled
        );
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn proxy_endpoint_validates_scheme_host_and_port() {
        let mut config = HttpProxyConfig {
            enabled: true,
            url: "http://[::1]:8080".into(),
            port: Some(7890),
        };
        assert_eq!(config.endpoint().unwrap().as_str(), "http://[::1]:7890/");
        for bad_url in [
            "socks5://localhost",
            "http://localhost/path",
            "https://user:secret@localhost",
            "localhost",
        ] {
            config.url = bad_url.into();
            assert!(config.endpoint().is_err());
        }
        config.url = "http://localhost".into();
        config.port = Some(0);
        assert!(config.endpoint().is_err());
        config.enabled = false;
        assert!(config.proxy().unwrap().is_none());
    }

    #[tokio::test]
    async fn configured_client_sends_requests_through_the_proxy() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let config = HttpProxyConfig {
            enabled: true,
            url: "http://127.0.0.1".into(),
            port: Some(listener.local_addr().unwrap().port()),
        };
        let proxy = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = BufReader::new(socket);
            let mut line = String::new();
            socket.read_line(&mut line).await.unwrap();
            assert_eq!(line.trim(), "GET http://proxy-test.invalid/feed HTTP/1.1");
            socket
                .get_mut()
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied",
                )
                .await
                .unwrap();
        });
        let body = with_proxy(config.proxy().unwrap().as_ref())
            .timeout(std::time::Duration::from_secs(3))
            .build()
            .unwrap()
            .get("http://proxy-test.invalid/feed")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body, "proxied");
        proxy.await.unwrap();
    }
}
