// Public CoreGraphics listen-only tap. The callback never reads event text or stores key codes.
use super::*;
use std::ffi::c_void;
use std::sync::atomic::AtomicPtr;

type Ref = *mut c_void;
type Callback = unsafe extern "C" fn(Ref, u32, Ref, Ref) -> Ref;
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
    fn CGEventTapCreate(location: u32, placement: u32, options: u32, mask: u64, callback: Callback, user: Ref) -> Ref;
    fn CGEventTapEnable(tap: Ref, enable: bool);
    fn CGEventGetFlags(event: Ref) -> u64;
    fn CGEventGetIntegerValueField(event: Ref, field: u32) -> i64;
}
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFRunLoopCommonModes: Ref;
    fn CFMachPortCreateRunLoopSource(allocator: Ref, port: Ref, order: isize) -> Ref;
    fn CFRunLoopGetCurrent() -> Ref;
    fn CFRunLoopAddSource(run_loop: Ref, source: Ref, mode: Ref);
    fn CFRunLoopRun();
    fn CFRelease(value: Ref);
}
static TAP: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

pub fn permission_granted() -> bool { unsafe { CGPreflightListenEventAccess() } }
pub fn request_permission() -> bool {
    permission_granted() || unsafe { CGRequestListenEventAccess() }
}

// macOS virtual keys: printable ANSI/ISO/JIS keys and numeric keypad, excluding Return/Tab.
// Modifiers, navigation, function keys, shortcuts, key repeats and synthetic input are ignored.
fn counts(code: i64, flags: u64, repeat: i64, source_pid: i64, allow_injected: bool) -> bool {
    let printable = matches!(code, 0..=35 | 37..=47 | 49..=50 | 65 | 67 | 69 | 75 | 78 | 81..=89 | 91..=95);
    printable && flags & ((1 << 18) | (1 << 19) | (1 << 20)) == 0 && repeat == 0 && (source_pid == 0 || allow_injected)
}

unsafe extern "C" fn event(_proxy: Ref, kind: u32, event: Ref, _user: Ref) -> Ref {
    if kind == 0xffff_fffe { // macOS disabled a slow tap: recover only if still opted in.
        let tap = TAP.load(Ordering::Acquire);
        if !tap.is_null() && ENABLED.load(Ordering::Relaxed) { CGEventTapEnable(tap, true); }
    } else if kind == 10 && !event.is_null() && ENABLED.load(Ordering::Relaxed) {
        static ALLOW_INJECTED: std::sync::LazyLock<bool> = std::sync::LazyLock::new(|| std::env::var_os("MC_KEYS_COUNT_INJECTED").is_some());
        if counts(CGEventGetIntegerValueField(event, 9), CGEventGetFlags(event), CGEventGetIntegerValueField(event, 8), CGEventGetIntegerValueField(event, 41), *ALLOW_INJECTED) {
            if let Ok(mut times) = TIMES.try_lock() {
                if !ENABLED.load(Ordering::Relaxed) { return event; }
                let now = clock();
                times.push_back(now);
                while times.front().is_some_and(|t| now - t > 20.0) { times.pop_front(); }
            }
        }
    }
    event // listen-only; never suppresses or modifies input
}

pub fn set_enabled(on: bool) {
    let tap = TAP.load(Ordering::Acquire);
    if !tap.is_null() { unsafe { CGEventTapEnable(tap, on); } }
    if on && !STARTED.swap(true, Ordering::SeqCst) {
        if std::thread::Builder::new().name("mc-keys".into()).spawn(run).is_err() {
            STARTED.store(false, Ordering::SeqCst);
            ENABLED.store(false, Ordering::SeqCst);
        }
    }
}
fn run() {
    unsafe {
        let tap = CGEventTapCreate(1, 0, 1, 1 << 10, event, std::ptr::null_mut());
        if tap.is_null() {
            ENABLED.store(false, Ordering::SeqCst);
            STARTED.store(false, Ordering::SeqCst);
            return;
        }
        let source = CFMachPortCreateRunLoopSource(std::ptr::null_mut(), tap, 0);
        if source.is_null() {
            CFRelease(tap);
            ENABLED.store(false, Ordering::SeqCst);
            STARTED.store(false, Ordering::SeqCst);
            return;
        }
        TAP.store(tap, Ordering::Release);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, ENABLED.load(Ordering::SeqCst));
        CFRunLoopRun();
        TAP.store(std::ptr::null_mut(), Ordering::Release);
        CFRelease(source);
        CFRelease(tap);
        ENABLED.store(false, Ordering::SeqCst);
        STARTED.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn printable_input_only() {
        for code in [0, 12, 29, 49, 65, 82, 94, 95] { assert!(counts(code, 0, 0, 0, false)); }
        for code in [36, 48, 51, 53, 55, 56, 57, 58, 59, 76, 96, 102, 104, 123, 126] { assert!(!counts(code, 0, 0, 0, false)); }
        assert!(counts(0, (1 << 17) | (1 << 16), 0, 0, false)); // Shift/Caps Lock
        for flag in [1 << 18, 1 << 19, 1 << 20] { assert!(!counts(0, flag, 0, 0, false)); }
        assert!(!counts(0, 0, 1, 0, false));
        assert!(!counts(0, 0, 0, 123, false));
        assert!(counts(0, 0, 0, 123, true));
    }
    #[test]
    fn disabling_clears_timestamps() {
        TIMES.lock().unwrap().push_back(clock());
        super::super::set_enabled(false);
        assert!(super::super::recent(20.0).is_empty());
        assert!(!super::super::enabled());
    }
}
