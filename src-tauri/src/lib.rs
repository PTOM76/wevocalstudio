// ネイティブ版の本体。今の画面（Vite のビルド）を WebView2 で開き、ネイティブの機能（VST のホストなど。wevocal-lib/native）を独自のスキーム wevocal:// で出す
use std::sync::{Arc, OnceLock};
use tauri::Manager;
use wevocal_native::protocol::Host;

static HOST: OnceLock<Arc<Host>> = OnceLock::new();

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 処理（VST の計算など）は画面のスレッドを止めないよう、別のスレッドで答える
        .register_asynchronous_uri_scheme_protocol("wevocal", |_ctx, request, responder| {
            let Some(host) = HOST.get().cloned() else { return };
            std::thread::spawn(move || responder.respond(host.handle(request)));
        })
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            let cache = app.path().app_cache_dir()?.join("vst");
            let _ = HOST.set(Arc::new(Host::new(cache)));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
