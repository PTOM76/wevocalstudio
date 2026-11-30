// ネイティブ版の更新（Tauri の updater）。画面（pevenmui の UpdatePrompt）が /app/update/check で新しい版を確かめ、/app/update/install でダウンロードしてインストールし、再起動する
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

/// 確かめて見つかった版（インストールのときに使う）
static FOUND: Mutex<Option<Update>> = Mutex::new(None);

pub fn handle(app: &AppHandle, path: &str) -> Option<Result<Vec<u8>, String>> {
    match path {
        "/app/update/check" => Some(check(app)),
        "/app/update/install" => Some(install(app)),
        _ => None,
    }
}

fn check(app: &AppHandle) -> Result<Vec<u8>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let found = tauri::async_runtime::block_on(updater.check()).map_err(|e| e.to_string())?;
    let v = found.as_ref().map_or(serde_json::Value::Null, |u| serde_json::json!({ "version": u.version }));
    *FOUND.lock().unwrap() = found;
    Ok(v.to_string().into_bytes())
}

fn install(app: &AppHandle) -> Result<Vec<u8>, String> {
    let u = FOUND.lock().unwrap().take().ok_or("no update")?;
    tauri::async_runtime::block_on(u.download_and_install(|_, _| {}, || {})).map_err(|e| e.to_string())?;
    app.restart()
}
