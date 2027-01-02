mod claude_profiles;
mod codex_profiles;
mod connector_update;
#[cfg(windows)]
mod desktop_startup;
mod embedded_engine;
mod notifications;
mod phone_shell;
mod usage_index;
mod transcript;
mod workbench;
mod workbench_html;
mod workbench_terminal;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use qrcode::QrCode;
use qrcode::render::svg;
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, State, WindowEvent};
use url::Url;
use windows::Win32::Foundation::{HLOCAL, LocalFree};
use windows::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
use windows::core::w;
use winreg::RegKey;
use winreg::enums::HKEY_CURRENT_USER;
use x25519_dalek::{PublicKey, StaticSecret};

// The relay is at khsci.vip since 2026-10-28. It was on
// 45.59.131.115, which only forwards there until it is shut down.
const DEFAULT_SERVER: &str = "https://khsci.vip/fengzhu-bridge";
const LEGACY_SERVERS: &[&str] = &[
    "https://45.59.131.115/fengzhu-bridge",
    "https://www.khsci.vip/fengzhu-bridge",
];

/// A saved relay address from before the move points at the new one; the
/// accounts, devices and sessions moved with it.
fn current_server(saved: String) -> String {
    if LEGACY_SERVERS.contains(&saved.trim_end_matches('/')) {
        DEFAULT_SERVER.to_string()
    } else {
        saved
    }
}
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "KHLink";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identity {
    device_id: String,
    private_key: String,
    account_key: String,
}

impl Identity {
    fn generate() -> Self {
        let secret = StaticSecret::random_from_rng(OsRng);
        let mut account_key = [0u8; 32];
        OsRng.fill_bytes(&mut account_key);
        Self {
            device_id: uuid_like(),
            private_key: B64.encode(secret.to_bytes()),
            account_key: B64.encode(account_key),
        }
    }

    fn public_key(&self) -> Result<String, String> {
        let bytes = decode_32(&self.private_key)?;
        let secret = StaticSecret::from(bytes);
        Ok(B64.encode(PublicKey::from(&secret).as_bytes()))
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    account_id: String,
    access_token: String,
    refresh_token: String,
    expires_at: u64,
    profile: Value,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SecretFile {
    identity: Identity,
    session: Option<Session>,
    // This computer joined an account that already has another computer and
    // waits for that account's shared key before it starts its connector.
    #[serde(default)]
    awaiting_shared_key: bool,
    // The account the identity's account key was made for or received from.
    // Logging in to a different account on this computer gets a fresh key, so
    // the new account never shares the previous account's key.
    #[serde(default)]
    key_account_id: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct StoredFile {
    server: String,
    protected: String,
}

#[derive(Clone)]
struct CallbackResult {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

#[derive(Clone)]
struct PendingLogin {
    verifier: String,
    state: String,
    callback: Arc<Mutex<Option<CallbackResult>>>,
    expires_at: Instant,
    cancelled: Arc<AtomicBool>,
}

pub(crate) struct Runtime {
    server: String,
    secrets: SecretFile,
    pending_login: Option<PendingLogin>,
    // Names of the computers a joining computer waits for (from the server).
    key_holders: Vec<String>,
}

struct AppState(Arc<Mutex<Runtime>>);

fn lock_runtime(state: &Mutex<Runtime>) -> Result<std::sync::MutexGuard<'_, Runtime>, String> {
    match state.lock() {
        Ok(guard) => Ok(guard),
        Err(poisoned) => {
            eprintln!("khLink runtime lock recovered after a previous request failure");
            Ok(poisoned.into_inner())
        }
    }
}

async fn run_blocking<T, F>(operation: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| format!("后台操作异常结束：{error}"))?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopState {
    authenticated: bool,
    connection_mode: String,
    engine_mode: String,
    server: String,
    device_id: String,
    profile: Option<Value>,
    autostart: bool,
    desktop_notifications: bool,
    connector: Value,
    awaiting_shared_key: bool,
    key_holders: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairingView {
    id: String,
    secret: String,
    expires_at: u64,
    payload: String,
    qr_svg: String,
}

pub(crate) fn app_dir() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "无法定位用户配置目录".to_string())?;
    Ok(base.join("KHLink"))
}

fn store_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("session.json"))
}

fn diagnostics_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("diagnostics.jsonl"))
}

fn diagnostics_state_path() -> Result<PathBuf, String> {
    Ok(app_dir()?.join("diagnostics-state.json"))
}

pub(crate) fn connector_config_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| "无法定位用户配置目录".to_string())?;
    Ok(base.join("FengzhuAgentBridge").join("config.json"))
}

fn uuid_like() -> String {
    let mut bytes = [0u8; 16];
    OsRng.fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let h = hex(&bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(
            &input,
            w!("khLink"),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|error| format!("DPAPI 加密失败：{error}"))?;
        let value = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
        Ok(value)
    }
}

fn unprotect(data: &[u8]) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|error| format!("DPAPI 解密失败：{error}"))?;
        let value = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut _)));
        Ok(value)
    }
}

fn load_runtime() -> Runtime {
    let loaded = store_path()
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| {
            let outer: StoredFile = serde_json::from_str(&text).ok()?;
            let encrypted = B64.decode(outer.protected).ok()?;
            let plain = unprotect(&encrypted).ok()?;
            let mut secrets: SecretFile = serde_json::from_slice(&plain).ok()?;
            // Older files have no owner for the key: it belongs to the account
            // that is signed in now, if any.
            if secrets.key_account_id.is_none() {
                secrets.key_account_id = secrets.session.as_ref().map(|session| session.account_id.clone());
            }
            Some((current_server(outer.server), secrets))
        });
    let (server, secrets) = loaded.unwrap_or_else(|| {
        (
            DEFAULT_SERVER.to_string(),
            SecretFile {
                identity: Identity::generate(),
                session: None,
                awaiting_shared_key: false,
                key_account_id: None,
            },
        )
    });
    Runtime {
        server,
        secrets,
        pending_login: None,
        key_holders: Vec::new(),
    }
}

fn save_runtime(runtime: &Runtime) -> Result<(), String> {
    let directory = app_dir()?;
    fs::create_dir_all(&directory).map_err(|error| format!("创建配置目录失败：{error}"))?;
    let plain = serde_json::to_vec(&runtime.secrets).map_err(|error| error.to_string())?;
    let stored = StoredFile {
        server: runtime.server.clone(),
        protected: B64.encode(protect(&plain)?),
    };
    let temporary = directory.join("session.json.tmp");
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(&stored).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("保存会话失败：{error}"))?;
    fs::rename(temporary, store_path()?).map_err(|error| format!("提交会话失败：{error}"))
}

fn request(
    method: &str,
    url: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> Result<Value, String> {
    let mut client_builder = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15));
    let loopback = Url::parse(url).ok().is_some_and(|url| {
        matches!(
            url.host_str(),
            Some("127.0.0.1") | Some("localhost") | Some("[::1]")
        )
    });
    if loopback {
        client_builder = client_builder.no_proxy();
    } else if let Some(proxy) = wininet_proxy_url() {
        client_builder = client_builder
            .proxy(reqwest::Proxy::all(proxy).map_err(|error| format!("代理配置无效：{error}"))?);
    }
    let client = client_builder.build().map_err(|error| error.to_string())?;
    let mut builder = match method {
        "GET" => client.get(url),
        "POST" => client.post(url),
        _ => return Err("不支持的请求方法".into()),
    };
    if let Some(token) = token {
        builder = builder.bearer_auth(token);
    }
    if let Some(body) = body {
        builder = builder.json(&body);
    }
    let response = builder
        .send()
        .map_err(|error| format!("无法连接 khLink 服务：{error:?}"))?;
    let status = response.status();
    let value = response.json::<Value>().unwrap_or_else(|_| json!({}));
    if !status.is_success() {
        let message = value
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("服务请求失败");
        return Err(format!("{message} ({})", status.as_u16()));
    }
    Ok(value)
}

fn parse_wininet_proxy_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let has_schemes = trimmed.contains('=');
    let value = if has_schemes {
        let mut https = None;
        let mut http = None;
        let mut socks = None;
        for part in trimmed.split(';') {
            let p = part.trim();
            if let Some(v) = p.strip_prefix("https=") {
                https = Some(v.trim());
            } else if let Some(v) = p.strip_prefix("http=") {
                http = Some(v.trim());
            } else if let Some(v) = p.strip_prefix("socks=").or_else(|| p.strip_prefix("socks5=")) {
                socks = Some(v.trim());
            }
        }
        if let Some(v) = https.or(http).filter(|s| !s.is_empty()) {
            return Some(if v.starts_with("http://") || v.starts_with("https://") {
                v.to_string()
            } else {
                format!("http://{v}")
            });
        }
        if let Some(v) = socks.filter(|s| !s.is_empty()) {
            return Some(if v.contains("://") {
                v.to_string()
            } else {
                format!("socks5://{v}")
            });
        }
        return None;
    } else {
        trimmed
    };
    if value.starts_with("http://") || value.starts_with("https://") || value.starts_with("socks5://") || value.starts_with("socks5h://") {
        Some(value.to_string())
    } else {
        Some(format!("http://{value}"))
    }
}

fn wininet_proxy_url() -> Option<String> {
    let settings = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        .ok()?;
    if settings.get_value::<u32, _>("ProxyEnable").ok()? == 0 {
        return None;
    }
    let raw = settings.get_value::<String, _>("ProxyServer").ok()?;
    parse_wininet_proxy_server(&raw)
}

/// Take a short snapshot of the runtime, perform token refresh outside the
/// global mutex, then write back only the refreshed session.  Network calls
/// must not hold the mutex: the UI polls `get_state` while these commands run.
fn request_context(state: &Mutex<Runtime>) -> Result<(String, String), String> {
    // Refresh tokens rotate. Serialize refreshes without holding the UI's lock.
    static REFRESH: OnceLock<Mutex<()>> = OnceLock::new();
    let _refresh = REFRESH
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| "账户刷新状态失效".to_string())?;
    let (server, session, device_id) = {
        let runtime = lock_runtime(state)?;
        (
            runtime.server.clone(),
            runtime
                .secrets
                .session
                .clone()
                .ok_or_else(|| "尚未登录".to_string())?,
            runtime.secrets.identity.device_id.clone(),
        )
    };
    if session.expires_at > now_ms() + 60_000 {
        return Ok((server, session.access_token));
    }

    let response = request(
        "POST",
        &format!("{server}/api/v2/session/refresh"),
        None,
        Some(json!({
            "accountId": session.account_id,
            "deviceId": device_id,
            "refreshToken": session.refresh_token,
        })),
    );
    let value = match response {
        Ok(value) => value,
        Err(error) => {
            if error.contains("(401)") {
                let mut runtime = lock_runtime(state)?;
                if runtime
                    .secrets
                    .session
                    .as_ref()
                    .is_some_and(|current| current.refresh_token == session.refresh_token)
                {
                    runtime.secrets.session = None;
                    save_runtime(&runtime)?;
                }
            }
            return Err(error);
        }
    };
    let access_token = field(&value, "accessToken")?;
    let refresh_token = field(&value, "refreshToken")?;
    let expires_at = value
        .get("expiresAt")
        .and_then(Value::as_u64)
        .ok_or_else(|| "刷新响应缺少 expiresAt".to_string())?;
    {
        let mut runtime = lock_runtime(state)?;
        if let Some(current) = runtime.secrets.session.as_mut() {
            if current.account_id == session.account_id
                && current.refresh_token == session.refresh_token
            {
                current.access_token = access_token.clone();
                current.refresh_token = refresh_token;
                current.expires_at = expires_at;
                save_runtime(&runtime)?;
            } else {
                return Err("账户已改变，请重试".into());
            }
        } else {
            return Err("尚未登录".into());
        }
    }
    Ok((server, access_token))
}

