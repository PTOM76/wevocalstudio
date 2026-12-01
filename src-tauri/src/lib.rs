// ネイティブ版の本体。今の画面（Vite のビルド）を WebView2 で開き、ネイティブの機能（VST のホストなど。wevocal-lib/native）を独自のスキーム wevocal:// で出す
mod dsp;
mod update;

use std::sync::{Arc, OnceLock};
use tauri::Manager;
use wevocal_native::protocol::Host;

static HOST: OnceLock<Arc<Host>> = OnceLock::new();

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 2 つ目の起動は、最初のアプリに渡す（ファイルが付いていれば、既存の窓で開く。PWA の launch_handler の focus-existing と同じ）
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let files: Vec<String> = argv.into_iter().skip(1).filter(|a| !a.starts_with('-')).collect();
            if let Some(host) = HOST.get() {
                host.set_launch(files);
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
                let _ = w.eval("window.__wevocalLaunch && window.__wevocalLaunch()");
            }
        }))
        // 窓の大きさと位置を覚える（PWA ではブラウザーが覚えている）
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // 処理（VST の計算など）は画面のスレッドを止めないよう、別のスレッドで答える
        .register_asynchronous_uri_scheme_protocol("wevocal", |_ctx, request, responder| {
            let Some(host) = HOST.get().cloned() else { return };
            std::thread::spawn(move || responder.respond(host.handle(request)));
        })
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            // メインのウィンドウ（設定の 1 つ目）。サブウィンドウ（WindowPortal が開く空のページ）だけを許し、ほかのページは開かせない。
            // サブウィンドウは URL 欄の無い Tauri のウィンドウで開き、ページのタイトルを窓のタイトルにする
            let config = app.config().app.windows[0].clone();
            let app_name = config.title.clone();
            let opener = app.handle().clone();
            let links = app.handle().clone();
            let nav = app.handle().clone();
            let count = std::sync::atomic::AtomicUsize::new(0);
            let main_name = app_name.clone();
            let sub_name = app_name.clone();
            tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
                // ページのタイトル（プロジェクトの名前）を窓のタイトルにする（インストールした PWA と同じ）
                .on_document_title_changed(move |window, title| {
                    let _ = window.set_title(&window_title(&title, &main_name));
                })
                // アプリの外のページへは移らず、既定のブラウザーで開く（リンクを押したとき）
                .on_navigation(move |url| {
                    if is_app_url(url) {
                        return true;
                    }
                    open_external(&nav, url);
                    false
                })
                .on_new_window(move |url, features| {
                    if url.as_str() != "about:blank" {
                        // 外のページ（ユーザーガイドなど）は既定のブラウザーで開く
                        if !is_app_url(&url) {
                            open_external(&links, &url);
                        }
                        return tauri::webview::NewWindowResponse::Deny;
                    }
                    let label = format!("sub-{}", count.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
                    let name = sub_name.clone();
                    let mut builder = tauri::WebviewWindowBuilder::new(&opener, label, tauri::WebviewUrl::External(url))
                        .window_features(features)
                        .on_document_title_changed(move |window, title| {
                            // ページが閉じたいとき（pevenmui の WindowPortal が印のタイトルにする）は、窓ごと閉じる
                            if title == "__wevocal_close__" {
                                let _ = window.destroy();
                                return;
                            }
                            let _ = window.set_title(&window_title(&title, &name));
                        });
                    // 持ち主をメインのウィンドウにする（タスクバーに別のアプリのように並ばず、メインの手前に出る）
                    if let Some(main) = opener.get_webview_window("main") {
                        if let Ok(b) = builder.parent(&main) {
                            builder = b;
                        } else {
                            return tauri::webview::NewWindowResponse::Deny;
                        }
                    }
                    let built = builder.build();
                    match built {
                        Ok(window) => tauri::webview::NewWindowResponse::Create { window },
                        Err(_) => tauri::webview::NewWindowResponse::Deny,
                    }
                })
                .build()?;
            // 閉じるボタン: ページに保存していない変更の確認を頼む（WebView2 は窓を閉じるときに beforeunload の確認を出さない）。
            // ページが答えないときに閉じられなくならないよう、3 秒以内にもう一度押したら確認せずに閉じる
            if let Some(main) = app.get_webview_window("main") {
                let w = main.clone();
                let last = std::sync::Mutex::new(None::<std::time::Instant>);
                main.on_window_event(move |e| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                        let mut l = last.lock().unwrap();
                        if l.is_some_and(|t| t.elapsed().as_secs() < 3) {
                            return;
                        }
                        *l = Some(std::time::Instant::now());
                        api.prevent_close();
                        let _ = w.eval("(window.__wevocalRequestClose || (() => fetch('http://wevocal.localhost/app/close', { method: 'POST' })))()");
                    }
                });
            }
            let cache = app.path().app_cache_dir()?.join("vst");
            let host = Arc::new(Host::new(cache));
            // プラグインの画面は UI のスレッドで開き、アプリのウィンドウの前に出す
            let handle = app.handle().clone();
            let owner = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map_or(0, |h| h.0 as isize);
            host.set_ui(Box::new(move |f| { let _ = handle.run_on_main_thread(f); }), owner);
            // 音の処理の呼び出しは、127.0.0.1 の窓口で受ける（独自のスキームより速い）
            if let Err(e) = host.start_server() {
                log::warn!("native server: {e}");
            }
            // 32 ビットの VST を動かす子のプロセス（インストールしたものは resources、開発中は lib のビルド先）
            let vst32 = [app.path().resource_dir().ok().map(|d| d.join("wevocal-vst32.exe")), Some(std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../wevocal-lib/native/target/i686-pc-windows-msvc/release/wevocal-vst32.exe"))];
            if let Some(exe) = vst32.into_iter().flatten().find(|p| p.exists()) {
                host.set_vst32(exe);
            }
            // onnx（ボーカル抽出など）をネイティブで動かす。onnxruntime の DLL は初めて使うときに取ってきて、ここに置く
            if let Ok(dir) = app.path().app_data_dir() {
                host.set_onnx(dir.join("onnxruntime"));
            }
            // 関連付けたファイルをダブルクリックして起動したとき、そのファイルを画面に渡す
            host.set_launch(std::env::args().skip(1).filter(|a| !a.starts_with('-')).collect());
            // ページが閉じてよいと答えたら、アプリを終える（VST の画面などのほかの窓も閉じる）
            let exit = app.handle().clone();
            host.set_close(Arc::new(move || exit.exit(0)));
            // ピッチの処理などをネイティブで（Worker が wasm の代わりに呼ぶ）
            // アプリの更新（/app/update）と、ピッチの処理など（/dsp）
            let updater = app.handle().clone();
            host.set_extra(Arc::new(move |m, p, q, b| update::handle(&updater, p).or_else(|| dsp::handle(m, p, q, b))));
            let _ = HOST.set(host);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 窓のタイトル。WebView2 はページのタイトルがまだ無いとき、URL のホスト名（tauri.localhost など）を知らせてくるので、そのときはアプリの名前にする
fn window_title(title: &str, app_name: &str) -> String {
    if title.trim().is_empty() || title.contains("localhost") || title.starts_with("about:") {
        app_name.to_string()
    } else {
        title.to_string()
    }
}

/// アプリの中のページか（配布用は tauri.localhost、開発中は localhost の開発サーバー、空のページ、blob、data）
fn is_app_url(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "about" | "blob" | "data" | "tauri") || url.host_str().is_some_and(|h| h == "localhost" || h.ends_with(".localhost") || h == "127.0.0.1")
}

/// 外のページを既定のブラウザーで開く（http と https、mailto だけ）
fn open_external(app: &tauri::AppHandle, url: &tauri::Url) {
    use tauri_plugin_opener::OpenerExt;
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}
