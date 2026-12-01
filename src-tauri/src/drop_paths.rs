// ネイティブ版（Windows）で、画面にドロップしたファイルの場所を受け取る。画面の側がドロップのファイルを WebView2 の postMessageWithAdditionalObjects で渡すと、
// ここで WebView2 からファイルの場所を読んで覚える。画面は /app/dropped で受け取る（HTML のドラッグ＆ドロップはそのまま使える）
use std::sync::Mutex;

/// 最後に受け取ったファイルの場所（渡された順）
static PATHS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// 受け取った場所（取ったら消える）
pub fn take() -> Vec<String> {
    std::mem::take(&mut *PATHS.lock().unwrap())
}

/// 窓の WebView2 に、ファイル付きのメッセージを受け取る処理を付ける
#[cfg(windows)]
pub fn hook(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use webview2_com::WebMessageReceivedEventHandler;
        use windows_core::Interface;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let handler = WebMessageReceivedEventHandler::create(Box::new(|_sender, args| {
            let Some(args) = args else { return Ok(()) };
            let Ok(args2) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else { return Ok(()) };
            let Ok(objects) = args2.AdditionalObjects() else { return Ok(()) };
            let mut count = 0u32;
            objects.Count(&mut count)?;
            let mut out = Vec::new();
            for i in 0..count {
                let Some(file) = objects.GetValueAtIndex(i).ok().and_then(|o| o.cast::<ICoreWebView2File>().ok()) else { continue };
                let mut path = windows_core::PWSTR::null();
                file.Path(&mut path)?;
                out.push(webview2_com::take_pwstr(path));
            }
            if !out.is_empty() {
                *PATHS.lock().unwrap() = out;
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

#[cfg(not(windows))]
pub fn hook(_window: &tauri::WebviewWindow) {}
