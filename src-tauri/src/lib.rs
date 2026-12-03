// ネイティブ版の本体。今の画面（Vite のビルド）を WebView2 で開き、ネイティブの機能（VST のホストなど。wevocal-lib/native）を独自のスキーム wevocal:// で出す
mod dsp;
mod drop_paths;
#[cfg(not(windows))]
mod pointer;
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
            if let Some(w) = app.get_webview_window("main").or_else(|| app.webview_windows().into_values().find(|w| w.label().starts_with("app-"))) {
                let _ = w.unminimize();
                let _ = w.set_focus();
                let _ = w.eval("window.__wevocalLaunch && window.__wevocalLaunch()");
            }
        }))
        // メインの窓の大きさと位置を覚える（PWA ではブラウザーが覚えている）。サブウィンドウはページが位置を決める
        .plugin(tauri_plugin_window_state::Builder::default().with_filter(|label| label == "main").build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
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
            // メインのウィンドウ（設定の 1 つ目）。窓の決まりごとは attach（サブウィンドウ、新しいウィンドウ、外のリンク、タイトル）
            let config = app.config().app.windows[0].clone();
            let name = config.title.clone();
            attach(tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?, app.handle().clone(), name).build()?;
            // 閉じるボタン: ページに保存していない変更の確認を頼む（WebView2 は窓を閉じるときに beforeunload の確認を出さない）
            if let Some(main) = app.get_webview_window("main") {
                guard_close(&main, false);
                // ドロップしたファイルの場所を WebView2 から受け取る（Windows）
                drop_paths::hook(&main);
            }
            let cache = app.path().app_cache_dir()?.join("vst");
            let host = Arc::new(Host::new(cache));
            // プラグインの画面は UI のスレッドで開き、アプリのウィンドウの前に出す
            let handle = app.handle().clone();
            #[cfg(windows)]
            let owner = app.get_webview_window("main").and_then(|w| w.hwnd().ok()).map_or(0, |h| h.0 as isize);
            #[cfg(not(windows))]
            let owner = 0;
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
            // ほかのアプリの窓（新しいウィンドウ）が残っていれば、メインの窓だけ閉じる
            host.set_close(Arc::new(move || {
                let others = exit.webview_windows().keys().any(|l| l.starts_with("app-"));
                match exit.get_webview_window("main") {
                    Some(w) if others => {
                        let _ = w.destroy();
                    }
                    _ => exit.exit(0),
                }
            }));
            // ピッチの処理などをネイティブで（Worker が wasm の代わりに呼ぶ）
            // アプリの更新（/app/update）と、ピッチの処理など（/dsp）
            let updater = app.handle().clone();
            let windows = app.handle().clone();
            host.set_extra(Arc::new(move |m, p, q, b| update::handle(&updater, p).or_else(|| window_api(&windows, p, q)).or_else(|| dsp::handle(m, p, q, b))));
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
        // WebView2 の知らせの中で ShellExecute を呼ぶと開かないことがあるため、別のスレッドで開く
        let (app, url) = (app.clone(), url.to_string());
        std::thread::spawn(move || {
            let _ = app.opener().open_url(url, None::<&str>);
        });
    }
}

static COUNT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// アプリの窓の決まりごと: ページのタイトルを窓のタイトルにする（閉じる印なら閉じる）、外のページは既定のブラウザーで開く、
/// 空のページはサブウィンドウ（持ち主はメイン。URL 欄なし）、アプリのページは新しいウィンドウ（別の窓としてタスクバーに並ぶ）にする
fn attach<'a>(builder: tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle>, app: tauri::AppHandle, name: String) -> tauri::WebviewWindowBuilder<'a, tauri::Wry, tauri::AppHandle> {
    let nav = app.clone();
    let title_name = name.clone();
    builder
        // ファイルのドロップは画面（HTML の drop）で受ける
        .disable_drag_drop_handler()
        .on_document_title_changed(move |window, title| {
            // ページが閉じたいとき（pevenmui の WindowPortal と useLeaveGuard が印のタイトルにする）は、窓ごと閉じる
            if title == "__wevocal_close__" {
                let _ = window.destroy();
                return;
            }
            let _ = window.set_title(&window_title(&title, &title_name));
        })
        .on_navigation(move |url| {
            if is_app_url(url) {
                return true;
            }
            open_external(&nav, url);
            false
        })
        .on_new_window(move |url, features| {
            if !is_app_url(&url) {
                open_external(&app, &url);
                return tauri::webview::NewWindowResponse::Deny;
            }
            let n = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let sub = url.as_str() == "about:blank";
            let label = format!("{}-{n}", if sub { "sub" } else { "app" });
            let mut b = attach(tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::External(url)), app.clone(), name.clone());
            if sub {
                // 持ち主をメインのウィンドウにする（タスクバーに別のアプリのように並ばず、メインの手前に出る）
                b = b.window_features(features);
                if let Some(main) = app.get_webview_window("main") {
                    match b.parent(&main) {
                        Ok(p) => b = p,
                        Err(_) => return tauri::webview::NewWindowResponse::Deny,
                    }
                }
            } else {
                b = b.inner_size(1280.0, 800.0);
            }
            match b.build() {
                Ok(window) => {
                    let _ = window.set_theme(*THEME.lock().unwrap());
                    if !sub {
                        guard_close(&window, true);
                    }
                    tauri::webview::NewWindowResponse::Create { window }
                }
                Err(_) => tauri::webview::NewWindowResponse::Deny,
            }
        })
}

