use base64::Engine;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, State,
    WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub webhook_url: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_poll_interval")]
    pub poll_interval_sec: u64,
    #[serde(default = "default_true")]
    pub notifications_enabled: bool,
    #[serde(default = "default_true")]
    pub sound_enabled: bool,
    #[serde(default = "default_true")]
    pub notify_muted_on_mention: bool,
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
    #[serde(default = "default_chat_background")]
    pub chat_background: String,
    #[serde(default = "default_chat_bg_opacity")]
    pub chat_background_opacity: u8,
    #[serde(default)]
    pub glass_mode: bool,
    #[serde(default = "default_glass_transparency")]
    pub glass_transparency: u8,
    #[serde(default = "default_glass_blur")]
    pub glass_blur: u8,
}

fn default_theme() -> String {
    "dark".to_string()
}

fn default_chat_background() -> String {
    "doodle".to_string()
}

fn default_chat_bg_opacity() -> u8 {
    85
}

fn default_glass_transparency() -> u8 {
    35
}

fn default_glass_blur() -> u8 {
    12
}

fn default_poll_interval() -> u64 {
    4
}

fn default_true() -> bool {
    true
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            webhook_url: String::new(),
            theme: default_theme(),
            poll_interval_sec: default_poll_interval(),
            notifications_enabled: true,
            sound_enabled: true,
            notify_muted_on_mention: true,
            minimize_to_tray: true,
            chat_background: default_chat_background(),
            chat_background_opacity: default_chat_bg_opacity(),
            glass_mode: false,
            glass_transparency: default_glass_transparency(),
            glass_blur: default_glass_blur(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToastPopupItem {
    pub id: u64,
    pub title: String,
    pub body: String,
    pub time_text: String,
    pub arrival_input_tick: u32,
    pub target: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToastQueueSnapshot {
    pub items: Vec<ToastPopupItem>,
    pub theme: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemIdleInfo {
    pub idle_ms: u64,
    pub last_input_tick: u32,
}

struct AppState {
    http: Client,
    config: Mutex<AppConfig>,
    config_path: PathBuf,
    media_cache_dir: PathBuf,
    app_data_dir: PathBuf,
    toast_queue: Mutex<Vec<ToastPopupItem>>,
}

fn normalize_webhook(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL вебхука не указан".to_string());
    }
    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("URL вебхука должен начинаться с https://".to_string());
    }
    let clean = trimmed.trim_end_matches('/');
    if !clean.contains("/rest/") {
        return Err("URL не похож на входящий вебхук Bitrix24 (ожидается .../rest/<id>/<код>/)".to_string());
    }
    Ok(format!("{}/", clean))
}

#[tauri::command]
fn load_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    let guard = state.config.lock().map_err(|e| e.to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
fn save_config(config: AppConfig, state: State<'_, AppState>) -> Result<AppConfig, String> {
    let mut cfg = config;
    if !cfg.webhook_url.trim().is_empty() {
        cfg.webhook_url = normalize_webhook(&cfg.webhook_url)?;
    } else {
        cfg.webhook_url = String::new();
    }
    if cfg.poll_interval_sec < 2 {
        cfg.poll_interval_sec = 2;
    }
    if cfg.poll_interval_sec > 60 {
        cfg.poll_interval_sec = 60;
    }

    if let Some(parent) = state.config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать папку настроек: {e}"))?;
    }
    let serialized = serde_json::to_string_pretty(&cfg)
        .map_err(|e| format!("Ошибка сериализации настроек: {e}"))?;
    fs::write(&state.config_path, serialized)
        .map_err(|e| format!("Не удалось сохранить настройки: {e}"))?;

    let mut guard = state.config.lock().map_err(|e| e.to_string())?;
    *guard = cfg.clone();
    Ok(cfg)
}

#[tauri::command]
fn clear_config(state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.config.lock().map_err(|e| e.to_string())?;
    *guard = AppConfig::default();
    if state.config_path.exists() {
        let _ = fs::remove_file(&state.config_path);
    }
    Ok(())
}

#[tauri::command]
async fn bitrix_call(
    method: String,
    params: Value,
    webhook_override: Option<String>,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let base_url = match webhook_override {
        Some(url) if !url.trim().is_empty() => normalize_webhook(&url)?,
        _ => {
            let guard = state.config.lock().map_err(|e| e.to_string())?;
            normalize_webhook(&guard.webhook_url)?
        }
    };

    let clean_method = method.trim().trim_start_matches('/').trim_end_matches(".json");
    if clean_method.is_empty() || clean_method.contains("..") {
        return Err("Некорректное имя метода API".to_string());
    }

    let endpoint = format!("{}{}.json", base_url, clean_method);
    let response = state
        .http
        .post(&endpoint)
        .header("Accept", "application/json")
        .json(&params)
        .send()
        .await
        .map_err(|e| format!("Ошибка сети: {e}"))?;

    let status = response.status();
    let body_text = response
        .text()
        .await
        .map_err(|e| format!("Не удалось прочитать ответ Bitrix24: {e}"))?;

    let parsed: Value = serde_json::from_str(&body_text).map_err(|_| {
        format!(
            "Bitrix24 вернул не-JSON ответ (HTTP {}): {}",
            status.as_u16(),
            body_text.chars().take(180).collect::<String>()
        )
    })?;

    if let Some(err_code) = parsed.get("error").and_then(|v| v.as_str()) {
        let desc = parsed
            .get("error_description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(if desc.is_empty() {
            format!("Bitrix24 API error: {err_code}")
        } else {
            format!("{err_code}: {desc}")
        });
    }

    if !status.is_success() {
        return Err(format!("HTTP ошибка {}", status.as_u16()));
    }

    Ok(parsed)
}

fn detect_image_mime(bytes: &[u8], header_ct: Option<&str>) -> String {
    if let Some(ct) = header_ct {
        let clean = ct.split(';').next().unwrap_or("").trim().to_lowercase();
        if clean.starts_with("image/") {
            return clean;
        }
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        return "image/png".to_string();
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "image/jpeg".to_string();
    }
    if bytes.starts_with(b"GIF8") {
        return "image/gif".to_string();
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp".to_string();
    }
    if bytes.starts_with(b"BM") {
        return "image/bmp".to_string();
    }
    "image/jpeg".to_string()
}

async fn resolve_disk_download_url(file_id: u64, state: &State<'_, AppState>) -> Result<String, String> {
    let base_url = {
        let guard = state.config.lock().map_err(|e| e.to_string())?;
        normalize_webhook(&guard.webhook_url)?
    };
    let endpoint = format!("{base_url}disk.file.get.json");
    let response = state
        .http
        .post(&endpoint)
        .header("Accept", "application/json")
        .json(&serde_json::json!({ "id": file_id }))
        .send()
        .await
        .map_err(|e| format!("Ошибка disk.file.get: {e}"))?;

    let parsed: Value = response
        .json()
        .await
        .map_err(|e| format!("Некорректный JSON от disk.file.get: {e}"))?;

    if let Some(err) = parsed.get("error").and_then(|v| v.as_str()) {
        return Err(format!("disk.file.get error: {err}"));
    }

    parsed
        .get("result")
        .and_then(|r| r.get("DOWNLOAD_URL"))
        .and_then(|u| u.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "Bitrix24 не вернул DOWNLOAD_URL для файла".to_string())
}

#[tauri::command]
async fn get_bitrix_file_download_url(
    file_id: u64,
    state: State<'_, AppState>,
) -> Result<String, String> {
    resolve_disk_download_url(file_id, &state).await
}

#[tauri::command]
async fn fetch_bitrix_file_data_url(
    file_id: u64,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let bin_path = state.media_cache_dir.join(format!("{file_id}.bin"));
    let mime_path = state.media_cache_dir.join(format!("{file_id}.mime"));

    // 1. Instant hit from local disk cache
    if let (Ok(bytes), Ok(mime)) = (fs::read(&bin_path), fs::read_to_string(&mime_path)) {
        if !bytes.is_empty() {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return Ok(format!("data:{};base64,{b64}", mime.trim()));
        }
    }

    // 2. Fetch signed DOWNLOAD_URL via disk.file.get
    let download_url = resolve_disk_download_url(file_id, &state).await?;
    let resp = state
        .http
        .get(&download_url)
        .send()
        .await
        .map_err(|e| format!("Ошибка скачивания изображения: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("HTTP {} при загрузке файла", resp.status().as_u16()));
    }

    let header_ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Ошибка чтения байтов файла: {e}"))?;

    if bytes.is_empty() {
        return Err("Пустой файл".to_string());
    }
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("Изображение больше 16 МБ — откройте его по ссылке".to_string());
    }

    // Reject HTML login pages if anything unexpected came back
    if let Some(ref ct) = header_ct {
        if ct.to_lowercase().contains("text/html") {
            return Err("Bitrix24 вернул HTML вместо изображения".to_string());
        }
    }

    let mime = detect_image_mime(&bytes, header_ct.as_deref());

    // Save to local media cache (best-effort)
    if fs::create_dir_all(&state.media_cache_dir).is_ok() {
        let _ = fs::write(&bin_path, &bytes);
        let _ = fs::write(&mime_path, &mime);
    }

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaCacheStats {
    pub files_count: u64,
    pub total_bytes: u64,
}

#[tauri::command]
fn get_media_cache_stats(state: State<'_, AppState>) -> Result<MediaCacheStats, String> {
    let mut files_count: u64 = 0;
    let mut total_bytes: u64 = 0;
    if let Ok(entries) = fs::read_dir(&state.media_cache_dir) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    total_bytes += meta.len();
                    if entry.path().extension().and_then(|e| e.to_str()) == Some("bin") {
                        files_count += 1;
                    }
                }
            }
        }
    }
    Ok(MediaCacheStats {
        files_count,
        total_bytes,
    })
}

