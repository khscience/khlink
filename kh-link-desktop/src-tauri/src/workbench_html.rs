use crate::workbench::{image_mime_for_ext, is_sensitive_file, media_preview_type, on_local_disk};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use percent_encoding::percent_decode_str;
use rand::{RngCore, rngs::OsRng};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tiny_http::{Header, Method, Request, Response, Server};
use url::Url;

const MAX_BYTES: u64 = 24 * 1024 * 1024;
const WORKBENCH_ORIGIN: &str = "http://tauri.localhost";

#[derive(Default)]
pub struct HtmlPreviews(Arc<Mutex<Previews>>);

#[derive(Default)]
struct Previews {
    origin: Option<Url>,
    entries: HashMap<String, Entry>,
}

#[derive(Clone)]
struct HtmlEntry {
    file: PathBuf,
    root: Option<PathBuf>,
    path: Vec<String>,
}

#[derive(Clone)]
enum Entry {
    Html(HtmlEntry),
    Media { file: PathBuf, mime: &'static str },
}

#[derive(Serialize)]
pub(crate) struct Preview {
    id: String,
    url: String,
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

impl HtmlEntry {
    fn new(cwd: &str, file: &str) -> Result<Self, String> {
        let target = Path::new(file);
        if !on_local_disk(target) {
            return Err("请选择本机的 HTML 文件".into());
        }
        let file = fs::canonicalize(target).map_err(|_| "HTML 文件已移动或不存在")?;
        if !on_local_disk(&file)
            || !matches!(extension(&file).as_str(), "html" | "htm")
            || !file.is_file()
            || is_sensitive_file(&file)
        {
            return Err("无法预览此 HTML 文件".into());
        }
        if file.metadata().map_err(|e| e.to_string())?.len() > MAX_BYTES {
            return Err("HTML 文件超过 24 MB".into());
        }
        let root = Path::new(cwd);
        let root = on_local_disk(root)
            .then(|| fs::canonicalize(root).ok())
            .flatten()
            .filter(|root| on_local_disk(root) && root.is_dir() && file.starts_with(root));
        let relative = root
            .as_ref()
            .and_then(|root| file.strip_prefix(root).ok())
            .or_else(|| file.file_name().map(Path::new))
            .ok_or("HTML 文件路径无效")?;
        let path = relative
            .iter()
            .map(|piece| piece.to_str().map(str::to_owned))
            .collect::<Option<Vec<_>>>()
            .ok_or("HTML 文件路径无效")?;
        Ok(Self { file, root, path })
    }