fn connector_config_matches(runtime: &Runtime) -> bool {
    if runtime.secrets.awaiting_shared_key {
        return false;
    }
    let Some(session) = runtime.secrets.session.as_ref() else {
        return false;
    };
    connector_config_path()
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .is_some_and(|value| {
            value.get("protocolVersion").and_then(Value::as_u64) == Some(2)
                && value.get("accountId").and_then(Value::as_str)
                    == Some(session.account_id.as_str())
                && value.get("deviceId").and_then(Value::as_str)
                    == Some(format!("{}.connector", runtime.secrets.identity.device_id).as_str())
        })
}

/// Opens a device-key v3 envelope (the connector's wrap for a phone, used here
/// for a joining computer): X25519 with this installation's key, SHA-256 key
/// derivation and XChaCha20-Poly1305 bound to the account and device ids.
fn open_device_key_envelope(
    identity: &Identity,
    account_id: &str,
    envelope: &Value,
) -> Result<String, String> {
    if envelope.get("version").and_then(Value::as_u64) != Some(3) {
        return Err("账户密钥信封版本不对".into());
    }
    let private = StaticSecret::from(decode_32(&identity.private_key)?);
    let sender = PublicKey::from(decode_32(&field(envelope, "senderPublicKey")?)?);
    let shared = private.diffie_hellman(&sender);
    let mut hasher = Sha256::new();
    hasher.update(b"KH Link device-key v3");
    hasher.update(shared.as_bytes());
    hasher.update(identity.device_id.as_bytes());
    let key_bytes = hasher.finalize();
    let cipher = XChaCha20Poly1305::new(Key::from_slice(&key_bytes));
    let nonce = B64
        .decode(field(envelope, "nonce")?)
        .map_err(|_| "账户密钥信封无效".to_string())?;
    let ciphertext = B64
        .decode(field(envelope, "ciphertext")?)
        .map_err(|_| "账户密钥信封无效".to_string())?;
    if nonce.len() != 24 {
        return Err("账户密钥信封无效".into());
    }
    let aad = format!("kh-link-device-key-v3|{account_id}|{}", identity.device_id);
    let plain = cipher
        .decrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &ciphertext,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "账户密钥解不开：信封不是给这台电脑的".to_string())?;
    if plain.len() != 32 {
        return Err("账户密钥长度不对".into());
    }
    Ok(B64.encode(plain))
}

/// A computer joining an account that already has one takes that account's
/// key, so the phone reads every computer with one key. A connector running
/// on another computer wraps it to this installation's public key; this waits
/// up to `wait` for it. Returns true once the key is adopted (or none was needed).
fn adopt_shared_key(shared: &Mutex<Runtime>, wait: Duration) -> Result<bool, String> {
    if !lock_runtime(shared)?.secrets.awaiting_shared_key {
        return Ok(true);
    }
    let started = Instant::now();
    loop {
        let (server, access_token) = request_context(shared)?;
        let response = request(
            "GET",
            &format!("{server}/api/v2/session/key-envelope"),
            Some(&access_token),
            None,
        )?;
        if let Some(text) = response.get("keyEnvelope").and_then(Value::as_str) {
            let envelope: Value =
                serde_json::from_str(text).map_err(|_| "账户密钥信封无效".to_string())?;
            let mut runtime = lock_runtime(shared)?;
            let account_id = runtime
                .secrets
                .session
                .as_ref()
                .map(|session| session.account_id.clone())
                .ok_or_else(|| "尚未登录".to_string())?;
            let key = open_device_key_envelope(&runtime.secrets.identity, &account_id, &envelope)?;
            runtime.secrets.identity.account_key = key;
            runtime.secrets.awaiting_shared_key = false;
            save_runtime(&runtime)?;
            return Ok(true);
        }
        // Every computer it waited for has been unbound: the server lets this
        // one keep its own key and re-keys the phones from it.
        if response.get("noKeyHolder").and_then(Value::as_bool) == Some(true) {
            let mut runtime = lock_runtime(shared)?;
            runtime.secrets.awaiting_shared_key = false;
            runtime.key_holders.clear();
            save_runtime(&runtime)?;
            return Ok(true);
        }
        if let Some(holders) = response.get("holders").and_then(Value::as_array) {
            lock_runtime(shared)?.key_holders = holders.iter().filter_map(Value::as_str).map(ToOwned::to_owned).collect();
        }
        if started.elapsed() >= wait {
            return Ok(false);
        }
        thread::sleep(Duration::from_secs(3));
    }
}

const SHARED_KEY_WAITING: &str =
    "这个账号已经有另一台电脑。请保持那台电脑上的 khLink 在线，这台电脑会自动拿到共享的账户密钥后开始同步。";

fn write_file_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), std::io::Error> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.{}.{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("config"),
        std::process::id(),
        now_ms()
    );
    let tmp = path.with_file_name(tmp_name);
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        let _ = file.sync_all();
    }
    if let Err(rename_err) = fs::rename(&tmp, path) {
        #[cfg(windows)]
        {
            if path.exists() {
                let _ = fs::remove_file(path);
                if fs::rename(&tmp, path).is_ok() {
                    return Ok(());
                }
            }
        }
        let _ = fs::remove_file(&tmp);
        return Err(rename_err);
    }
    Ok(())
}

fn provision_connector_runtime(shared: &Mutex<Runtime>) -> Result<Value, String> {
    let (server, access_token) = request_context(shared)?;
    let identity = lock_runtime(shared)?.secrets.identity.clone();
    let desktop_name = hostname::get()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let response = request(
        "POST",
        &format!("{server}/api/v2/connector/session"),
        Some(&access_token),
        Some(json!({
            "deviceName": format!("{desktop_name} 后台连接器"),
        })),
    )?;
    let account_id = field(&response, "accountId")?;
    let device_id = field(&response, "deviceId")?;
    let refresh_token = field(&response, "refreshToken")?;
    let path = connector_config_path()?;
    let previous = fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or(Value::Null);
    let workspace = previous
        .get("workspace")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .or_else(|| std::env::var("USERPROFILE").ok())
        .unwrap_or_else(|| "C:\\".to_string());
    let codex_bin = previous.get("codexBin").cloned().unwrap_or(Value::Null);
    let secrets = json!({
        "accountKey": identity.account_key,
        "refreshToken": refresh_token,
    });
    let protected = B64.encode(protect(
        &serde_json::to_vec(&secrets).map_err(|error| error.to_string())?,
    )?);
    let config = json!({
        "protocolVersion": 2,
        "serverUrl": server,
        "accountId": account_id,
        "deviceId": device_id,
        "deviceName": format!("{desktop_name} 后台连接器"),
        "workspace": workspace,
        "codexBin": codex_bin,
        "directOnly": false,
        "protected": protected,
    });
    let bytes = serde_json::to_vec_pretty(&config).map_err(|error| error.to_string())?;
    write_file_atomic(&path, &bytes)
        .map_err(|error| format!("保存连接器账户会话失败：{error}"))?;
    Ok(json!({ "configured": true, "accountId": account_id, "deviceId": device_id }))
}

fn field(value: &Value, name: &str) -> Result<String, String> {
    value
        .get(name)
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .ok_or_else(|| format!("服务响应缺少 {name}"))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn decode_32(value: &str) -> Result<[u8; 32], String> {
    B64.decode(value)
        .map_err(|_| "密钥编码无效".to_string())?
        .try_into()
        .map_err(|_| "密钥长度无效".to_string())
}

pub(crate) fn connector_status_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_default()
        .join("FengzhuAgentBridge")
        .join("status.json")
}

/// Remove or invalidate the connector heartbeat file right after force-stopping
/// the bundled engine so `start_bundled_engine` / `wait_until_running` never
/// mistake the dead process's recent timestamp for a live engine.
pub(crate) fn invalidate_connector_status() {
    let path = connector_status_path();
    if path.is_file() {
        let _ = fs::remove_file(&path);
    }
}

fn connector_status() -> Value {
    let path = connector_status_path();
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| json!({ "online": false, "label": "连接器未运行" }))
}

/// How many sessions wait for the user right now, from a fresh status file.
fn waiting_sessions(status: &Value) -> usize {
    let updated_at = status.get("updatedAt").and_then(Value::as_u64).unwrap_or(0);
    if updated_at == 0 || now_ms().saturating_sub(updated_at) > 30_000 {
        return 0;
    }
    let muted = notifications::effective_muted_threads(Some(status));
    status
        .get("activeThreads")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter(|row| {
                    let id = row
                        .get("threadId")
                        .or_else(|| row.get("id"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !id.is_empty() && muted.contains(id) {
                        return false;
                    }
                    row.get("status")
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.contains("waiting"))
                })
                .count()
        })
        .unwrap_or(0)
}