#[tauri::command]
fn clear_media_cache(state: State<'_, AppState>) -> Result<(), String> {
    if state.media_cache_dir.exists() {
        let _ = fs::remove_dir_all(&state.media_cache_dir);
    }
    Ok(())
}

#[tauri::command]
fn save_custom_wallpaper(
    bytes: Vec<u8>,
    mime: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("Выбран пустой файл".to_string());
    }
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("Изображение больше 20 МБ".to_string());
    }
    let clean_mime = detect_image_mime(&bytes, Some(mime.as_str()));
    fs::create_dir_all(&state.app_data_dir)
        .map_err(|e| format!("Не удалось создать папку данных: {e}"))?;

    let bin_path = state.app_data_dir.join("custom_wallpaper.bin");
    let mime_path = state.app_data_dir.join("custom_wallpaper.mime");
    fs::write(&bin_path, &bytes).map_err(|e| format!("Не удалось сохранить фон: {e}"))?;
    fs::write(&mime_path, &clean_mime).map_err(|e| format!("Не удалось сохранить тип фона: {e}"))?;

    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{clean_mime};base64,{b64}"))
}

#[tauri::command]
fn load_custom_wallpaper(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let bin_path = state.app_data_dir.join("custom_wallpaper.bin");
    let mime_path = state.app_data_dir.join("custom_wallpaper.mime");
    if let (Ok(bytes), Ok(mime)) = (fs::read(&bin_path), fs::read_to_string(&mime_path)) {
        if !bytes.is_empty() {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            return Ok(Some(format!("data:{};base64,{b64}", mime.trim())));
        }
    }
    Ok(None)
}