    fn read(&self, path: &[String]) -> Option<(&'static str, Vec<u8>)> {
        if path == self.path {
            return read_bytes(&self.file).map(|data| ("text/html", data));
        }
        let root = self.root.as_ref()?;
        let mut file = root.clone();
        for piece in path {
            file.push(piece);
        }
        let file = fs::canonicalize(file).ok()?;
        let relative = file.strip_prefix(root).ok()?;
        if relative.iter().any(|part| {
            matches!(
                part.to_str()
                    .unwrap_or_default()
                    .to_ascii_lowercase()
                    .as_str(),
                ".git" | ".ssh" | ".secrets" | ".codex" | ".claude"
            )
        }) || is_sensitive_file(&file)
        {
            return None;
        }
        let ext = extension(&file);
        let mime = match ext.as_str() {
            "css" => "text/css",
            "js" | "mjs" => "text/javascript",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "mp4" => "video/mp4",
            "webm" => "video/webm",
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            _ => image_mime_for_ext(&ext)?,
        };
        read_bytes(&file).map(|data| (mime, data))
    }
}

fn read_bytes(path: &Path) -> Option<Vec<u8>> {
    // Canonicalize again so a moved file or a replaced junction cannot acquire
    // access to a second location through an existing preview.
    let resolved = fs::canonicalize(path).ok()?;
    if resolved != path {
        return None;
    }
    let metadata = resolved.metadata().ok()?;
    if !metadata.is_file() || metadata.len() > MAX_BYTES {
        return None;
    }
    let mut data = Vec::new();
    File::open(resolved)
        .ok()?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut data)
        .ok()?;
    (data.len() as u64 <= MAX_BYTES).then_some(data)
}

fn segments(raw: &str) -> Option<Vec<String>> {
    raw.split('/')
        .map(|piece| {
            let name = percent_decode_str(piece).decode_utf8().ok()?;
            (!name.is_empty()
                && !matches!(&*name, "." | "..")
                && !name.ends_with(['.', ' '])
                && !name.contains(['/', '\\', ':'])
                && !name.chars().any(char::is_control))
            .then(|| name.into_owned())
        })
        .collect()
}

fn resource_url(origin: &Url, id: &str, kind: &str, path: &[String]) -> Url {
    let mut url = origin.clone();
    url.path_segments_mut()
        .expect("loopback HTTP origin")
        .push(id)
        .push(kind)
        .extend(path);
    url
}

fn send(request: Request, status: u16, mime: &str, policy: &str, data: Vec<u8>) {
    let mut response = Response::from_data(data).with_status_code(status);
    for (key, value) in [
        ("Content-Type", mime),
        ("X-Content-Type-Options", "nosniff"),
        ("Cache-Control", "no-store"),
        ("Referrer-Policy", "no-referrer"),
        ("Content-Security-Policy", policy),
        ("Access-Control-Allow-Origin", "null"),
    ] {
        response.add_header(Header::from_bytes(key, value).expect("HTTP response header"));
    }
    let _ = request.respond(response);
}

fn byte_range(header: &str, len: u64) -> Option<(u64, u64)> {
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    let last = len.checked_sub(1)?;
    if start.is_empty() {
        let suffix: u64 = end.parse().ok()?;
        return (suffix > 0).then(|| (len.saturating_sub(suffix), last));
    }
    let start: u64 = start.parse().ok()?;
    let end = if end.is_empty() { last } else { end.parse::<u64>().ok()?.min(last) };
    (start <= end).then_some((start, end))
}

fn media_file(path: &Path) -> Option<(PathBuf, &'static str)> {
    let file = fs::canonicalize(path).ok()?;
    if !on_local_disk(&file)
        || !file.is_file()
        || is_sensitive_file(&file)
        || file.components().any(|part| {
            matches!(part.as_os_str().to_str().unwrap_or_default().to_ascii_lowercase().as_str(),
                ".git" | ".ssh" | ".secrets" | ".codex" | ".claude")
        })
    {
        return None;
    }
    let (_, mime) = media_preview_type(&extension(&file))?;
    Some((file, mime))
}

fn stream_media(request: Request, path: &Path, mime: &str) {
    let open = || {
        let (resolved, _) = media_file(path)?;
        if resolved != path { return None; }
        let file = File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        Some((file, size))
    };
    let Some((mut file, size)) = open() else {
        return send(request, 404, "text/plain", "default-src 'none'", Vec::new());
    };
    let range = request.headers().iter().find(|header| header.field.equiv("Range"));
    const MAX_OPEN_RANGE_BYTES: u64 = 2 * 1024 * 1024;
    let (status, offset, length, content_range) = if let Some(header) = range {
        let raw_range = header.value.as_str().trim();
        let open_ended = raw_range.ends_with('-');
        if let Some((start, raw_end)) = byte_range(raw_range, size) {
            let end = if open_ended && raw_end.saturating_sub(start) + 1 > MAX_OPEN_RANGE_BYTES {
                start + MAX_OPEN_RANGE_BYTES - 1
            } else {
                raw_end
            };
            (206, start, end - start + 1, Some(format!("bytes {start}-{end}/{size}")))
        } else {
            (416, 0, 0, Some(format!("bytes */{size}")))
        }
    } else {
        (200, 0, size, None)
    };
    let Some(length_usize) = usize::try_from(length).ok() else {
        return send(request, 413, "text/plain", "default-src 'none'", Vec::new());
    };
    if file.seek(SeekFrom::Start(offset)).is_err() {
        return send(request, 404, "text/plain", "default-src 'none'", Vec::new());
    }
    let mut response = Response::new(status.into(), Vec::new(), file.take(length), Some(length_usize), None)
        .with_chunked_threshold(usize::MAX);
    for (key, value) in [
        ("Content-Type", mime),
        ("Accept-Ranges", "bytes"),
        ("X-Content-Type-Options", "nosniff"),
        ("Cache-Control", "no-store"),
        ("Referrer-Policy", "no-referrer"),
        ("Content-Security-Policy", "default-src 'none'; frame-ancestors http://tauri.localhost tauri://localhost"),
    ] {
        response.add_header(Header::from_bytes(key, value).expect("HTTP response header"));
    }
    if let Some(range) = content_range {
        response.add_header(Header::from_bytes("Content-Range", range).expect("HTTP range header"));
    }
    let _ = request.respond(response);
}

fn route(request: Request, origin: &Url, previews: &Mutex<Previews>) {
    let authority = origin.authority();
    let host_matches = request
        .headers()
        .iter()
        .any(|h| h.field.equiv("Host") && h.value.as_str() == authority);
    let path = request
        .url()
        .split('?')
        .next()
        .unwrap_or_default()
        .trim_start_matches('/');
    let mut parts = path.splitn(3, '/');
    let id = parts.next().unwrap_or_default();
    let action = parts.next();
    let rest = parts.next();
    let entry = previews.lock().unwrap().entries.get(id).cloned();
    if host_matches && matches!(request.method(), Method::Get | Method::Head) {
        let source = origin.origin().ascii_serialization();
        if let Some(entry) = entry {
            match (entry, action, rest) {
                (Entry::Media { file, mime }, Some("media"), None) => {
                    return stream_media(request, &file, mime);
                }
                (Entry::Html(entry), Some("view"), None) => {
                    let file = resource_url(origin, id, "file", &entry.path);
                    let html = format!(
                        r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>HTML 预览</title>
<style>html,body,iframe{{width:100%;height:100%;margin:0;border:0;display:block}}</style>
<iframe src="{file}" sandbox="allow-scripts" title="HTML 页面"></iframe></html>"#
                    );
                    let policy = format!(
                        "default-src 'none'; frame-src {source}; style-src 'unsafe-inline'; frame-ancestors {WORKBENCH_ORIGIN}; base-uri 'none'"
                    );
                    return send(
                        request,
                        200,
                        "text/html; charset=utf-8",
                        &policy,
                        html.into_bytes(),
                    );
                }
                (Entry::Html(entry), Some("file"), Some(path)) => {
                    if let Some((mime, data)) = segments(path).and_then(|parts| entry.read(&parts))
                    {
                        let policy = format!(
                            "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' {source}; style-src 'unsafe-inline' {source}; img-src data: blob: {source}; font-src data: {source}; media-src blob: {source}; connect-src {source}; base-uri 'none'; form-action 'none'; frame-ancestors {source} {WORKBENCH_ORIGIN}"
                        );
                        return send(request, 200, mime, &policy, data);
                    }
                }
                _ => {}
            }
        }
    }
    send(
        request,
        404,
        "text/plain; charset=utf-8",
        "default-src 'none'",
        b"Preview file unavailable".to_vec(),
    );
}

fn register_preview(previews: &Arc<Mutex<Previews>>, entry: Entry, action: &str) -> Result<Preview, String> {
    let mut state = previews.lock().unwrap();
    if state.entries.len() >= 24 {
        return Err("打开的预览过多，请关闭一个文件标签".into());
    }
    let origin = if let Some(origin) = &state.origin {
        origin.clone()
    } else {
        let server = Arc::new(Server::http("127.0.0.1:0").map_err(|e| format!("无法启动本机预览：{e}"))?);
        let origin =
            Url::parse(&format!("http://{}", server.server_addr())).map_err(|e| e.to_string())?;
        state.origin = Some(origin.clone());
        for _ in 0..8 {
            let (address, registry, server) = (origin.clone(), Arc::clone(previews), Arc::clone(&server));
            std::thread::spawn(move || {
                for request in server.incoming_requests() {
                    route(request, &address, &registry);
                }
            });
        }
        origin
    };
    let mut random = [0; 24];
    OsRng.fill_bytes(&mut random);
    let id = URL_SAFE_NO_PAD.encode(random);
    let url = resource_url(&origin, &id, action, &[]).to_string();
    state.entries.insert(id.clone(), entry);
    Ok(Preview { id, url })
}

#[tauri::command]
pub async fn html_preview_open(
    previews: tauri::State<'_, HtmlPreviews>,
    cwd: String,
    file: String,
) -> Result<Preview, String> {
    let registry = Arc::clone(&previews.0);
    tauri::async_runtime::spawn_blocking(move || {
        register_preview(&registry, Entry::Html(HtmlEntry::new(&cwd, &file)?), "view")
    })
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_preview_open(
    previews: tauri::State<'_, HtmlPreviews>,
    file: String,
) -> Result<Preview, String> {
    let registry = Arc::clone(&previews.0);
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&file);
        if !on_local_disk(path) { return Err("请选择本机文件".into()); }
        let (file, mime) = media_file(path).ok_or("此文件无法在侧栏预览")?;
        register_preview(&registry, Entry::Media { file, mime }, "media")
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn html_preview_close(previews: tauri::State<'_, HtmlPreviews>, id: String) {
    previews.0.lock().unwrap().entries.remove(&id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, net::TcpStream, time::Duration};

    #[test]
    fn streams_media_ranges_and_revokes_the_single_file_url() {
        let directory = std::env::temp_dir().join(format!("khlink-media-{}", rand::random::<u64>()));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("视频样例.mp4");
        let body = b"0123456789abcdef".repeat(4096);
        fs::write(&path, &body).unwrap();
        let (file, mime) = media_file(&path).unwrap();
        let previews = HtmlPreviews::default();
        let preview = register_preview(&previews.0, Entry::Media { file, mime }, "media").unwrap();
        let url = Url::parse(&preview.url).unwrap();
        let request = |method, path, headers| {
            let authority = url.authority();
            let mut wire = TcpStream::connect(authority).unwrap();
            wire.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            write!(wire, "{method} {path} HTTP/1.1\r\nHost: {authority}\r\nConnection: close\r\n{headers}\r\n").unwrap();
            let mut response = String::new();
            wire.read_to_string(&mut response).unwrap();
            response
        };
        let range = request("GET", url.path(), "Range: bytes=4-7\r\n");
        assert!(range.starts_with("HTTP/1.1 206"));
        assert!(range.contains("Content-Range: bytes 4-7/65536"));
        assert!(range.ends_with("\r\n\r\n4567"));
        let suffix = request("GET", url.path(), "Range: bytes=-2\r\n");
        assert!(suffix.ends_with("\r\n\r\nef"));
        let long = request("GET", url.path(), "Range: bytes=16-\r\n");
        assert!(long.contains("Content-Range: bytes 16-65535/65536"));
        assert!(long.contains("Content-Length: 65520"));
        assert_eq!(long.split_once("\r\n\r\n").unwrap().1.as_bytes(), &body[16..]);
        let invalid = request("GET", url.path(), "Range: bytes=65536-\r\n");
        assert!(invalid.starts_with("HTTP/1.1 416"));
        assert!(invalid.contains("Content-Range: bytes */65536"));
        let head = request("HEAD", url.path(), "");
        assert!(head.contains("Content-Length: 65536") && head.ends_with("\r\n\r\n"));
        let other = format!("/{}/file/another.pdf", preview.id);
        assert!(request("GET", &other, "").starts_with("HTTP/1.1 404"));
        previews.0.lock().unwrap().entries.remove(&preview.id);
        assert!(request("GET", url.path(), "").starts_with("HTTP/1.1 404"));
        fs::remove_file(&path).unwrap();
        fs::remove_dir(&directory).unwrap();
    }
}