/// The tray icon with an orange dot (white rim) in the lower right corner.
fn badged_icon(base: &tauri::image::Image<'_>) -> tauri::image::Image<'static> {
    let (width, height) = (base.width(), base.height());
    let mut rgba = base.rgba().to_vec();
    let radius = width.min(height) as f32 * 0.24;
    let (cx, cy) = (width as f32 - radius - 0.5, height as f32 - radius - 0.5);
    for y in 0..height {
        for x in 0..width {
            let distance = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            if distance > radius + 1.0 {
                continue;
            }
            let (r, g, b) = if distance <= radius - 0.8 {
                (0xF5, 0x9E, 0x0B)
            } else {
                (0xFF, 0xFF, 0xFF)
            };
            let i = ((y * width + x) * 4) as usize;
            rgba[i..i + 4].copy_from_slice(&[r, g, b, 0xFF]);
        }
    }
    tauri::image::Image::new_owned(rgba, width, height)
}

fn connector_observation(connector: &Value) -> (bool, bool, u64, String) {
    let updated_at = connector
        .get("updatedAt")
        .or_else(|| connector.get("updated_at"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let age = if updated_at == 0 {
        u64::MAX
    } else {
        now_ms().saturating_sub(updated_at)
    };
    let heartbeat_fresh = updated_at > 0 && age <= 15_000;
    let reports_online = connector
        .get("online")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || connector
            .get("connected")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        || connector.get("state").and_then(Value::as_str) == Some("online");
    let online = reports_online && heartbeat_fresh;
    let lifecycle = connector
        .get("lifecycle")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    (online, heartbeat_fresh, age, lifecycle)
}

fn record_connector_observation(connector: &Value) {
    let (online, heartbeat_fresh, age, lifecycle) = connector_observation(connector);
    let restart_safe = connector
        .get("restartSafe")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let status_missing =
        connector.get("updatedAt").is_none() && connector.get("updated_at").is_none();
    let key = format!(
        "{}|{}|{}|{}",
        online, heartbeat_fresh, lifecycle, status_missing
    );
    let previous = diagnostics_state_path()
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| {
            value
                .get("key")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        });
    if previous.as_deref() == Some(key.as_str()) {
        return;
    }
    let level = if online && heartbeat_fresh && lifecycle == "running" {
        "info"
    } else {
        "warn"
    };
    let kind = if status_missing {
        "status_missing"
    } else if !heartbeat_fresh {
        "heartbeat_stale"
    } else if !online {
        "connector_offline"
    } else if lifecycle != "running" {
        "lifecycle_changed"
    } else {
        "connection_recovered"
    };
    let entry = json!({
        "at": now_ms(), "level": level, "kind": kind,
        "message": if online && heartbeat_fresh && lifecycle == "running" { "内置后台引擎状态已恢复" } else { "内置后台引擎状态异常或心跳过期" },
        "online": online, "heartbeatFresh": heartbeat_fresh,
        "restartSafe": restart_safe,
        "heartbeatAgeMs": if age == u64::MAX { Value::Null } else { json!(age) },
        "lifecycle": lifecycle,
        "version": connector.get("version").cloned().unwrap_or(Value::Null),
        "activeThreads": connector.get("activeThreads").and_then(Value::as_array).map(|items| items.len()).unwrap_or(0),
    });
    if let Ok(path) = diagnostics_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(existing) = fs::read_to_string(&path) {
            let lines = existing.lines().collect::<Vec<_>>();
            if lines.len() > 500 {
                let retained = lines[lines.len() - 400..].join("\n") + "\n";
                let _ = fs::write(&path, retained);
            }
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{}", entry);
        }
    }
    if let Ok(path) = diagnostics_state_path() {
        let _ = fs::write(path, json!({ "key": key, "at": now_ms() }).to_string());
    }
}

pub(crate) fn append_custom_diagnostic(level: &str, kind: &str, message: &str, connector: &Value) {
    let (online, heartbeat_fresh, age, lifecycle) = connector_observation(connector);
    let entry = json!({
        "at": now_ms(),
        "level": level,
        "kind": kind,
        "message": message,
        "online": online,
        "heartbeatFresh": heartbeat_fresh,
        "heartbeatAgeMs": if age == u64::MAX { Value::Null } else { json!(age) },
        "lifecycle": lifecycle,
        "version": connector.get("version").cloned().unwrap_or(Value::Null),
        "activeThreads": connector.get("activeThreads").and_then(Value::as_array).map(|items| items.len()).unwrap_or(0),
    });
    if let Ok(path) = diagnostics_path() {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{}", entry);
        }
    }
}

fn recent_diagnostics(limit: usize) -> Vec<Value> {
    let Ok(path) = diagnostics_path() else {
        return Vec::new();
    };
    let Ok(file) = fs::File::open(path) else {
        return Vec::new();
    };
    let lines = BufReader::new(file).lines().flatten().collect::<Vec<_>>();
    let mut entries = Vec::new();
    for line in lines.into_iter().rev().take(limit) {
        if let Ok(value) = serde_json::from_str::<Value>(&line) {
            entries.push(value);
        }
    }
    entries.reverse();
    entries
}

#[derive(Default)]
struct UsageTotals {
    input: u64,
    cached_input: u64,
    output: u64,
    reasoning: u64,
    total: u64,
    sessions: u64,
}

/// Last cumulative usage per Codex session file, with the file's size and
/// modified time. Reading every rollout in full (16 GB in 700+ files) every
/// 30 s kept a CPU core busy; now an unchanged file costs one stat and a
/// changed one only its tail.
type UsageCache = HashMap<PathBuf, (u64, SystemTime, Option<Value>)>;
static USAGE_CACHE: OnceLock<Mutex<UsageCache>> = OnceLock::new();
const USAGE_TAIL_BYTES: u64 = 2 * 1024 * 1024;

/// The usage in the last token_count record of `text`. Newer Codex sessions
/// expose the cumulative total; older records only the last turn's usage.
fn latest_token_usage(text: &str) -> Option<Value> {
    text.lines().rev().find_map(|line| {
        if !line.contains("\"token_count\"") {
            return None;
        }
        let value = serde_json::from_str::<Value>(line).ok()?;
        let payload = value.get("payload")?;
        if payload.get("type")?.as_str()? != "token_count" {
            return None;
        }
        let info = payload.get("info")?;
        info.get("total_token_usage")
            .or_else(|| info.get("last_token_usage"))
            .cloned()
    })
}

fn file_token_usage(path: &PathBuf, len: u64) -> Option<Value> {
    let mut file = fs::File::open(path).ok()?;
    if len > USAGE_TAIL_BYTES {
        file.seek(SeekFrom::Start(len - USAGE_TAIL_BYTES)).ok()?;
        let mut tail = Vec::new();
        Read::by_ref(&mut file)
            .take(USAGE_TAIL_BYTES)
            .read_to_end(&mut tail)
            .ok()?;
        if let Some(usage) = latest_token_usage(&String::from_utf8_lossy(&tail)) {
            return Some(usage);
        }
        file.seek(SeekFrom::Start(0)).ok()?;
    }
    let mut latest = None;
    for line in BufReader::new(file).lines().flatten() {
        if let Some(usage) = latest_token_usage(&line) {
            latest = Some(usage);
        }
    }
    latest
}

fn scan_usage_dir(
    path: &PathBuf,
    totals: &mut UsageTotals,
    cache: &mut UsageCache,
    seen: &mut HashSet<PathBuf>,
) {
    let Ok(entries) = fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        let child = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            scan_usage_dir(&child, totals, cache, seen);
            continue;
        }
        if child.extension().and_then(|v| v.to_str()) != Some("jsonl") {
            continue;
        }
        let len = meta.len();
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        seen.insert(child.clone());
        let usage = match cache.get(&child) {
            Some((cached_len, cached_modified, usage))
                if *cached_len == len && *cached_modified == modified =>
            {
                usage.clone()
            }
            _ => {
                let usage = file_token_usage(&child, len);
                cache.insert(child.clone(), (len, modified, usage.clone()));
                usage
            }
        };
        let Some(usage) = usage else { continue };
        let count = |key: &str| usage.get(key).and_then(Value::as_u64).unwrap_or(0);
        totals.sessions += 1;
        totals.input += count("input_tokens");
        totals.cached_input += count("cached_input_tokens");
        totals.output += count("output_tokens");
        totals.reasoning += count("reasoning_output_tokens");
        totals.total += count("total_tokens");
    }
}

fn codex_usage() -> Value {
    let root = std::env::var("CODEX_HOME")
        .ok()
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|path| path.join(".codex")));
    let mut totals = UsageTotals::default();
    if let Some(root) = root {
        let mut cache = USAGE_CACHE
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut seen = HashSet::new();
        scan_usage_dir(&root.join("sessions"), &mut totals, &mut cache, &mut seen);
        cache.retain(|path, _| seen.contains(path));
    }
    json!({ "inputTokens": totals.input, "cachedInputTokens": totals.cached_input,
        "outputTokens": totals.output, "reasoningOutputTokens": totals.reasoning,
        "totalTokens": totals.total, "sessionCount": totals.sessions, "updatedAt": now_ms() })
}

pub(crate) fn connector_status_is_running(status: &Value, now: u64) -> bool {
    let lifecycle = status
        .get("lifecycle")
        .and_then(Value::as_str)
        .unwrap_or("");
    if matches!(lifecycle, "offline" | "stopped" | "draining") {
        return false;
    }
    status
        .get("updatedAt")
        .and_then(Value::as_u64)
        .is_some_and(|updated_at| updated_at > 0 && now.saturating_sub(updated_at) <= 15_000)
}

pub(crate) fn connector_is_running() -> bool {
    connector_status_is_running(&connector_status(), now_ms())
}

fn start_connector_task() -> Result<(), String> {
    embedded_engine::ensure_engine_running()
}

pub(crate) fn autostart_enabled() -> bool {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN_KEY)
        .ok()
        .and_then(|key| key.get_value::<String, _>(RUN_VALUE).ok())
        .is_some()
}

#[tauri::command]
fn get_state(state: State<AppState>) -> Result<DesktopState, String> {
    let connector = connector_status();
    record_connector_observation(&connector);
    let autostart = autostart_enabled();
    let runtime = lock_runtime(&state.0)?;
    let connection_mode = connector_config_path()
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .map(|config| {
            if config["directOnly"] == true {
                "direct"
            } else {
                "server"
            }
        })
        .unwrap_or("server")
        .to_string();
    Ok(DesktopState {
        authenticated: runtime.secrets.session.is_some(),
        connection_mode,
        engine_mode: embedded_engine::engine_mode_name().to_string(),
        server: runtime.server.clone(),
        device_id: runtime.secrets.identity.device_id.clone(),
        profile: runtime
            .secrets
            .session
            .as_ref()
            .map(|session| session.profile.clone()),
        autostart,
        desktop_notifications: notifications::notifications_enabled(),
        connector,
        awaiting_shared_key: runtime.secrets.awaiting_shared_key,
        key_holders: runtime.key_holders.clone(),
    })
}

#[tauri::command]
fn diagnostics() -> Result<Value, String> {
    let connector = connector_status();
    record_connector_observation(&connector);
    let (online, heartbeat_fresh, age, lifecycle) = connector_observation(&connector);
    let status_file_ok =
        connector.get("updatedAt").is_some() || connector.get("updated_at").is_some();
    let bundled = embedded_engine::bundled_dir().is_some();
    Ok(json!({
        "current": connector,
        "engineMode": embedded_engine::engine_mode_name(),
        "checks": [
            { "name": "运行架构", "ok": true, "message": if bundled { "一体化内置引擎" } else { "外部计划任务引擎" } },
            { "name": "内置引擎心跳", "ok": online && heartbeat_fresh, "message": if online && heartbeat_fresh { "心跳正常" } else { "心跳缺失或已过期" } },
            { "name": "状态文件", "ok": status_file_ok, "message": if status_file_ok { "状态文件可读" } else { "尚未发现引擎状态" } },
            { "name": "生命周期", "ok": lifecycle == "running", "message": format!("当前为 {lifecycle}") },
        ],
        "heartbeatAgeMs": if age == u64::MAX { Value::Null } else { json!(age) },
        "entries": recent_diagnostics(100),
    }))
}