#[tauri::command]
fn clear_custom_wallpaper(state: State<'_, AppState>) -> Result<(), String> {
    let _ = fs::remove_file(state.app_data_dir.join("custom_wallpaper.bin"));
    let _ = fs::remove_file(state.app_data_dir.join("custom_wallpaper.mime"));
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadFilePayload {
    pub name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

fn sanitize_header_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|&c| c != '"' && c != '\r' && c != '\n' && c != '\\' && c != '/')
        .collect();
    if cleaned.trim().is_empty() {
        "file.bin".to_string()
    } else {
        cleaned
    }
}

fn build_multipart_body(
    boundary: &str,
    field_name: &str,
    filename: &str,
    mime: &str,
    bytes: &[u8],
) -> Vec<u8> {
    let safe_name = sanitize_header_filename(filename);
    let safe_mime = if mime.trim().is_empty() {
        "application/octet-stream"
    } else {
        mime.trim()
    };
    let mut body = Vec::with_capacity(bytes.len() + 256);
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{safe_name}\"\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(format!("Content-Type: {safe_mime}\r\n\r\n").as_bytes());
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

#[tauri::command]
async fn upload_chat_files(
    chat_id: u64,
    dialog_id: String,
    files: Vec<UploadFilePayload>,
    message: String,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    if files.is_empty() {
        return Err("Нет файлов для отправки".to_string());
    }

    let base_url = {
        let guard = state.config.lock().map_err(|e| e.to_string())?;
        normalize_webhook(&guard.webhook_url)?
    };

    // 1. Resolve chat's Disk folder via im.disk.folder.get
    let folder_params = if chat_id > 0 {
        serde_json::json!({ "CHAT_ID": chat_id })
    } else {
        serde_json::json!({ "DIALOG_ID": dialog_id })
    };
    let folder_resp: Value = state
        .http
        .post(format!("{base_url}im.disk.folder.get.json"))
        .json(&folder_params)
        .send()
        .await
        .map_err(|e| format!("Ошибка im.disk.folder.get: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Ошибка JSON im.disk.folder.get: {e}"))?;

    if let Some(err) = folder_resp.get("error").and_then(|v| v.as_str()) {
        return Err(format!("im.disk.folder.get error: {err}"));
    }

    let folder_id = folder_resp
        .get("result")
        .and_then(|r| r.get("ID"))
        .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
        .ok_or_else(|| "Не удалось получить ID папки чата на Диске".to_string())?;

    // 2. Upload each file via 2-step disk.folder.uploadfile -> multipart POST to uploadUrl
    let mut uploaded_ids: Vec<u64> = Vec::with_capacity(files.len());
    for file in &files {
        if file.bytes.is_empty() {
            continue;
        }
        if file.bytes.len() > 50 * 1024 * 1024 {
            return Err(format!("Файл {} превышает лимит 50 МБ", file.name));
        }

        let init_resp: Value = state
            .http
            .post(format!("{base_url}disk.folder.uploadfile.json"))
            .json(&serde_json::json!({
                "id": folder_id,
                "generateUniqueName": true
            }))
            .send()
            .await
            .map_err(|e| format!("Ошибка disk.folder.uploadfile: {e}"))?
            .json()
            .await
            .map_err(|e| format!("Ошибка JSON disk.folder.uploadfile: {e}"))?;

        if let Some(err) = init_resp.get("error").and_then(|v| v.as_str()) {
            return Err(format!("disk.folder.uploadfile error: {err}"));
        }

        let upload_url = init_resp
            .get("result")
            .and_then(|r| r.get("uploadUrl"))
            .and_then(|v| v.as_str())
            .ok_or_else(|| "Bitrix24 не вернул uploadUrl".to_string())?;
        let field_name = init_resp
            .get("result")
            .and_then(|r| r.get("field"))
            .and_then(|v| v.as_str())
            .unwrap_or("file");

        let boundary = "----B24AltUploadBoundary7MA4YWxkTrZu0gW";
        let body = build_multipart_body(boundary, field_name, &file.name, &file.mime, &file.bytes);

        let upload_resp: Value = state
            .http
            .post(upload_url)
            .header(
                reqwest::header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={boundary}"),
            )
            .body(body)
            .send()
            .await
            .map_err(|e| format!("Ошибка загрузки файла {}: {e}", file.name))?
            .json()
            .await
            .map_err(|e| format!("Ошибка ответа при загрузке {}: {e}", file.name))?;

        if let Some(err) = upload_resp.get("error").and_then(|v| v.as_str()) {
            let desc = upload_resp
                .get("error_description")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            return Err(format!("Ошибка загрузки {}: {err} {desc}", file.name));
        }

        let disk_file_id = upload_resp
            .get("result")
            .and_then(|r| r.get("ID").or_else(|| r.get("id")))
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
            .ok_or_else(|| format!("Bitrix24 не вернул ID загруженного файла {}", file.name))?;

        uploaded_ids.push(disk_file_id);
    }

    if uploaded_ids.is_empty() {
        return Err("Не удалось загрузить ни один файл".to_string());
    }

    // 3. Commit uploaded files to chat via im.disk.file.commit
    let mut commit_params = serde_json::Map::new();
    if chat_id > 0 {
        commit_params.insert("CHAT_ID".to_string(), serde_json::json!(chat_id));
    } else {
        commit_params.insert("DIALOG_ID".to_string(), serde_json::json!(dialog_id));
    }
    commit_params.insert("UPLOAD_ID".to_string(), serde_json::json!(uploaded_ids));
    if !message.trim().is_empty() {
        commit_params.insert("MESSAGE".to_string(), serde_json::json!(message));
    }

    let commit_resp: Value = state
        .http
        .post(format!("{base_url}im.disk.file.commit.json"))
        .json(&Value::Object(commit_params))
        .send()
        .await
        .map_err(|e| format!("Ошибка im.disk.file.commit: {e}"))?
        .json()
        .await
        .map_err(|e| format!("Ошибка JSON im.disk.file.commit: {e}"))?;

    if let Some(err) = commit_resp.get("error").and_then(|v| v.as_str()) {
        let desc = commit_resp
            .get("error_description")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        return Err(format!("im.disk.file.commit error: {err} {desc}"));
    }

    Ok(commit_resp)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub available: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_url: String,
    pub release_notes: String,
    pub installer_url: Option<String>,
    pub portable_url: Option<String>,
    pub is_installed_mode: bool,
    pub published_at: String,
}

fn parse_semver_tuple(raw: &str) -> (u64, u64, u64) {
    let clean = raw.trim().trim_start_matches(['v', 'V']);
    let core = clean.split(['-', '+']).next().unwrap_or("");
    let mut parts = core.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn is_installed_app() -> bool {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            return dir.join("uninstall.exe").exists();
        }
    }
    false
}