/// 閉じるボタンで、ページに保存していない変更の確認を頼む。ページが答えないときに閉じられなくならないよう、3 秒以内にもう一度押したら確認せずに閉じる。
/// only は、アプリを終えずにこの窓だけ閉じる（新しいウィンドウ）
fn guard_close(window: &tauri::WebviewWindow, only: bool) {
    let w = window.clone();
    let last = std::sync::Mutex::new(None::<std::time::Instant>);
    window.on_window_event(move |e| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = e {
            let mut l = last.lock().unwrap();
            if l.is_some_and(|t| t.elapsed().as_secs() < 3) {
                return;
            }
            *l = Some(std::time::Instant::now());
            api.prevent_close();
            let _ = w.eval(if only { "window.__wevocalRequestClose ? window.__wevocalRequestClose(true) : (document.title = '__wevocal_close__')" } else { "(window.__wevocalRequestClose || (() => fetch('http://wevocal.localhost/app/close', { method: 'POST' })))()" });
        }
    });
}

/// アプリの配色（窓を新しく作るときにも当てる。None はシステムに従う）
static THEME: std::sync::Mutex<Option<tauri::Theme>> = std::sync::Mutex::new(None);

/// 窓の操作（画面から呼ぶ）。/app/reveal?path= はファイルの場所を開く。/app/theme?dark=1 はすべての窓のタイトルバーをアプリの配色に合わせる、/app/fullscreen は呼んだ窓（無ければメイン）の全画面を切り替える
fn window_api(app: &tauri::AppHandle, path: &str, q: &std::collections::HashMap<String, String>) -> Option<Result<Vec<u8>, String>> {
    match path {
        "/app/theme" => {
            let theme = match q.get("dark").map(String::as_str) {
                Some("1") => Some(tauri::Theme::Dark),
                Some("0") => Some(tauri::Theme::Light),
                _ => None,
            };
            *THEME.lock().unwrap() = theme;
            for w in app.webview_windows().values() {
                let _ = w.set_theme(theme);
            }
            Some(Ok(Vec::new()))
        }
        // ファイルの場所をエクスプローラー（macOS は Finder）で開き、そのファイルを選ぶ（書き出したファイルなど）
        "/app/reveal" => {
            use tauri_plugin_opener::OpenerExt;
            let path = q.get("path").cloned().unwrap_or_default();
            Some(app.opener().reveal_item_in_dir(&path).map(|_| Vec::new()).map_err(|e| e.to_string()))
        }
        // OS の通知（長い処理が、窓を裏に回している間に終わったとき）
        "/app/notify" => {
            use tauri_plugin_notification::NotificationExt;
            let title = q.get("title").cloned().unwrap_or_default();
            let body = q.get("body").cloned().unwrap_or_default();
            Some(app.notification().builder().title(title).body(body).show().map(|_| Vec::new()).map_err(|e| e.to_string()))
        }
        // 画面にドロップしたファイルの場所（drop_paths.rs。取ったら消える）
        "/app/dropped" => Some(Ok(serde_json::to_vec(&drop_paths::take()).unwrap_or_default())),
        // マウスの左ボタンが押されているか（別の窓を端に寄せて離した瞬間を知る。Windows、macOS、Linux の X11。分からなければ null）
        "/app/pointer" => {
            #[cfg(windows)]
            let down = serde_json::json!(unsafe { windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(0x01) } as u16 & 0x8000 != 0);
            #[cfg(target_os = "macos")]
            let down = serde_json::json!(pointer::mac_left_down());
            #[cfg(target_os = "linux")]
            let down = pointer::x11_left_down().map_or(serde_json::Value::Null, |d| serde_json::json!(d));
            Some(Ok(down.to_string().into_bytes()))
        }
        "/app/fullscreen" => {
            let w = q.get("label").and_then(|l| app.get_webview_window(l)).or_else(|| app.get_webview_window("main"));
            if let Some(w) = w {
                let on = w.is_fullscreen().unwrap_or(false);
                let _ = w.set_fullscreen(!on);
            }
            Some(Ok(Vec::new()))
        }
        _ => None,
    }
}