#[tauri::command]
fn clear_diagnostics() -> Result<(), String> {
    if let Ok(path) = diagnostics_path() {
        let _ = fs::remove_file(path);
    }
    if let Ok(path) = diagnostics_state_path() {
        let _ = fs::remove_file(path);
    }
    Ok(())
}

#[tauri::command]
async fn usage() -> Result<Value, String> {
    run_blocking(|| Ok(codex_usage())).await
}

#[tauri::command]
async fn begin_login(state: State<'_, AppState>) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || begin_login_runtime(&shared)).await
}

#[cfg(test)]
mod login_flow_tests {
    use super::*;
    use std::net::TcpStream;
    use std::sync::mpsc;

    fn pending(callback: Option<CallbackResult>) -> PendingLogin {
        PendingLogin {
            verifier: "test-verifier".into(),
            state: "expected-state".into(),
            callback: Arc::new(Mutex::new(callback)),
            expires_at: Instant::now() + Duration::from_secs(30),
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }

    #[test]
    fn callback_ignores_unrelated_requests_and_requires_the_original_state() {
        for line in [
            "GET /favicon.ico HTTP/1.1",
            "GET /callback?state=wrong&code=test HTTP/1.1",
            "GET /callback?state=expected-state HTTP/1.1",
            "POST /callback?state=expected-state&code=test HTTP/1.1",
        ] {
            assert!(login_callback(line, "expected-state").is_none());
        }
        let value = login_callback(
            "GET /callback?state=expected-state&code=test%2Bcode HTTP/1.1",
            "expected-state",
        )
        .unwrap();
        assert_eq!(value.code.as_deref(), Some("test+code"));
        assert!(
            login_callback(
                "GET /callback?state=expected-state&error=access_denied HTTP/1.1",
                "expected-state"
            )
            .unwrap()
            .error
            .is_some()
        );
    }

    #[test]
    fn loopback_listener_survives_favicon_and_accepts_the_real_callback() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let slot = Arc::new(Mutex::new(None));
        listen_for_callback(
            listener,
            slot.clone(),
            "expected-state".into(),
            Arc::new(AtomicBool::new(false)),
        );
        let send = |path: &str| {
            let mut stream = TcpStream::connect(address).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            stream
                .write_all(format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n").as_bytes())
                .unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).unwrap();
            response
        };
        assert!(send("/favicon.ico").starts_with("HTTP/1.1 400"));
        assert!(slot.lock().unwrap().is_none());
        assert!(send("/callback?code=real-code&state=expected-state").starts_with("HTTP/1.1 200"));
        assert_eq!(
            slot.lock().unwrap().as_ref().unwrap().code.as_deref(),
            Some("real-code")
        );
    }

    #[test]
    fn oauth_redemption_does_not_lock_the_ui_repeat_the_code_or_apply_a_cancelled_login() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let pending = pending(Some(CallbackResult {
            code: Some("test-code".into()),
            state: Some("expected-state".into()),
            error: None,
        }));
        let shared = Arc::new(Mutex::new(Runtime {
            server,
            secrets: SecretFile {
                identity: Identity::generate(),
                session: None,
                awaiting_shared_key: false,
                key_account_id: None,
            },
            pending_login: Some(pending),
            key_holders: Vec::new(),
        }));
        let (received_tx, received_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let fake_server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut buffer = [0; 8192];
            let read = stream.read(&mut buffer).unwrap();
            assert!(
                String::from_utf8_lossy(&buffer[..read])
                    .starts_with("POST /api/v2/session/oauth/complete ")
            );
            received_tx.send(()).unwrap();
            release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
            let body = json!({ "session": { "accountId": "test-account", "accessToken": "test-access", "refreshToken": "test-refresh", "expiresAt": now_ms() + 60000 }, "profile": {} }).to_string();
            stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
        });
        let in_flight = shared.clone();
        let redeeming = thread::spawn(move || poll_login_runtime(&in_flight));
        received_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            shared.try_lock().is_ok(),
            "UI state remains available while OAuth is pending"
        );
        assert_eq!(poll_login_runtime(&shared).unwrap()["status"], "pending");
        finish_pending_login(&shared, "a-previous-login").unwrap();
        assert!(shared.lock().unwrap().pending_login.is_some());
        finish_pending_login(&shared, "expected-state").unwrap();
        release_tx.send(()).unwrap();
        assert_eq!(redeeming.join().unwrap().unwrap_err(), "登录已取消");
        fake_server.join().unwrap();
        assert!(shared.lock().unwrap().secrets.session.is_none());
    }
}

fn begin_login_runtime(shared: &Mutex<Runtime>) -> Result<Value, String> {
    let server = lock_runtime(shared)?.server.clone();
    let mut verifier_bytes = [0u8; 48];
    OsRng.fill_bytes(&mut verifier_bytes);
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(verifier_bytes);
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode(Sha256::digest(verifier.as_bytes()));
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|error| format!("无法建立本机登录回调：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let response = request(
        "POST",
        &format!("{server}/api/v2/session/oauth/authorization"),
        None,
        Some(json!({ "codeChallenge": challenge, "redirectUri": redirect_uri })),
    )?;
    let authorization_url = field(&response, "authorizationUrl")?;
    let parsed_auth_url = Url::parse(&authorization_url)
        .map_err(|_| "登录授权地址格式无效".to_string())?;
    let allowed_auth_url = match parsed_auth_url.scheme() {
        "https" => true,
        "http" => matches!(parsed_auth_url.host_str(), Some("127.0.0.1" | "localhost")),
        _ => false,
    };
    if !allowed_auth_url {
        return Err("拒绝打开非安全的登录授权地址".into());
    }
    let bridge_state = field(&response, "state")?;
    let callback = Arc::new(Mutex::new(None));
    let cancelled = Arc::new(AtomicBool::new(false));
    listen_for_callback(
        listener,
        callback.clone(),
        bridge_state.clone(),
        cancelled.clone(),
    );
    let pending = PendingLogin {
        verifier,
        state: bridge_state,
        callback,
        expires_at: Instant::now() + Duration::from_secs(300),
        cancelled,
    };
    {
        let mut runtime = lock_runtime(shared)?;
        if let Some(previous) = runtime.pending_login.take() {
            previous.cancelled.store(true, Ordering::Relaxed);
        }
        runtime.pending_login = Some(pending.clone());
    }
    if let Err(error) = open::that(&authorization_url) {
        finish_pending_login(shared, &pending.state)?;
        return Err(format!("无法打开浏览器：{error}"));
    }
    Ok(json!({ "status": "browser_opened", "authorizationUrl": authorization_url }))
}

fn login_callback(request_line: &str, expected_state: &str) -> Option<CallbackResult> {
    let mut parts = request_line.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let parsed = Url::parse(&format!("http://127.0.0.1{}", parts.next()?)).ok()?;
    if parsed.path() != "/callback" {
        return None;
    }
    let get = |name: &str| {
        parsed
            .query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
    };
    let callback = CallbackResult {
        code: get("code"),
        state: get("state"),
        error: get("error"),
    };
    if callback.state.as_deref() != Some(expected_state)
        || (callback.code.as_deref().unwrap_or("").is_empty() && callback.error.is_none())
    {
        return None;
    }
    Some(callback)
}

fn listen_for_callback(
    listener: TcpListener,
    result: Arc<Mutex<Option<CallbackResult>>>,
    expected_state: String,
    cancelled: Arc<AtomicBool>,
) {
    thread::spawn(move || {
        let _ = listener.set_nonblocking(true);
        let deadline = Instant::now() + Duration::from_secs(300);
        while Instant::now() < deadline && !cancelled.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut buffer = [0u8; 8192];
                    let read = stream.read(&mut buffer).unwrap_or(0);
                    let request_line = String::from_utf8_lossy(&buffer[..read])
                        .lines()
                        .next()
                        .unwrap_or("")
                        .to_string();
                    let Some(callback) = login_callback(&request_line, &expected_state) else {
                        let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        continue;
                    };
                    if cancelled.load(Ordering::Relaxed) {
                        return;
                    }
                    if let Ok(mut slot) = result.lock() {
                        *slot = Some(callback);
                    }
                    let html = "<!doctype html><meta charset=utf-8><title>khLink</title><style>body{font-family:system-ui;margin:80px;text-align:center;color:#18201d}h1{font-size:28px}</style><h1>授权已收到</h1><p>请返回 khLink 查看登录结果，可以关闭此页面。</p>";
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        html.len(),
                        html
                    );
                    let _ = stream.write_all(response.as_bytes());
                    return;
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(100))
                }
                Err(_) => return,
            }
        }
    });
}

#[tauri::command]
async fn poll_login(state: State<'_, AppState>) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || poll_login_runtime(&shared)).await
}