fn extract_github_download_hrefs(html: &str) -> Vec<String> {
    let mut results = Vec::new();
    let needle = "href=\"/tenebrae5/b24-alt/releases/download/";
    let mut rest = html;
    while let Some(idx) = rest.find(needle) {
        let after_quote = &rest[idx + 6..];
        if let Some(end) = after_quote.find('"') {
            let path = &after_quote[..end];
            results.push(format!("https://github.com{path}"));
            rest = &after_quote[end + 1..];
        } else {
            break;
        }
    }
    results
}

#[tauri::command]
async fn check_github_update(state: State<'_, AppState>) -> Result<UpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let releases_base = "https://github.com/tenebrae5/b24-alt/releases";

    // Step 1: Resolve latest release tag via github.com redirect (no api.github.com 60 req/hr IP rate limit!)
    let head_resp = state
        .http
        .head(format!("{releases_base}/latest"))
        .send()
        .await
        .map_err(|e| format!("Не удалось проверить обновления: {e}"))?;

    if head_resp.status().as_u16() == 404 {
        return Ok(UpdateInfo {
            available: false,
            current_version: current_version.clone(),
            latest_version: current_version,
            release_url: releases_base.to_string(),
            release_notes: String::new(),
            installer_url: None,
            portable_url: None,
            is_installed_mode: is_installed_app(),
            published_at: String::new(),
        });
    }

    if !head_resp.status().is_success() {
        return Err(format!(
            "GitHub вернул HTTP {}",
            head_resp.status().as_u16()
        ));
    }

    let final_url = head_resp.url().as_str().to_string();
    let tag = match final_url.split("/releases/tag/").nth(1) {
        Some(t) if !t.is_empty() => t
            .split(['?', '#', '/'])
            .next()
            .unwrap_or("")
            .to_string(),
        _ => {
            return Ok(UpdateInfo {
                available: false,
                current_version: current_version.clone(),
                latest_version: current_version,
                release_url: releases_base.to_string(),
                release_notes: String::new(),
                installer_url: None,
                portable_url: None,
                is_installed_mode: is_installed_app(),
                published_at: String::new(),
            });
        }
    };

    let latest_clean = tag.trim().trim_start_matches(['v', 'V']).to_string();
    let available = parse_semver_tuple(&latest_clean) > parse_semver_tuple(&current_version);
    let mut release_url = format!("{releases_base}/tag/{tag}");
    let mut release_notes = String::new();
    let mut published_at = String::new();
    let mut installer_url: Option<String> = None;
    let mut portable_url: Option<String> = None;

    // Step 2: Only fetch asset URLs & release notes when a newer release exists
    if available {
        // 2a. Fetch release assets list via github.com/releases/expanded_assets (no API rate limit)
        if let Ok(assets_resp) = state
            .http
            .get(format!("{releases_base}/expanded_assets/{tag}"))
            .send()
            .await
        {
            if assets_resp.status().is_success() {
                if let Ok(html) = assets_resp.text().await {
                    for dl in extract_github_download_hrefs(&html) {
                        let lower = dl.to_lowercase();
                        if lower.ends_with("-setup.exe") || lower.ends_with(".msi") {
                            installer_url = Some(dl);
                        } else if lower.contains("portable") && lower.ends_with(".zip") {
                            portable_url = Some(dl);
                        }
                    }
                }
            }
        }

        // 2b. Best-effort enrichment from api.github.com for release notes & published date (never fails update check on 403)
        if let Ok(api_resp) = state
            .http
            .get(format!(
                "https://api.github.com/repos/tenebrae5/b24-alt/releases/tags/{tag}"
            ))
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            if api_resp.status().is_success() {
                if let Ok(json) = api_resp.json::<Value>().await {
                    if let Some(url) = json.get("html_url").and_then(|v| v.as_str()) {
                        release_url = url.to_string();
                    }
                    if let Some(body) = json.get("body").and_then(|v| v.as_str()) {
                        release_notes = body.to_string();
                    }
                    if let Some(pub_at) = json.get("published_at").and_then(|v| v.as_str()) {
                        published_at = pub_at.to_string();
                    }
                    if installer_url.is_none() || portable_url.is_none() {
                        if let Some(assets) = json.get("assets").and_then(|v| v.as_array()) {
                            for asset in assets {
                                let name = asset
                                    .get("name")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_lowercase();
                                let dl = asset
                                    .get("browser_download_url")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string());
                                if installer_url.is_none()
                                    && (name.ends_with("-setup.exe") || name.ends_with(".msi"))
                                {
                                    installer_url = dl;
                                } else if portable_url.is_none()
                                    && name.contains("portable")
                                    && name.ends_with(".zip")
                                {
                                    portable_url = dl;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(UpdateInfo {
        available,
        current_version,
        latest_version: latest_clean,
        release_url,
        release_notes,
        installer_url,
        portable_url,
        is_installed_mode: is_installed_app(),
        published_at,
    })
}

#[tauri::command]
async fn apply_github_update(
    installer_url: Option<String>,
    portable_url: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let installed = is_installed_app();
    let temp_dir = std::env::temp_dir().join("b24-alt-updater");
    fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Не удалось создать временную папку: {e}"))?;

    // Mode 1: Installed app (or fallback when only installer exists) -> download & run NSIS setup
    if (installed && installer_url.is_some()) || (portable_url.is_none() && installer_url.is_some()) {
        let url = installer_url.unwrap();
        let bytes = state
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Ошибка скачивания установщика: {e}"))?
            .error_for_status()
            .map_err(|e| format!("Ошибка HTTP при скачивании: {e}"))?
            .bytes()
            .await
            .map_err(|e| format!("Ошибка чтения установщика: {e}"))?;

        let setup_path = temp_dir.join("b24-alt-setup.exe");
        fs::write(&setup_path, &bytes)
            .map_err(|e| format!("Не удалось сохранить установщик: {e}"))?;

        std::process::Command::new(&setup_path)
            .spawn()
            .map_err(|e| format!("Не удалось запустить установщик: {e}"))?;

        app.exit(0);
        return Ok("installer_launched".to_string());
    }

    // Mode 2: Portable EXE -> download ZIP, swap exe via detached PowerShell script, and relaunch
    if let Some(url) = portable_url {
        let current_exe = std::env::current_exe()
            .map_err(|e| format!("Не удалось определить путь к приложению: {e}"))?;
        let pid = std::process::id();

        let bytes = state
            .http
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("Ошибка скачивания архива обновления: {e}"))?
            .error_for_status()
            .map_err(|e| format!("Ошибка HTTP при скачивании архива: {e}"))?
            .bytes()
            .await
            .map_err(|e| format!("Ошибка чтения архива: {e}"))?;

        let zip_path = temp_dir.join("b24-alt-portable.zip");
        let extract_dir = temp_dir.join("extracted");
        let _ = fs::remove_dir_all(&extract_dir);
        fs::write(&zip_path, &bytes).map_err(|e| format!("Не удалось сохранить архив: {e}"))?;

        let script_path = temp_dir.join("apply-update.ps1");
        let ps_script = format!(
            r#"$ErrorActionPreference = 'SilentlyContinue'
$pidToWait = {pid}
while (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) {{
    Start-Sleep -Milliseconds 300
}}
Expand-Archive -Path '{zip}' -DestinationPath '{extract}' -Force
$newExe = Get-ChildItem -Path '{extract}' -Filter '*.exe' -Recurse | Select-Object -First 1
if ($newExe) {{
    Copy-Item -Path $newExe.FullName -Destination '{target}' -Force
    Start-Process -FilePath '{target}'
}}
Remove-Item -Path '{zip}' -Force
Remove-Item -Path '{extract}' -Recurse -Force
"#,
            pid = pid,
            zip = zip_path.to_string_lossy().replace('\'', "''"),
            extract = extract_dir.to_string_lossy().replace('\'', "''"),
            target = current_exe.to_string_lossy().replace('\'', "''"),
        );

        fs::write(&script_path, ps_script)
            .map_err(|e| format!("Не удалось создать скрипт обновления: {e}"))?;

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    &script_path.to_string_lossy(),
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Не удалось запустить скрипт обновления: {e}"))?;
        }

        app.exit(0);
        return Ok("portable_updating".to_string());
    }

    Err("В релизе на GitHub не найдены файлы для Windows (.exe или portable .zip)".to_string())
}

const TRAY_ICON_PNG: &[u8] = include_bytes!("../icons/32x32.png");
const TOAST_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

static LAST_TRAY_BADGE: AtomicU64 = AtomicU64::new(u64::MAX);
static NEXT_TOAST_ID: AtomicU64 = AtomicU64::new(1);

fn query_system_idle_info() -> SystemIdleInfo {
    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        struct LastInputInfo {
            cb_size: u32,
            dw_time: u32,
        }
        extern "system" {
            fn GetLastInputInfo(plii: *mut LastInputInfo) -> i32;
            fn GetTickCount() -> u32;
        }
        unsafe {
            let mut lii = LastInputInfo {
                cb_size: std::mem::size_of::<LastInputInfo>() as u32,
                dw_time: 0,
            };
            if GetLastInputInfo(&mut lii) != 0 {
                let now = GetTickCount();
                let idle_ms = now.wrapping_sub(lii.dw_time) as u64;
                return SystemIdleInfo {
                    idle_ms,
                    last_input_tick: lii.dw_time,
                };
            }
        }
    }
    SystemIdleInfo {
        idle_ms: 0,
        last_input_tick: 0,
    }
}

fn show_toast_window_no_activate(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "windows")]
    {
        extern "system" {
            fn ShowWindow(hwnd: isize, n_cmd_show: i32) -> i32;
            fn SetWindowPos(
                hwnd: isize,
                hwnd_insert_after: isize,
                x: i32,
                y: i32,
                cx: i32,
                cy: i32,
                u_flags: u32,
            ) -> i32;
        }
        const SW_SHOWNOACTIVATE: i32 = 4;
        const HWND_TOPMOST: isize = -1;
        const SWP_NOMOVE: u32 = 0x0002;
        const SWP_NOSIZE: u32 = 0x0001;
        const SWP_NOACTIVATE: u32 = 0x0010;
        const SWP_SHOWWINDOW: u32 = 0x0040;

        if let Ok(hwnd) = window.hwnd() {
            let raw = hwnd.0 as isize;
            unsafe {
                ShowWindow(raw, SW_SHOWNOACTIVATE);
                SetWindowPos(
                    raw,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
            return;
        }
    }
    let _ = window.show();
}

fn ensure_toast_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    if let Some(win) = app.get_webview_window("toast-overlay") {
        return Some(win);
    }
    WebviewWindowBuilder::new(
        app,
        "toast-overlay",
        WebviewUrl::App("index.html?window=toast".into()),
    )
    .title("B24 Alt Уведомление")
    .inner_size(376.0, 118.0)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .visible(false)
    .build()
    .ok()
}

fn layout_and_sync_toast_window(app: &AppHandle, state: &AppState, show_if_non_empty: bool) {
    let items = state
        .toast_queue
        .lock()
        .map(|q| q.clone())
        .unwrap_or_default();
    let theme = state
        .config
        .lock()
        .map(|c| c.theme.clone())
        .unwrap_or_else(|_| "dark".to_string());

    let Some(win) = ensure_toast_window(app) else {
        return;
    };

    if items.is_empty() {
        let _ = win.emit(
            "toast-queue-updated",
            ToastQueueSnapshot {
                items: Vec::new(),
                theme,
            },
        );
        let _ = win.hide();
        return;
    }

    let count = items.len();
    let monitor = win
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| win.current_monitor().ok().flatten());
    let scale = monitor.as_ref().map(|m| m.scale_factor()).unwrap_or(1.0);

    let logical_w = 376.0_f64;
    let extra_bar = if count >= 2 { 34.0 } else { 0.0 };
    let logical_h = (count as f64) * 102.0 + extra_bar + 16.0;
    let phys_w = (logical_w * scale).round() as u32;
    let phys_h = (logical_h * scale).round() as u32;
    let margin = (14.0 * scale).round() as i32;

    let _ = win.set_size(Size::Physical(PhysicalSize::new(phys_w, phys_h)));
    if let Some(m) = monitor {
        let wa = m.work_area();
        let x = wa.position.x + wa.size.width as i32 - phys_w as i32 - margin;
        let y = wa.position.y + wa.size.height as i32 - phys_h as i32 - margin;
        let _ = win.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    }

    let _ = win.emit("toast-queue-updated", ToastQueueSnapshot { items, theme });

    if show_if_non_empty {
        show_toast_window_no_activate(&win);
    }
}

#[tauri::command]
fn get_system_idle_info() -> SystemIdleInfo {
    query_system_idle_info()
}

#[tauri::command]
fn get_toast_queue(state: State<'_, AppState>) -> Result<ToastQueueSnapshot, String> {
    let items = state
        .toast_queue
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let theme = state
        .config
        .lock()
        .map(|c| c.theme.clone())
        .unwrap_or_else(|_| "dark".to_string());
    Ok(ToastQueueSnapshot { items, theme })
}

#[tauri::command]
fn push_toast_notification(
    title: String,
    body: String,
    time_text: String,
    target: Option<Value>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let idle = query_system_idle_info();
    let id = NEXT_TOAST_ID.fetch_add(1, Ordering::Relaxed);
    let item = ToastPopupItem {
        id,
        title,
        body,
        time_text,
        arrival_input_tick: idle.last_input_tick,
        target,
    };

    {
        let mut queue = state.toast_queue.lock().map_err(|e| e.to_string())?;
        queue.push(item);
        if queue.len() > 3 {
            let excess = queue.len() - 3;
            queue.drain(0..excess);
        }
    }

    layout_and_sync_toast_window(&app, &state, true);
    Ok(())
}

#[tauri::command]
fn dismiss_toast(id: u64, app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    {
        let mut queue = state.toast_queue.lock().map_err(|e| e.to_string())?;
        queue.retain(|item| item.id != id);
    }
    layout_and_sync_toast_window(&app, &state, false);
    Ok(())
}

#[tauri::command]
fn dismiss_all_toasts(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    {
        let mut queue = state.toast_queue.lock().map_err(|e| e.to_string())?;
        queue.clear();
    }
    layout_and_sync_toast_window(&app, &state, false);
    Ok(())
}

#[tauri::command]
fn activate_toast(id: u64, app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let clicked_target = {
        let mut queue = state.toast_queue.lock().map_err(|e| e.to_string())?;
        let found = queue.iter().find(|i| i.id == id).and_then(|i| i.target.clone());
        queue.retain(|i| i.id != id);
        found
    };

    layout_and_sync_toast_window(&app, &state, false);
    show_main_window(&app);

    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("toast-activated", clicked_target.unwrap_or(Value::Null));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn ensure_windows_toast_aumid(app_data_dir: &PathBuf) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let _ = fs::create_dir_all(app_data_dir);
    let icon_path = app_data_dir.join("toast_icon.png");
    let _ = fs::write(&icon_path, TOAST_ICON_PNG);

    let key = r"HKCU\Software\Classes\AppUserModelId\com.b24alt.client";
    let icon_str = icon_path.to_string_lossy().to_string();

    let entries: [(&str, &str, &str); 4] = [
        ("DisplayName", "REG_SZ", "B24 Alt"),
        ("IconUri", "REG_SZ", &icon_str),
        ("IconBackgroundColor", "REG_SZ", "FF2563EB"),
        ("ShowInSettings", "REG_DWORD", "1"),
    ];

    for (val_name, reg_type, data) in entries {
        let _ = std::process::Command::new("reg.exe")
            .args(["add", key, "/v", val_name, "/t", reg_type, "/d", data, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
}

/// 3x5 crisp bitmap glyphs for digits 0-9 and '+'
fn glyph_3x5(ch: char) -> [u8; 5] {
    match ch {
        '0' => [0b111, 0b101, 0b101, 0b101, 0b111],
        '1' => [0b010, 0b110, 0b010, 0b010, 0b111],
        '2' => [0b111, 0b001, 0b111, 0b100, 0b111],
        '3' => [0b111, 0b001, 0b111, 0b001, 0b111],
        '4' => [0b101, 0b101, 0b111, 0b001, 0b001],
        '5' => [0b111, 0b100, 0b111, 0b001, 0b111],
        '6' => [0b111, 0b100, 0b111, 0b101, 0b111],
        '7' => [0b111, 0b001, 0b010, 0b010, 0b010],
        '8' => [0b111, 0b101, 0b111, 0b101, 0b111],
        '9' => [0b111, 0b101, 0b111, 0b001, 0b111],
        '+' => [0b000, 0b010, 0b111, 0b010, 0b000],
        _ => [0; 5],
    }
}

fn blend_pixel(rgba: &mut [u8], size: usize, x: i32, y: i32, color: [u8; 4], coverage: f32) {
    if x < 0 || y < 0 || x >= size as i32 || y >= size as i32 || coverage <= 0.0 {
        return;
    }
    let idx = (y as usize * size + x as usize) * 4;
    let src_a = (color[3] as f32 / 255.0) * coverage.clamp(0.0, 1.0);
    let dst_a = rgba[idx + 3] as f32 / 255.0;
    let out_a = src_a + dst_a * (1.0 - src_a);
    if out_a <= 0.0001 {
        return;
    }
    for c in 0..3 {
        let s = color[c] as f32 / 255.0;
        let d = rgba[idx + c] as f32 / 255.0;
        let out = (s * src_a + d * dst_a * (1.0 - src_a)) / out_a;
        rgba[idx + c] = (out * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    rgba[idx + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

fn draw_rounded_badge(
    rgba: &mut [u8],
    size: usize,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    radius: f32,
    fill: [u8; 4],
    border: [u8; 4],
) {
    let cx = (x0 + x1) * 0.5;
    let cy = (y0 + y1) * 0.5;
    let hx = ((x1 - x0) * 0.5 - radius).max(0.0);
    let hy = ((y1 - y0) * 0.5 - radius).max(0.0);

    for y in 0..size {
        for x in 0..size {
            let px = x as f32 + 0.5;
            let py = y as f32 + 0.5;
            let dx = (px - cx).abs() - hx;
            let dy = (py - cy).abs() - hy;
            let dist = (dx.max(0.0).powi(2) + dy.max(0.0).powi(2)).sqrt()
                + dx.max(dy).min(0.0)
                - radius;

            // Outer subtle contrast border (1.1px) + bright red fill
            let outer_cov = (0.75 - dist).clamp(0.0, 1.0);
            let inner_cov = (-0.45 - dist).clamp(0.0, 1.0);
            if outer_cov > 0.0 {
                if inner_cov >= 0.999 {
                    blend_pixel(rgba, size, x as i32, y as i32, fill, 1.0);
                } else {
                    blend_pixel(rgba, size, x as i32, y as i32, border, outer_cov);
                    if inner_cov > 0.0 {
                        blend_pixel(rgba, size, x as i32, y as i32, fill, inner_cov);
                    }
                }
            }
        }
    }
}

fn draw_badge_text(
    rgba: &mut [u8],
    size: usize,
    text: &str,
    box_x0: f32,
    box_y0: f32,
    box_x1: f32,
    box_y1: f32,
    scale: usize,
    gap: usize,
) {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return;
    }
    let char_w = 3 * scale;
    let char_h = 5 * scale;
    let total_w = chars.len() * char_w + chars.len().saturating_sub(1) * gap;
    let start_x = ((box_x0 + box_x1) * 0.5 - total_w as f32 * 0.5).round() as i32;
    let start_y = ((box_y0 + box_y1) * 0.5 - char_h as f32 * 0.5).round() as i32;

    for (ci, ch) in chars.iter().enumerate() {
        let rows = glyph_3x5(*ch);
        let gx = start_x + (ci * (char_w + gap)) as i32;
        for (ry, row_bits) in rows.iter().enumerate() {
            for rx in 0..3 {
                if (row_bits >> (2 - rx)) & 1 == 1 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            blend_pixel(
                                rgba,
                                size,
                                gx + (rx * scale + sx) as i32,
                                start_y + (ry * scale + sy) as i32,
                                [255, 255, 255, 255],
                                1.0,
                            );
                        }
                    }
                }
            }
        }
    }
}

fn build_tray_icon_with_badge(unread: u64) -> Option<Image<'static>> {
    let base = Image::from_bytes(TRAY_ICON_PNG).ok()?;
    if unread == 0 {
        return Some(base.to_owned());
    }

    let size = base.width() as usize;
    if size != 32 || base.height() != 32 {
        return Some(base.to_owned());
    }
    let mut rgba = base.rgba().to_vec();

    let label = if unread > 99 {
        "99+".to_string()
    } else {
        unread.to_string()
    };

    let fill = [239, 68, 68, 255]; // #EF4444
    let border = [127, 29, 29, 235]; // crisp dark-red outline for contrast

    match label.len() {
        1 => {
            draw_rounded_badge(&mut rgba, size, 12.0, 12.0, 31.5, 31.5, 9.75, fill, border);
            draw_badge_text(&mut rgba, size, &label, 12.0, 12.0, 31.5, 31.5, 2, 2);
        }
        2 => {
            draw_rounded_badge(&mut rgba, size, 6.0, 12.0, 31.5, 31.5, 9.5, fill, border);
            draw_badge_text(&mut rgba, size, &label, 6.0, 12.0, 31.5, 31.5, 2, 2);
        }
        _ => {
            draw_rounded_badge(&mut rgba, size, 2.0, 13.0, 31.5, 31.5, 9.0, fill, border);
            draw_badge_text(&mut rgba, size, &label, 2.0, 13.0, 31.5, 31.5, 2, 1);
        }
    }

    Some(Image::new_owned(rgba, 32, 32))
}

fn build_taskbar_overlay_badge(unread: u64) -> Option<Image<'static>> {
    if unread == 0 {
        return None;
    }
    let size = 32usize;
    let mut rgba = vec![0u8; size * size * 4];
    let label = if unread > 99 {
        "99+".to_string()
    } else {
        unread.to_string()
    };
    let fill = [239, 68, 68, 255];
    let border = [255, 255, 255, 230];

    draw_rounded_badge(&mut rgba, size, 1.5, 1.5, 30.5, 30.5, 14.5, fill, border);
    match label.len() {
        1 => draw_badge_text(&mut rgba, size, &label, 1.5, 1.5, 30.5, 30.5, 3, 2),
        2 => draw_badge_text(&mut rgba, size, &label, 1.5, 1.5, 30.5, 30.5, 3, 2),
        _ => draw_badge_text(&mut rgba, size, &label, 1.5, 1.5, 30.5, 30.5, 2, 1),
    }

    Some(Image::new_owned(rgba, 32, 32))
}

#[tauri::command]
fn update_tray_tooltip(unread_total: u64, app: AppHandle) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("main-tray") {
        let tooltip = if unread_total > 0 {
            format!("B24 Alt — непрочитанных: {unread_total}")
        } else {
            "B24 Alt — все сообщения прочитаны".to_string()
        };
        let _ = tray.set_tooltip(Some(tooltip));

        let badge_key = unread_total.min(100);
        let prev = LAST_TRAY_BADGE.swap(badge_key, Ordering::Relaxed);
        if prev != badge_key {
            if let Some(icon) = build_tray_icon_with_badge(unread_total) {
                let _ = tray.set_icon(Some(icon));
            }
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                {
                    let overlay = build_taskbar_overlay_badge(unread_total);
                    let _ = window.set_overlay_icon(overlay);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn focus_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http = Client::builder()
        .timeout(Duration::from_secs(25))
        .pool_max_idle_per_host(8)
        .user_agent(concat!("B24-Alt/", env!("CARGO_PKG_VERSION")))
        .build()
        .expect("failed to build reqwest client");

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let config_path = app_data_dir.join("config.json");
            let media_cache_dir = app_data_dir.join("media_cache");

            #[cfg(target_os = "windows")]
            {
                let aumid_dir = app_data_dir.clone();
                std::thread::spawn(move || {
                    ensure_windows_toast_aumid(&aumid_dir);
                });
            }

            let loaded_config = fs::read_to_string(&config_path)
                .ok()
                .and_then(|s| serde_json::from_str::<AppConfig>(&s).ok())
                .unwrap_or_default();

            app.manage(AppState {
                http,
                config: Mutex::new(loaded_config),
                config_path,
                media_cache_dir,
                app_data_dir,
                toast_queue: Mutex::new(Vec::new()),
            });

            // Pre-warm hidden Telegram-style toast overlay window for instant zero-lag popups
            let _ = ensure_toast_window(app.handle());

            // System tray menu
            let show_item = MenuItem::with_id(app, "show", "Открыть B24 Alt", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("B24 Alt")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _ = tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() != "main" {
                    api.prevent_close();
                    let _ = window.hide();
                    return;
                }
                let minimize_to_tray = window
                    .app_handle()
                    .try_state::<AppState>()
                    .and_then(|s| s.config.lock().ok().map(|c| c.minimize_to_tray))
                    .unwrap_or(true);

                if minimize_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    window.app_handle().exit(0);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_config,
            save_config,
            clear_config,
            bitrix_call,
            fetch_bitrix_file_data_url,
            get_bitrix_file_download_url,
            get_media_cache_stats,
            clear_media_cache,
            save_custom_wallpaper,
            load_custom_wallpaper,
            clear_custom_wallpaper,
            upload_chat_files,
            check_github_update,
            apply_github_update,
            update_tray_tooltip,
            focus_main_window,
            get_system_idle_info,
            get_toast_queue,
            push_toast_notification,
            dismiss_toast,
            dismiss_all_toasts,
            activate_toast
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
