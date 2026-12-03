// Typing speed for the pet. A low-level keyboard hook that only counts: it records the *time* of each
// key press that produces text (letters, digits, space, punctuation), never which key it was, and keeps
// the last 20 seconds. Shortcuts, repeats and injected keys do not count. macOS uses a listen-only
// event tap, off by default, with Input Monitoring permission requested only from Settings.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

static ENABLED: AtomicBool = AtomicBool::new(false);
static STARTED: AtomicBool = AtomicBool::new(false);
static TIMES: Mutex<VecDeque<f64>> = Mutex::new(VecDeque::new());

fn clock() -> f64 {
    static T0: OnceLock<Instant> = OnceLock::new();
    T0.get_or_init(Instant::now).elapsed().as_secs_f64()
}

pub fn now() -> f64 {
    clock()
}

/// Turn counting on or off (the hook is installed the first time it's turned on).
pub fn set_enabled(on: bool) {
    #[cfg(target_os = "macos")]
    let on = on && permission_granted();
    ENABLED.store(on, Ordering::SeqCst);
    if !on {
        TIMES.lock().unwrap().clear();
    }
    #[cfg(windows)]
    if on && !STARTED.swap(true, Ordering::SeqCst) {
        std::thread::Builder::new().name("mc-keys".into()).spawn(win::run).ok();
    }
    #[cfg(target_os = "macos")]
    mac::set_enabled(on);
    #[cfg(not(any(windows, target_os = "macos")))]
    let _ = &STARTED;
}

/// Key-press times (this module's clock) within the last `secs` seconds.
pub fn recent(secs: f64) -> Vec<f64> {
    let t = clock();
    TIMES.lock().unwrap().iter().copied().filter(|k| t - k <= secs).collect()
}

#[cfg(windows)]
mod win {
    use super::*;
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN};
    use windows::Win32::UI::WindowsAndMessaging::*;

    fn counts(vk: u32) -> bool {
        matches!(vk,
            0x20 // space
            | 0x30..=0x39 // digits
            | 0x41..=0x5A // letters
            | 0x60..=0x6F // numpad
            | 0xBA..=0xC0 | 0xDB..=0xDF | 0xE2) // punctuation
    }

    static COUNT_INJECTED: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| std::env::var_os("MC_KEYS_COUNT_INJECTED").is_some());

    /// keys currently held, so auto-repeat (more key-downs without a key-up) isn't counted
    static DOWN: Mutex<[bool; 256]> = Mutex::new([false; 256]);

    unsafe extern "system" fn hook(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        let msg = wp.0 as u32;
        if code >= 0 && ENABLED.load(Ordering::Relaxed) {
            let kb = &*(lp.0 as *const KBDLLHOOKSTRUCT);
            let vk = (kb.vkCode & 0xff) as usize;
            if msg == WM_KEYUP || msg == WM_SYSKEYUP {
                if let Ok(mut d) = DOWN.try_lock() {
                    d[vk] = false;
                }
            } else if msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN {
                let repeat = DOWN.try_lock().map(|mut d| std::mem::replace(&mut d[vk], true)).unwrap_or(false);
                // dev: MC_KEYS_COUNT_INJECTED=1 also counts synthetic key presses (for automated tests)
                let injected = kb.flags.0 & LLKHF_INJECTED.0 != 0 && !*COUNT_INJECTED;
                let held = |vk: u16| GetAsyncKeyState(vk as i32) as u16 & 0x8000 != 0;
                let shortcut = held(VK_CONTROL.0) || held(VK_MENU.0) || held(VK_LWIN.0) || held(VK_RWIN.0);
                if !repeat && !injected && !shortcut && counts(kb.vkCode) {
                    if let Ok(mut t) = TIMES.try_lock() {
                        let now = clock();
                        t.push_back(now);
                        while t.front().is_some_and(|f| now - f > 20.0) {
                            t.pop_front();
                        }
                    }
                }
            }
        }
        CallNextHookEx(None, code, wp, lp)
    }

    pub fn run() {
        unsafe {
            let inst = GetModuleHandleW(None).unwrap_or_default();
            let Ok(_h) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook), Some(inst.into()), 0) else { return };
            // a low-level hook needs a message loop on its thread
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
}

/// Whether the meter is actually enabled (permission can prevent activation).
pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
#[path = "keys_mac.rs"]
mod mac;

#[cfg(target_os = "macos")]
pub fn permission_granted() -> bool { mac::permission_granted() }

#[cfg(target_os = "macos")]
pub fn request_permission() -> bool { mac::request_permission() }