fn finish_pending_login(shared: &Mutex<Runtime>, expected_state: &str) -> Result<(), String> {
    let mut runtime = lock_runtime(shared)?;
    if runtime
        .pending_login
        .as_ref()
        .is_some_and(|current| current.state == expected_state)
    {
        if let Some(pending) = runtime.pending_login.take() {
            pending.cancelled.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
fn cancel_login(state: State<AppState>) -> Result<(), String> {
    let mut runtime = lock_runtime(&state.0)?;
    if let Some(pending) = runtime.pending_login.take() {
        pending.cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

fn poll_login_runtime(shared: &Mutex<Runtime>) -> Result<Value, String> {
    let pending = {
        let runtime = lock_runtime(shared)?;
        runtime
            .pending_login
            .clone()
            .ok_or_else(|| "没有等待中的登录".to_string())?
    };
    if Instant::now() >= pending.expires_at {
        finish_pending_login(shared, &pending.state)?;
        return Err("授权已超时，请重新点击登录".into());
    }
    let callback = pending
        .callback
        .lock()
        .map_err(|_| "回调状态失效".to_string())?
        .take();
    let Some(callback) = callback else {
        return Ok(json!({ "status": "pending" }));
    };
    let completed = complete_login_runtime(shared, &pending, callback);
    if completed.is_err() {
        finish_pending_login(shared, &pending.state)?;
    }
    completed
}

fn complete_login_runtime(
    shared: &Mutex<Runtime>,
    pending: &PendingLogin,
    callback: CallbackResult,
) -> Result<Value, String> {
    if let Some(error) = callback.error {
        return Err(format!("授权被拒绝：{error}"));
    }
    if callback.state.as_deref() != Some(&pending.state) {
        return Err("登录 state 校验失败".into());
    }
    let code = callback
        .code
        .ok_or_else(|| "登录回调缺少授权码".to_string())?;
    let (server, identity) = {
        let runtime = lock_runtime(shared)?;
        (runtime.server.clone(), runtime.secrets.identity.clone())
    };
    let public_key = identity.public_key()?;
    let device_name = hostname::get()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let response = request(
        "POST",
        &format!("{server}/api/v2/session/oauth/complete"),
        None,
        Some(json!({
            "state": pending.state, "code": code, "codeVerifier": pending.verifier,
            "deviceId": identity.device_id, "deviceName": device_name, "publicKey": public_key,
        })),
    )?;
    let session_value = response
        .get("session")
        .ok_or_else(|| "登录响应缺少会话".to_string())?;
    let session = Session {
        account_id: field(session_value, "accountId")?,
        access_token: field(session_value, "accessToken")?,
        refresh_token: field(session_value, "refreshToken")?,
        expires_at: session_value
            .get("expiresAt")
            .and_then(Value::as_u64)
            .ok_or_else(|| "登录响应缺少 expiresAt".to_string())?,
        profile: response.get("profile").cloned().unwrap_or(Value::Null),
    };
    {
        let mut runtime = lock_runtime(shared)?;
        if pending.cancelled.load(Ordering::Relaxed)
            || !runtime
                .pending_login
                .as_ref()
                .is_some_and(|current| current.state == pending.state)
        {
            return Err("登录已取消".into());
        }
        if runtime.secrets.key_account_id.as_deref().is_some_and(|id| id != session.account_id) {
            let mut account_key = [0u8; 32];
            OsRng.fill_bytes(&mut account_key);
            runtime.secrets.identity.account_key = B64.encode(account_key);
        }
        runtime.secrets.key_account_id = Some(session.account_id.clone());
        runtime.secrets.session = Some(session);
        runtime.secrets.awaiting_shared_key =
            response.get("keyPending").and_then(Value::as_bool) == Some(true);
        runtime.pending_login = None;
        save_runtime(&runtime)?;
    }
    if !adopt_shared_key(shared, Duration::from_secs(90))? {
        return Ok(json!({ "status": "complete", "keyPending": true, "connectorError": SHARED_KEY_WAITING }));
    }
    let connector = provision_connector_runtime(shared).and_then(|value| {
        activate_account_connector()?;
        Ok(value)
    });
    Ok(match connector {
        Ok(value) => json!({ "status": "complete", "connector": value }),
        Err(error) => json!({ "status": "complete", "connectorError": error }),
    })
}

#[tauri::command]
async fn ensure_connector(state: State<'_, AppState>) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || {
        if !adopt_shared_key(&shared, Duration::from_secs(10))? {
            return Ok(json!({ "configured": false, "keyPending": true, "message": SHARED_KEY_WAITING }));
        }
        let matches = {
            let runtime = lock_runtime(&shared)?;
            connector_config_matches(&runtime)
        } && connector_status()["lifecycle"] != "login_required";
        let provisioned = if matches {
            json!({ "configured": true, "unchanged": true })
        } else {
            provision_connector_runtime(&shared)?
        };
        activate_account_connector()?;
        Ok(provisioned)
    })
    .await
}

#[tauri::command]
async fn account(state: State<'_, AppState>) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || {
        let (server, token) = request_context(&shared)?;
        let result = request(
            "GET",
            &format!("{server}/api/v2/account"),
            Some(&token),
            None,
        );
        if result.as_ref().is_err_and(|error| error.contains("(401)")) {
            let can_retry = {
                let mut runtime = lock_runtime(&shared)?;
                if let Some(session) = runtime.secrets.session.as_mut() {
                    if session.access_token == token && !session.refresh_token.is_empty() {
                        session.expires_at = 0;
                        true
                    } else if session.access_token != token && !session.access_token.is_empty() {
                        // Another concurrent request already refreshed the token; retry once with it.
                        true
                    } else {
                        false
                    }
                } else {
                    false
                }
            };
            if can_retry {
                let (retry_server, refreshed_token) = request_context(&shared)?;
                let retry_result = request(
                    "GET",
                    &format!("{retry_server}/api/v2/account"),
                    Some(&refreshed_token),
                    None,
                );
                if retry_result.as_ref().is_err_and(|error| error.contains("(401)")) {
                    let mut runtime = lock_runtime(&shared)?;
                    if runtime
                        .secrets
                        .session
                        .as_ref()
                        .is_some_and(|session| session.access_token == refreshed_token)
                    {
                        runtime.secrets.session = None;
                        save_runtime(&runtime)?;
                    }
                }
                return retry_result;
            }
            let mut runtime = lock_runtime(&shared)?;
            if runtime
                .secrets
                .session
                .as_ref()
                .is_some_and(|session| session.access_token == token)
            {
                runtime.secrets.session = None;
                save_runtime(&runtime)?;
            }
        }
        result
    })
    .await
}

#[tauri::command]
async fn create_pairing(state: State<'_, AppState>) -> Result<PairingView, String> {
    let shared = state.0.clone();
    run_blocking(move || {
        let (server, token) = request_context(&shared)?;
        let response = request(
            "POST",
            &format!("{server}/api/v2/pairing"),
            Some(&token),
            Some(json!({})),
        )?;
        let id = field(&response, "id")?;
        let secret = field(&response, "secret")?;
        let expires_at = response
            .get("expiresAt")
            .and_then(Value::as_u64)
            .ok_or_else(|| "配对响应缺少 expiresAt".to_string())?;
        let payload = format!(
            "khlink://pair?v=2&server={}&id={}&secret={}&expiresAt={}",
            url::form_urlencoded::byte_serialize(server.as_bytes()).collect::<String>(),
            id,
            secret,
            expires_at
        );
        let code =
            QrCode::new(payload.as_bytes()).map_err(|error| format!("二维码生成失败：{error}"))?;
        let qr_svg = code
            .render::<svg::Color>()
            .min_dimensions(256, 256)
            .dark_color(svg::Color("#16201c"))
            .light_color(svg::Color("#ffffff"))
            .build();
        Ok(PairingView {
            id,
            secret,
            expires_at,
            payload,
            qr_svg,
        })
    })
    .await
}

pub(crate) fn direct_control_credentials() -> Result<(u64, String), String> {
    let directory = connector_config_path()?
        .parent()
        .ok_or("连接器目录无效")?
        .to_path_buf();
    let control: Value = serde_json::from_str(
        &fs::read_to_string(directory.join("direct-control.json"))
            .map_err(|_| "请启动支持本地工作台的新版本连接器".to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let port = control
        .get("port")
        .and_then(Value::as_u64)
        .filter(|p| *p > 0 && *p <= 65535)
        .ok_or("本机控制端口无效")?;
    let token = String::from_utf8(unprotect(
        &B64.decode(field(&control, "protected")?)
            .map_err(|e| e.to_string())?,
    )?)
    .map_err(|e| e.to_string())?;
    Ok((port, token))
}

fn direct_request(method: &str, route: &str, body: Option<Value>) -> Result<Value, String> {
    let (port, token) = direct_control_credentials()?;
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(if method == "GET" { 3 } else { 50 }))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client
        .request(
            reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?,
            format!("http://127.0.0.1:{port}{route}"),
        )
        .bearer_auth(token);
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request
        .send()
        .map_err(|e| format!("本机直连控制暂不可用：{e}"))?;
    let success = response.status().is_success();
    let value: Value = response.json().map_err(|e| e.to_string())?;
    if !success {
        return Err(value
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("直连操作失败")
            .to_string());
    }
    Ok(value)
}

fn activate_account_connector() -> Result<(), String> {
    start_connector_task()?;
    let deadline = Instant::now() + Duration::from_secs(20);
    while !connector_is_running() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(200));
    }
    direct_request("POST", "/server", Some(json!({})))?;
    Ok(())
}

pub(crate) fn ensure_local_engine_config(shared: &Mutex<Runtime>) -> Result<(), String> {
    let config_path = connector_config_path()?;
    if config_path.exists() {
        return Ok(());
    }
    let runtime = lock_runtime(shared)?;
    let identity = &runtime.secrets.identity;
    let protected = B64.encode(protect(
        &serde_json::to_vec(&json!({ "accountKey": identity.account_key, "refreshToken": null }))
            .map_err(|e| e.to_string())?,
    )?);
    let bytes = serde_json::to_vec_pretty(&json!({
        "protocolVersion": 2,
        "directOnly": true,
        "serverUrl": DEFAULT_SERVER,
        "accountId": format!("direct:{}", identity.device_id),
        "deviceId": identity.device_id,
        "deviceName": hostname::get().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|_| "电脑".to_string()),
        "workspace": std::env::var("USERPROFILE").unwrap_or_else(|_| "C:\\".to_string()),
        "protected": protected
    }))
    .map_err(|e| e.to_string())?;
    write_file_atomic(&config_path, &bytes).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn restart_engine() -> Result<Value, String> {
    run_blocking(embedded_engine::restart_engine).await
}

#[tauri::command]
async fn quit_all(app: tauri::AppHandle) -> Result<(), String> {
    let close_app = app.clone();
    run_blocking(move || {
        close_app.state::<workbench_terminal::Terminals>().close_all();
        embedded_engine::stop_engine_for_exit();
        Ok(())
    })
    .await?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
async fn direct_begin(state: State<'_, AppState>, stun: bool) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || {
        ensure_local_engine_config(&shared)?;
        start_connector_task()?;
        let deadline = Instant::now() + Duration::from_secs(20);
        while !connector_is_running() && Instant::now() < deadline { std::thread::sleep(Duration::from_millis(200)); }
        with_direct_qr(direct_request("POST", "/offer", Some(json!({ "stun": stun })))?)
    }).await
}

#[tauri::command]
async fn direct_status(qr: Option<bool>) -> Result<Value, String> {
    run_blocking(move || {
        let value = direct_request("GET", "/status", None)?;
        if qr == Some(true) && value.get("payload").and_then(Value::as_str).is_some() {
            with_direct_qr(value)
        } else {
            Ok(value)
        }
    })
    .await
}

fn with_direct_qr(mut value: Value) -> Result<Value, String> {
    let payload = field(&value, "payload")?;
    let code = qrcode::QrCode::with_error_correction_level(payload.as_bytes(), qrcode::EcLevel::L)
        .map_err(|e| format!("二维码生成失败：{e}"))?;
    value["qrSvg"] = Value::String(
        code.render::<qrcode::render::svg::Color>()
            .min_dimensions(512, 512)
            .build(),
    );
    Ok(value)
}
#[tauri::command]
async fn direct_answer(payload: String) -> Result<Value, String> {
    run_blocking(move || direct_request("POST", "/answer", Some(json!({ "payload": payload }))))
        .await
}
#[tauri::command]
async fn direct_cancel() -> Result<Value, String> {
    run_blocking(|| direct_request("POST", "/cancel", Some(json!({})))).await
}
#[tauri::command]
async fn direct_server() -> Result<Value, String> {
    run_blocking(|| direct_request("POST", "/server", Some(json!({})))).await
}

#[tauri::command]
async fn pairing_status(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || {
        let (server, token) = request_context(&shared)?;
        request(
            "GET",
            &format!("{server}/api/v2/pairing/{id}"),
            Some(&token),
            None,
        )
    })
    .await
}

