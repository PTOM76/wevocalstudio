// マウスの左ボタンが押されているか（macOS は CoreGraphics、Linux は X11。別の窓を端に寄せて離した瞬間を知るため。Windows は lib.rs で GetAsyncKeyState）

/// macOS: 今のマウスの左ボタンの状態
#[cfg(target_os = "macos")]
pub fn mac_left_down() -> bool {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    }
    // kCGEventSourceStateCombinedSessionState = 0、kCGMouseButtonLeft = 0
    unsafe { CGEventSourceButtonState(0, 0) }
}

/// Linux: X11 に聞く（libX11 を動いているときに読み込む）。X11 でない（Wayland だけの）ときや、読み込めないときは None
#[cfg(target_os = "linux")]
pub fn x11_left_down() -> Option<bool> {
    use std::ffi::c_void;
    use std::sync::OnceLock;
    type OpenDisplay = unsafe extern "C" fn(*const i8) -> *mut c_void;
    type DefaultRoot = unsafe extern "C" fn(*mut c_void) -> u64;
    type QueryPointer = unsafe extern "C" fn(*mut c_void, u64, *mut u64, *mut u64, *mut i32, *mut i32, *mut i32, *mut i32, *mut u32) -> i32;
    struct X {
        _lib: libloading::Library,
        display: usize,
        root: u64,
        query: QueryPointer,
    }
    static X11: OnceLock<Option<X>> = OnceLock::new();
    let x = X11
        .get_or_init(|| unsafe {
            let lib = libloading::Library::new("libX11.so.6").ok()?;
            let open: OpenDisplay = *lib.get(b"XOpenDisplay\0").ok()?;
            let root: DefaultRoot = *lib.get(b"XDefaultRootWindow\0").ok()?;
            let query: QueryPointer = *lib.get(b"XQueryPointer\0").ok()?;
            let display = open(std::ptr::null());
            if display.is_null() {
                return None;
            }
            Some(X { root: root(display), display: display as usize, query, _lib: lib })
        })
        .as_ref()?;
    let (mut r, mut c, mut rx, mut ry, mut wx, mut wy, mut mask) = (0u64, 0u64, 0i32, 0i32, 0i32, 0i32, 0u32);
    let ok = unsafe { (x.query)(x.display as *mut c_void, x.root, &mut r, &mut c, &mut rx, &mut ry, &mut wx, &mut wy, &mut mask) };
    // Button1Mask = 1 << 8
    (ok != 0).then_some(mask & (1 << 8) != 0)
}