fn pairing_envelope(
    identity: &Identity,
    pairing_id: &str,
    device_id: &str,
    phone_public_key: &str,
) -> Result<String, String> {
    let private = StaticSecret::from(decode_32(&identity.private_key)?);
    let phone_public = PublicKey::from(decode_32(phone_public_key)?);
    let shared = private.diffie_hellman(&phone_public);
    let mut hasher = Sha256::new();
    hasher.update(b"KH Link pairing v2");
    hasher.update(shared.as_bytes());
    hasher.update(pairing_id.as_bytes());
    let key_bytes = hasher.finalize();
    let cipher = XChaCha20Poly1305::new(Key::from_slice(&key_bytes));
    let mut nonce = [0u8; 24];
    OsRng.fill_bytes(&mut nonce);
    let aad = format!("kh-link-pairing-v2|{pairing_id}|{device_id}");
    let account_key = B64
        .decode(&identity.account_key)
        .map_err(|_| "账户主密钥无效".to_string())?;
    let encrypted = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: &account_key,
                aad: aad.as_bytes(),
            },
        )
        .map_err(|_| "账户主密钥包装失败".to_string())?;
    Ok(json!({
        "version": 2,
        "algorithm": "X25519-XChaCha20-Poly1305",
        "desktopPublicKey": identity.public_key()?,
        "nonce": B64.encode(nonce),
        "ciphertext": B64.encode(encrypted),
    })
    .to_string())
}

#[tauri::command]
async fn confirm_pairing(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || {
        let (server, token) = request_context(&shared)?;
        let identity = {
            let runtime = lock_runtime(&shared)?;
            runtime.secrets.identity.clone()
        };
        let status = request(
            "GET",
            &format!("{server}/api/v2/pairing/{id}"),
            Some(&token),
            None,
        )?;
        if status.get("status").and_then(Value::as_str) != Some("pending") {
            return Err("手机尚未提交配对申请".into());
        }
        let device_id = field(&status, "deviceId")?;
        let public_key = field(&status, "publicKey")?;
        let envelope = pairing_envelope(&identity, &id, &device_id, &public_key)?;
        request(
            "POST",
            &format!("{server}/api/v2/pairing/{id}/confirm"),
            Some(&token),
            Some(json!({ "keyEnvelope": envelope })),
        )
    })
    .await
}

#[tauri::command]
async fn revoke_device(state: State<'_, AppState>, device_id: String) -> Result<Value, String> {
    let shared = state.0.clone();
    run_blocking(move || {
        let (server, token) = request_context(&shared)?;
        request(
            "POST",
            &format!("{server}/api/v2/devices/revoke"),
            Some(&token),
            Some(json!({ "deviceId": device_id })),
        )
    })
    .await
}

#[tauri::command]
fn logout(state: State<AppState>) -> Result<(), String> {
    let mut runtime = lock_runtime(&state.0)?;
    runtime.secrets.session = None;
    runtime.secrets.awaiting_shared_key = false;
    runtime.key_holders.clear();
    if let Some(pending) = runtime.pending_login.take() {
        pending.cancelled.store(true, Ordering::Relaxed);
    }
    save_runtime(&runtime)
}

#[tauri::command]
async fn set_autostart(enabled: bool) -> Result<bool, String> {
    run_blocking(move || {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(RUN_KEY)
            .map_err(|error| format!("无法修改开机启动：{error}"))?;
        if enabled {
            let path = std::env::current_exe().map_err(|error| error.to_string())?;
            key.set_value(RUN_VALUE, &format!("\"{}\" --background", path.display()))
                .map_err(|error| error.to_string())?;
        } else {
            let _ = key.delete_value(RUN_VALUE);
        }
        embedded_engine::sync_engine_autostart(enabled);
        Ok(autostart_enabled())
    })
    .await
}

#[tauri::command]
fn set_notifications(enabled: bool) -> Result<bool, String> {
    notifications::set_notifications_enabled(enabled)
}

#[tauri::command]
fn set_muted_threads(ids: Vec<String>) -> Result<Vec<String>, String> {
    notifications::set_muted_threads(ids)
}

#[tauri::command]
fn take_pending_focus_thread() -> Option<String> {
    notifications::take_pending_focus_thread()
}

static UPDATE_AVAILABLE: AtomicBool = AtomicBool::new(false);

#[tauri::command]
async fn connector_update_check() -> Result<Value, String> {
    let info = run_blocking(connector_update::check).await?;
    let connector = info["bundled"] == true && info["available"] == true;
    let desktop = info["desktop"]["available"] == true && info["desktop"]["url"].as_str().is_some_and(|s| !s.is_empty());
    UPDATE_AVAILABLE.store(connector || desktop, Ordering::Relaxed);
    Ok(info)
}

// A launched desktop installer replaces the connector as well. Keep the
// slot closed until this process exits, including the 350ms UI hand-off.
static WINDOWS_UPDATE: Mutex<bool> = Mutex::new(false);

fn apply_windows_update(
    slot: &Mutex<bool>,
    apply: impl FnOnce() -> Result<Value, String>,
) -> Result<Value, String> {
    let mut launched = slot.try_lock().map_err(|err| match err {
        std::sync::TryLockError::WouldBlock => "正在安装更新，请稍候",
        std::sync::TryLockError::Poisoned(_) => "更新状态异常，请重新打开 khLink",
    })?;
    if *launched {
        return Err("桌面端正在重启更新，请稍候".into());
    }
    let result = apply()?;
    *launched = result["started"] == true;
    Ok(result)
}

#[tauri::command]
async fn connector_update_apply() -> Result<Value, String> {
    run_blocking(|| apply_windows_update(&WINDOWS_UPDATE, connector_update::apply)).await
}

#[tauri::command]
async fn desktop_update_download() -> Result<Value, String> {
    static DOWNLOADING: Mutex<()> = Mutex::new(());
    run_blocking(|| {
        let _guard = DOWNLOADING.lock().map_err(|_| "下载状态异常".to_string())?;
        connector_update::download_desktop()
    }).await
}

#[tauri::command]
async fn desktop_update_apply(app: tauri::AppHandle) -> Result<Value, String> {
    let progress_app = app.clone();
    let result = run_blocking(move || apply_windows_update(&WINDOWS_UPDATE, || {
        connector_update::apply_desktop_with_progress(|stage, percent| {
            let _ = progress_app.emit(
                "desktop-update-progress",
                json!({ "stage": stage, "percent": percent }),
            );
        })
    }))
    .await?;
    if result.get("started") == Some(&Value::Bool(true)) {
        // Let the frontend receive the reply and show the restart toast before
        // exiting so NSIS can overwrite kh-link-desktop.exe immediately.
        let exit_app = app.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(350));
            exit_app.state::<workbench_terminal::Terminals>().close_all();
            exit_app.exit(0);
        });
    }
    Ok(result)
}

// The only operation exposed to the webview is opening the local settings
// dialog. No grant, app name, file path or command comes from JavaScript.
#[tauri::command]
async fn open_remote_controls() -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};

    tauri::async_runtime::spawn_blocking(|| {
        let unavailable = "未找到手机授权工具，请安装完整的 Windows 桌面版";
        let install = std::env::current_exe().map_err(|_| unavailable)?;
        let scripts = install.parent().ok_or(unavailable)?.join("connector").join("scripts");
        let script = scripts.join("skydive-share.ps1");
        if !script.is_file() {
            return Err(unavailable);
        }
        let failed = "手机授权工具启动失败，请检查 Windows PowerShell 和连接器安装";
        let shell = PathBuf::from(std::env::var_os("SystemRoot").ok_or(failed)?)
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        let result = Command::new(shell)
            .args(desktop_startup::SKY_SCRIPT_ARGS)
            .arg(script)
            .arg("-ManageTrust")
            .current_dir(scripts)
            .creation_flags(0x08000000) // CREATE_NO_WINDOW, keep the native dialog visible.
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|_| failed)?;
        if result.success() { Ok(()) } else { Err(failed) }
    })
    .await
    .map_err(|_| "未能打开手机授权工具".to_owned())?
    .map_err(str::to_owned)
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|_| "链接无效".to_string())?;
    let allowed = matches!(
        parsed.host_str(),
        Some("khsci.com")
            | Some("www.khsci.com")
            | Some("khsci.vip")
            | Some("www.khsci.vip")
            | Some("antigravity.google")
    );
    if parsed.scheme() != "https" || !allowed {
        return Err("只允许打开 KH 官方 HTTPS 链接".into());
    }
    open::that(url).map_err(|error| error.to_string())
}

static NOTIFIED_TRAY_MINIMIZE: AtomicBool = AtomicBool::new(false);
static WEBVIEW_VISIBLE: AtomicBool = AtomicBool::new(true);
static TRAY_RECOVERY_LOCK: Mutex<()> = Mutex::new(());
static LAST_TRAY_REBUILD: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

fn tray_tooltip(waiting: usize, update: bool) -> String {
    let tip = if waiting > 0 {
        format!("khLink · {waiting} 个会话等你处理")
    } else {
        "khLink".to_string()
    };
    if update {
        format!("{tip} · 有可用更新，点击打开控制台")
    } else {
        tip
    }
}

fn owned_default_icon(app: &tauri::AppHandle) -> Option<tauri::image::Image<'static>> {
    app.default_window_icon()
        .map(|icon| tauri::image::Image::new_owned(icon.rgba().to_vec(), icon.width(), icon.height()))
}

fn build_main_tray_icon(
    app: &tauri::AppHandle,
    icon: Option<tauri::image::Image<'static>>,
    tooltip: &str,
) -> tauri::Result<tauri::tray::TrayIcon> {
    let show = MenuItem::with_id(app, "show", "打开 khLink", true, None::<&str>)?;
    let restart = MenuItem::with_id(app, "restart_engine", "重启内置后台引擎", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_ui = MenuItem::with_id(app, "quit", "关闭界面（保持手机连接）", true, None::<&str>)?;
    let quit_all_item = MenuItem::with_id(app, "quit_all", "完全退出 khLink", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &restart, &separator, &quit_ui, &quit_all_item])?;
    let mut builder = TrayIconBuilder::with_id("main");
    if let Some(icon) = icon {
        builder = builder.icon(icon);
    }
    builder
        .tooltip(tooltip)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                show_main_window(tray.app_handle());
            }
            _ => {}
        })
        .build(app)
}

/// Verify the `"main"` tray icon is still registered in the Windows Shell
/// notification area; if Shell/Explorer dropped it (or an icon/tooltip update
/// failed), cleanly remove the stale handle and re-register it.
/// Must be called from a background thread (never synchronously on the main UI thread).
fn ensure_main_tray_alive(
    app: &tauri::AppHandle,
    icon: Option<tauri::image::Image<'static>>,
    tooltip: &str,
    force: bool,
) -> bool {
    let Ok(_guard) = TRAY_RECOVERY_LOCK.lock() else {
        return false;
    };
    if !force {
        if let Some(tray) = app.tray_by_id("main") {
            // Shell can omit the rectangle of an icon hidden in the overflow area.
            if tray.set_tooltip(Some(tooltip)).is_ok() {
                return false;
            }
        }
        let slot = LAST_TRAY_REBUILD.get_or_init(|| Mutex::new(None));
        if let Ok(last) = slot.lock() {
            if last.is_some_and(|at| at.elapsed() < Duration::from_secs(30)) {
                return false;
            }
        }
    }
    // Drop the old handle before creating a fresh one so NIM_DELETE completes first.
    drop(app.remove_tray_by_id("main"));
    let target_icon = icon.or_else(|| owned_default_icon(app));
    if build_main_tray_icon(app, target_icon, tooltip).is_ok() {
        let slot = LAST_TRAY_REBUILD.get_or_init(|| Mutex::new(None));
        if let Ok(mut last) = slot.lock() {
            *last = Some(Instant::now());
        }
        let status = connector_status();
        append_custom_diagnostic(
            "warn",
            "tray_icon_restored",
            "检测到系统托盘图标丢失，已自动重新注册",
            &status,
        );
        return true;
    }
    false
}

/// WebView2 is never told that its window went to the tray or was minimized: it
/// keeps `document.hidden` false and repaints every animation at the display's
/// refresh rate. Pass the window's real state on whenever it changes.
pub(crate) fn sync_webview_visibility(window: &tauri::WebviewWindow) {
    let target = window.clone();
    // One thread, so that a hide and a show close together cannot cross.
    let _ = window.run_on_main_thread(move || {
        let visible =
            target.is_visible().unwrap_or(true) && !target.is_minimized().unwrap_or(false);
        if WEBVIEW_VISIBLE.swap(visible, Ordering::SeqCst) == visible {
            return;
        }
        let webview: &tauri::Webview = target.as_ref();
        let changed = if visible { webview.show() } else { webview.hide() };
        if changed.is_err() {
            WEBVIEW_VISIBLE.store(!visible, Ordering::SeqCst);
        }
    });
}

pub(crate) fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        sync_webview_visibility(&window);
        let _ = window.set_focus();
    }
}

pub(crate) fn hide_main_window_to_tray(window: &tauri::WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())?;
    sync_webview_visibility(window);
    let app = window.app_handle().clone();
    let first_hide = !NOTIFIED_TRAY_MINIMIZE.swap(true, Ordering::SeqCst);
    thread::spawn(move || {
        let status = connector_status();
        let waiting = waiting_sessions(&status);
        let update = UPDATE_AVAILABLE.load(Ordering::Relaxed);
        let icon = owned_default_icon(&app).map(|base| {
            if waiting > 0 || update {
                badged_icon(&base)
            } else {
                base
            }
        });
        let tip = tray_tooltip(waiting, update);
        ensure_main_tray_alive(&app, icon, &tip, false);
        if first_hide {
            notifications::notify_if_appropriate(
                "khLink 已最小化到托盘",
                "正在后台保持连接；左键托盘图标恢复，右键可退出。",
                None,
            );
        }
    });
    Ok(())
}

pub fn run() {
    if claude_profiles::headless() {
        return;
    }
    let launch_args: Vec<String> = std::env::args().collect();
    let focus_thread = notifications::parse_focus_thread_from_args(&launch_args);
    let background = launch_args.iter().any(|argument| argument == "--background")
        && focus_thread.is_none();
    #[cfg(windows)]
    let startup_lock = match desktop_startup::prepare(&launch_args, background) {
        desktop_startup::Launch::Start(lock) => lock,
        desktop_startup::Launch::Existing => return,
        desktop_startup::Launch::Blocked(error) => {
            let (kind, message) = error.diagnostic();
            append_custom_diagnostic("warn", kind, message, &Value::Null);
            if !background && error.can_show_notice() {
                desktop_startup::show_notice(message);
            }
            return;
        }
    };
    let app = tauri::Builder::default()
        .manage(AppState(Arc::new(Mutex::new(load_runtime()))))
        .manage(workbench_terminal::Terminals::default())
        .manage(workbench_html::HtmlPreviews::default())
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            show_main_window(app);
            if let Some(thread_id) = notifications::parse_focus_thread_from_args(&args) {
                let _ = app.emit("focus-thread", json!({ "threadId": thread_id }));
            }
        }))
        .invoke_handler(tauri::generate_handler![
            transcript::codex_transcript_meta,
            get_state,
            claude_profiles::claude_profiles,
            claude_profiles::claude_switch,
            claude_profiles::claude_rename,
            claude_profiles::claude_profile_manage,
            claude_profiles::claude_profile_create,
            claude_profiles::claude_profile_onboard,
            codex_profiles::codex_profiles,
            codex_profiles::codex_profile_create,
            codex_profiles::codex_profile_rename,
            codex_profiles::codex_profile_open,
            codex_profiles::codex_profile_manage,
            diagnostics,
            clear_diagnostics,
            usage,
            begin_login,
            poll_login,
            cancel_login,
            account,
            create_pairing,
            direct_begin,
            direct_status,
            direct_answer,
            direct_cancel,
            direct_server,
            pairing_status,
            confirm_pairing,
            revoke_device,
            logout,
            ensure_connector,
            restart_engine,
            quit_all,
            connector_update_check,
            connector_update_apply,
            desktop_update_download,
            desktop_update_apply,
            set_autostart,
            set_notifications,
            set_muted_threads,
            take_pending_focus_thread,
            usage_index::token_dashboard,
            phone_shell::phone_shell_state,
            phone_shell::phone_shell_set,
            phone_shell::phone_shell_allow,
            phone_shell::phone_shell_dismiss,
            workbench::workbench_request,
            workbench::workbench_start_events,
            workbench::workbench_open_path,
            workbench::workbench_file_info,
            workbench::workbench_focus_self,
            workbench::workbench_window_action,
            workbench::workbench_open_url,
            workbench::workbench_list_files,
            workbench::workbench_read_file,
            workbench_html::media_preview_open,
            workbench_html::html_preview_open,
            workbench_html::html_preview_close,
            workbench::workbench_git_diff,
            workbench::workbench_run_shell,
            workbench_terminal::terminal_open,
            workbench_terminal::terminal_write,
            workbench_terminal::terminal_resize,
            workbench_terminal::terminal_close,
            open_external,
            open_remote_controls,
        ])
        .setup(move |app| {
            notifications::set_pending_focus_thread(focus_thread);
            notifications::register_focus_protocol();
            embedded_engine::spawn_lifecycle_watchdog(
                app.state::<AppState>().0.clone(),
                app.handle().clone(),
            );
            app.on_menu_event(|app, event| match event.id.as_ref() {
                "show" => show_main_window(app),
                "restart_engine" => {
                    thread::spawn(|| {
                        let _ = embedded_engine::restart_engine();
                    });
                }
                "quit" => {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.hide();
                    }
                    let handle = app.clone();
                    thread::spawn(move || {
                        handle.state::<workbench_terminal::Terminals>().close_all();
                        handle.exit(0);
                    });
                }
                "quit_all" => {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.hide();
                    }
                    let handle = app.clone();
                    thread::spawn(move || {
                        handle.state::<workbench_terminal::Terminals>().close_all();
                        embedded_engine::stop_engine_for_exit();
                        handle.exit(0);
                    });
                }
                _ => {}
            });
            let base_icon = owned_default_icon(app.handle());
            if build_main_tray_icon(app.handle(), base_icon.clone(), "khLink").is_err() {
                append_custom_diagnostic(
                    "warn",
                    "tray_icon_startup_failed",
                    "暂时无法注册 khLink 托盘图标，稍后自动重试。",
                    &Value::Null,
                );
            }
            // A session waiting for the user (permission / question) marks the
            // tray icon with a dot, updates the tooltip, shows a native Windows
            // Toast notification when the window is in the background, and
            // periodically verifies/restores the tray icon if Windows Shell drops it.
            let badged = base_icon.as_ref().map(badged_icon);
            let notify_app = app.handle().clone();
            std::thread::spawn(move || {
                let mut shown = None;
                let mut tracker = notifications::TransitionTracker::new();
                let mut ticks: u64 = 0;
                loop {
                    ticks = ticks.wrapping_add(1);
                    let status = connector_status();
                    let waiting = waiting_sessions(&status);
                    let update = UPDATE_AVAILABLE.load(Ordering::Relaxed);
                    let current_icon = if waiting > 0 || update {
                        badged.clone().or_else(|| base_icon.clone())
                    } else {
                        base_icon.clone()
                    };
                    let tip = tray_tooltip(waiting, update);
                    if shown != Some((waiting, update)) {
                        shown = Some((waiting, update));
                        let updated = notify_app.tray_by_id("main").is_some_and(|tray| {
                            let icon_ok = current_icon
                                .as_ref()
                                .map(|img| tray.set_icon(Some(img.clone())).is_ok())
                                .unwrap_or(true);
                            let tip_ok = tray.set_tooltip(Some(tip.clone())).is_ok();
                            let vis_ok = tray.set_visible(true).is_ok();
                            icon_ok && tip_ok && vis_ok
                        });
                        if !updated {
                            ensure_main_tray_alive(&notify_app, current_icon.clone(), &tip, true);
                        }
                    } else if ticks % 6 == 0 {
                        ensure_main_tray_alive(&notify_app, current_icon.clone(), &tip, false);
                    }
                    let notices = tracker.observe(&status, notifications::now_ms_compat());
                    if !notices.is_empty() {
                        let is_active_window = notify_app
                            .get_webview_window("main")
                            .map(|w| {
                                w.is_visible().unwrap_or(false)
                                    && w.is_focused().unwrap_or(false)
                            })
                            .unwrap_or(false);
                        if !is_active_window {
                            for notice in notices {
                                notifications::notify_if_appropriate(
                                    &notice.title,
                                    &notice.body,
                                    Some(&notice.thread_id),
                                );
                            }
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_secs(5));
                }
            });
            if let Some(window) = app.get_webview_window("main") {
                if !background {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                sync_webview_visibility(&window);
                let hidden = window.clone();
                window.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = hide_main_window_to_tray(&hidden);
                    }
                    // Minimizing and restoring arrive as a resize.
                    WindowEvent::Resized(_) | WindowEvent::Focused(_) => {
                        sync_webview_visibility(&hidden)
                    }
                    _ => {}
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!());
    #[cfg(windows)]
    drop(startup_lock);
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            append_custom_diagnostic(
                "error",
                "desktop_startup_failed",
                &error.to_string(),
                &Value::Null,
            );
            #[cfg(windows)]
            if !background {
                desktop_startup::show_notice(
                    "khLink 启动失败。请重新打开 khLink。如果问题持续，启动错误已记录在本机诊断日志中。",
                );
            }
            return;
        }
    };
    app.run(|app_handle, event| {
        match event {
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
            tauri::RunEvent::Exit => {
                app_handle.state::<workbench_terminal::Terminals>().close_all();
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_and_connector_installations_share_one_slot_until_exit() {
        let slot = std::sync::Mutex::new(false);
        let install = || super::apply_windows_update(&slot, || Ok(json!({"updated":true})));
        let failure = super::apply_windows_update(&slot, || {
            assert!(install().unwrap_err().contains("正在安装"));
            Err("download failed".into())
        });
        assert_eq!(failure.unwrap_err(), "download failed");
        assert_eq!(install().unwrap()["updated"], true);
        let result = super::apply_windows_update(&slot, || Ok(json!({"started":true})));
        assert!(result.is_ok());
        assert!(install().unwrap_err().contains("重启"));
    }


    // 115 is only reachable through a VPN from China; the relay moved to khsci.vip.
    #[test]
    fn a_saved_115_relay_address_is_read_as_khsci_vip() {
        assert_eq!(DEFAULT_SERVER, "https://khsci.vip/fengzhu-bridge");
        assert_eq!(current_server("https://45.59.131.115/fengzhu-bridge/".into()), DEFAULT_SERVER);
        assert_eq!(current_server("https://khsci.vip/fengzhu-bridge".into()), DEFAULT_SERVER);
        assert_eq!(current_server("https://example.test/relay".into()), "https://example.test/relay");
    }

    // Wrapped by the connector's device-key.js (wrapAccountKey) for device
    // "pc-b" of account "acct-1": a joining computer must open it unchanged.
    #[test]
    fn opens_the_connectors_device_key_envelope() {
        let identity = Identity {
            device_id: "pc-b".into(),
            private_key: "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=".into(),
            account_key: B64.encode([1u8; 32]),
        };
        assert_eq!(identity.public_key().unwrap(), "V9tLNZ8jrl4Ubk4lEgVnBHIlBjSMFQwUdT0Mkz0E1CE=");
        let envelope = json!({
            "version": 3, "algorithm": "X25519-XChaCha20-Poly1305",
            "senderPublicKey": "H8vL5kcCbiSVGPW72OHG7MzxFfanfIihZuDPwEZEA0o=",
            "nonce": "Za8Aef7ySfl8gtdnpdkQmqIQQbrjeOgN",
            "ciphertext": "mIqvtMg0xSqSjkbKkefEUX9vxU16zjCeUV9XHwNcTh9iqQraO1iM6VUwoa69OrhP",
        });
        assert_eq!(
            open_device_key_envelope(&identity, "acct-1", &envelope).unwrap(),
            "WlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlo="
        );
        // Bound to the account and the device: another account cannot open it.
        assert!(open_device_key_envelope(&identity, "acct-2", &envelope).is_err());
        let other = Identity { device_id: "pc-c".into(), ..identity };
        assert!(open_device_key_envelope(&other, "acct-1", &envelope).is_err());
    }

    #[test]
    fn tray_tooltip_reflects_waiting_and_update_states() {
        assert_eq!(tray_tooltip(0, false), "khLink");
        assert_eq!(tray_tooltip(2, false), "khLink · 2 个会话等你处理");
        assert_eq!(tray_tooltip(0, true), "khLink · 有可用更新，点击打开控制台");
        assert_eq!(
            tray_tooltip(1, true),
            "khLink · 1 个会话等你处理 · 有可用更新，点击打开控制台"
        );
    }

    #[test]
    fn tray_counts_waiting_sessions_from_a_fresh_status_only() {
        let fresh = json!({ "updatedAt": now_ms(), "activeThreads": [
            { "threadId": "a", "status": "desktop_waiting" },
            { "threadId": "b", "status": "desktop_running" },
            { "threadId": "c", "status": "waitingOnApproval" },
        ]});
        assert_eq!(waiting_sessions(&fresh), 2);
        let with_muted = json!({ "updatedAt": now_ms(), "mutedThreads": ["a"], "activeThreads": [
            { "threadId": "a", "status": "desktop_waiting" },
            { "threadId": "b", "status": "desktop_running" },
            { "threadId": "c", "status": "waitingOnApproval" },
        ]});
        assert_eq!(waiting_sessions(&with_muted), 1);
        let stale = json!({ "updatedAt": now_ms() - 60_000, "activeThreads": [{ "status": "desktop_waiting" }] });
        assert_eq!(waiting_sessions(&stale), 0);
        assert_eq!(waiting_sessions(&json!({ "online": false })), 0);
    }

    #[test]
    fn tray_badge_is_drawn_in_the_lower_right_corner_only() {
        let base = tauri::image::Image::new_owned(vec![0u8; 32 * 32 * 4], 32, 32);
        let badged = badged_icon(&base);
        let pixel = |x: u32, y: u32| {
            let i = ((y * 32 + x) * 4) as usize;
            badged.rgba()[i..i + 4].to_vec()
        };
        assert_eq!(pixel(0, 0), vec![0, 0, 0, 0], "top left untouched");
        assert_eq!(
            pixel(24, 24),
            vec![0xF5, 0x9E, 0x0B, 0xFF],
            "orange dot centre"
        );
    }

    #[test]
    fn pairing_envelope_contains_no_plain_account_key() {
        let desktop = Identity::generate();
        let phone = StaticSecret::random_from_rng(OsRng);
        let pairing_id = "pair-1";
        let device_id = "phone-1";
        let envelope = pairing_envelope(
            &desktop,
            pairing_id,
            device_id,
            &B64.encode(PublicKey::from(&phone).as_bytes()),
        )
        .unwrap();
        assert!(!envelope.contains(&desktop.account_key));
        assert!(envelope.contains("X25519-XChaCha20-Poly1305"));

        let value: Value = serde_json::from_str(&envelope).unwrap();
        let desktop_public =
            PublicKey::from(decode_32(value["desktopPublicKey"].as_str().unwrap()).unwrap());
        let shared = phone.diffie_hellman(&desktop_public);
        let mut hasher = Sha256::new();
        hasher.update(b"KH Link pairing v2");
        hasher.update(shared.as_bytes());
        hasher.update(pairing_id.as_bytes());
        let cipher = XChaCha20Poly1305::new(Key::from_slice(&hasher.finalize()));
        let plaintext = cipher
            .decrypt(
                XNonce::from_slice(&B64.decode(value["nonce"].as_str().unwrap()).unwrap()),
                Payload {
                    msg: &B64.decode(value["ciphertext"].as_str().unwrap()).unwrap(),
                    aad: format!("kh-link-pairing-v2|{pairing_id}|{device_id}").as_bytes(),
                },
            )
            .unwrap();
        assert_eq!(plaintext, B64.decode(&desktop.account_key).unwrap());
    }
}

#[cfg(test)]
mod usage_tests {
    use super::*;

    #[test]
    fn the_last_token_count_record_wins() {
        let text = concat!(
            r#"{"payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":10}}}}"#,
            "\n",
            r#"{"payload":{"type":"agent_message","text":"token_count mentioned"}}"#,
            "\n",
            r#"{"payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":25}}}}"#,
            "\n",
            r#"{"payload":{"type":"token_count","info":null}}"#,
            "\n",
            r#"{"payload":{"type":"token_cou"#,
        );
        assert_eq!(
            latest_token_usage(text).and_then(|u| u.get("total_tokens").and_then(Value::as_u64)),
            Some(25)
        );
    }

    #[test]
    fn an_unchanged_file_is_not_read_again() {
        let dir = std::env::temp_dir().join(format!("khlink-usage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("2026")).unwrap();
        let file = dir.join("2026").join("a.jsonl");
        fs::write(&file, concat!(r#"{"payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":7,"input_tokens":5}}}}"#, "\n")).unwrap();
        let mut cache = UsageCache::new();
        let mut totals = UsageTotals::default();
        scan_usage_dir(&dir, &mut totals, &mut cache, &mut HashSet::new());
        assert_eq!((totals.sessions, totals.total, totals.input), (1, 7, 5));
        // Poison the cached entry: an unchanged file must come from the cache.
        let key = cache.keys().next().unwrap().clone();
        cache.get_mut(&key).unwrap().2 = Some(json!({ "total_tokens": 99 }));
        let mut again = UsageTotals::default();
        scan_usage_dir(&dir, &mut again, &mut cache, &mut HashSet::new());
        assert_eq!(again.total, 99);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn connector_status_rejects_stopped_and_offline_lifecycles() {
        let now = 1_000_000u64;
        assert!(connector_status_is_running(&json!({ "updatedAt": now - 2_000, "lifecycle": "running" }), now));
        assert!(!connector_status_is_running(&json!({ "updatedAt": now - 1_000, "lifecycle": "stopped" }), now));
        assert!(!connector_status_is_running(&json!({ "updatedAt": now - 1_000, "lifecycle": "offline" }), now));
        assert!(!connector_status_is_running(&json!({ "updatedAt": now - 1_000, "lifecycle": "draining" }), now));
        assert!(!connector_status_is_running(&json!({ "updatedAt": now - 20_000, "lifecycle": "running" }), now));
    }

    #[test]
    fn wininet_proxy_parser_handles_socks_and_scheme_lists() {
        assert_eq!(parse_wininet_proxy_server("127.0.0.1:7890").as_deref(), Some("http://127.0.0.1:7890"));
        assert_eq!(parse_wininet_proxy_server("http=127.0.0.1:7890;https=127.0.0.1:7891").as_deref(), Some("http://127.0.0.1:7891"));
        assert_eq!(parse_wininet_proxy_server("socks=127.0.0.1:1080").as_deref(), Some("socks5://127.0.0.1:1080"));
        assert_eq!(parse_wininet_proxy_server("ftp=127.0.0.1:2121"), None);
    }

    #[test]
    fn write_file_atomic_creates_and_overwrites_without_temp_leftovers() {
        let dir = std::env::temp_dir().join(format!("khlink-atomic-cfg-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let cfg = dir.join("config.json");
        write_file_atomic(&cfg, br#"{"v":1}"#).unwrap();
        assert_eq!(fs::read_to_string(&cfg).unwrap(), r#"{"v":1}"#);
        write_file_atomic(&cfg, br#"{"v":2,"updated":true}"#).unwrap();
        assert_eq!(fs::read_to_string(&cfg).unwrap(), r#"{"v":2,"updated":true}"#);
        let files: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(files, vec!["config.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod usage_bench {
    use super::*;

    /// Real data timing: `cargo test --release usage_bench -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_sessions_cold_then_cached() {
        let started = Instant::now();
        let first = codex_usage();
        let cold = started.elapsed();
        let started = Instant::now();
        let second = codex_usage();
        let warm = started.elapsed();
        println!(
            "sessions {} total {} | cold {:?} | cached {:?}",
            first["sessionCount"], first["totalTokens"], cold, warm
        );
        assert_eq!(first["totalTokens"], second["totalTokens"]);
    }
}
