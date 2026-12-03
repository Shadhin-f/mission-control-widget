# Mission Control: pure Rust edition 1.5.0

The same widget with **no web view at all**: the interface is drawn natively on the GPU with
[egui](https://github.com/emilk/egui) (OpenGL), and everything behind it is Rust. It looks and
behaves like the other editions: the same notch, pet and moods, tabs, charts, controls, chat, cleaner
and Extreme mode, with the same sizes, colours, easing curves and timings (ported from
`renderer/styles.css` and `renderer/app.js`). It adds a **Credits** tab listing the project's GitHub
contributors, and a **Power** tab on Windows and macOS: live power draw and what it costs per day, week, month
and year.

## macOS 1.5.0

The native Apple Silicon installer now includes the Windows 1.5 pet updates: music reactions, typing
speed and best-speed celebrations, calmer pointer-shake detection, network glow, fullscreen squish,
idle gestures, comfy moods and health checks. The old clock stays removed. The
**Show sides only on hover** setting still lets you keep just the pet visible when collapsed.

On Mac, Music/Spotify metadata drives the dance. Music's track BPM is used when present; otherwise
the pulse is a genre-based tempo estimate. This is not a live audio-level meter and does not record
system audio or use the microphone. A running player may request Automation permission; denied or
unavailable metadata leaves music reactions off. Other players retain media-key controls but do not
supply pet metadata.

**Typing speed** is off by default on macOS. Enable it in Settings, allow **Mission Control Native**
in System Settings → Privacy & Security → Input Monitoring, then restart if macOS requests it. The
listen-only event tap counts printable key-down timestamps, ignoring shortcuts, repeats and injected
input; it never reads text or retains key identities. Turning the setting off disables the tap and
clears timestamps. Without permission the counter stays inactive; no permission prompt appears on
startup. Windows keeps its existing default-on behavior.

Windows taskbar/Start-menu theming remains Windows-specific. Apple Silicon is tested; Intel builds
and older macOS releases still need hardware validation. See [installer verification](../installers/README.md).

## Health checks and the pet's moods

The widget watches for trouble: a check runs shortly after startup, whenever the PC is under real strain
(CPU above 92% for 90 s, RAM above 92% for 30 s, the GPU at 84°C or more for 30 s, a disk under 6% free,
or heavy load for over a minute), and after a fullscreen session of 5 minutes or more. Each kind of
check waits 20 minutes before it can run again (6 hours for a full disk).

- With **Claude Code** connected, Haiku (low effort, no tools, no saved session) reads a snapshot of the
  stats and the busiest processes and replies with a verdict, a suggestion and, when an agent could
  help, a fix. With **Codex**, its smallest listed model does the same at low reasoning effort in a
  read-only sandbox. Without either, the widget still warns, using its own reading.
- Findings pop up under the notch. **Fix it** opens the chat and hands the job to the top model (Opus at
  high effort, or Codex at high reasoning effort), under your chat permission mode. It is told to check
  the current state first and to ask before closing apps, deleting anything or changing settings.
- Every check (with its snapshot) and an hourly summary of CPU, RAM, GPU and network are kept in
  `health-log.json` next to the settings. The Overview tab lists recent checks, has a **Check now**
  button, and shows the last 24 hours' peaks. Settings → *Health checks* turns it all off.

The pet gets **comfy** after 10 minutes of everything being normal (CPU under 60%, RAM under 85%, no
open warning, someone at the PC): happy eyes and blush, and every 18–38 s a jolly bit (a double hop, a
little dance, a tune or a sparkly wink). Version 1.5 replaces the older rocket ride with brighter
network-speed eye glow at 10, 20 and 40 MB/s, matching the latest Windows behavior.

## Power and electricity cost

The Power tab works on Windows and macOS. It detects the CPU and every graphics adapter, and reads each
part's power from the best source available:

| Part | Source |
| --- | --- |
| CPU | Windows' energy meter (the CPU's own power sensors) where the CPU exposes it, which most Intel CPUs do; otherwise load × typical power for its thread count |
| NVIDIA GPUs | NVIDIA's driver library (`nvml.dll`, installed with the driver) |
| AMD, Intel Arc and other GPUs | Load (from Windows' GPU counters, any vendor) × typical power for the card's memory size |
| Built-in graphics | Counted inside the CPU's reading (estimated with it when that isn't available) |
| Laptop battery | Charge rate while plugged in; the real drain while on battery |
| Motherboard, RAM, drives, fans; power supply loss; monitors | Typical values, adjustable, or calibrated against a plug-in power meter |

Every figure is labelled measured, estimated or "your value", and the page shows what share of the
total is measured. Energy drawn from the wall is added up per day in `power-log.json` next to the
settings, which gives actual totals; projections use the average power while the PC is on × the hours
it is on per day (learned from past days, 8 h until a full day is tracked, or your setting). It counts
while the app runs, including while the widget idles during fullscreen games. Accuracy is roughly
10–20% against a wall meter on a desktop with a measured CPU and GPU, better after calibrating.

### macOS power sources

The Mac backend reads battery current/voltage, charging state, Metal GPU identities/load, and the user's currency without administrator privileges. On supported MacBooks, optional IORegistry adapter telemetry provides **DC input at the Mac connector**. Its voltage/current product must agree with the reported power before it is used. This telemetry is undocumented and may be absent on other models or macOS versions.

DC input and battery drain are measured when available; CPU/GPU/component allocations remain estimates. Charger losses and wall electricity costs are estimates unless calibrated with a wall meter. The UI labels this boundary. Charging power is included once in the DC total; on battery, the current wall-power reading is zero and energy is counted when recharging, matching the Windows edition. When no total sensor is available (including many desktop/Intel Macs), the page uses labelled load-based estimates. A manual component override switches back to the component model; wall-meter calibration of a measured DC total adjusts charger efficiency.

The new neon charts, cost projections, adjustable tariff/currency/hours, daily log and history use the same shared implementation on both platforms. Historical amounts are estimates rather than utility-billing readings. macOS's Dock remains the native Dock; Windows taskbar/Start-menu theming is Windows-specific.

| | Electron edition | Pure Rust edition |
| --- | --- | --- |
| Download / install size | ~300 MB | 4.1 MB installer, 7 MB app |
| Memory while idle (Windows) | ~364 MB in 4 processes | ~87 MB in 1 process |
| CPU while idle (Windows, one core) | ~10% | ~3% |

Measured on one Windows 11 PC (i5-12400, RTX 3060), widget collapsed, same settings.

## Install

- **Windows:** run `installers/Mission Control Native_1.5.0_x64-setup.exe`. It installs for your
  user account only (no admin rights). SmartScreen may warn because the installer isn't code-signed:
  click **More info**, then **Run anyway**.
- **macOS (Apple Silicon):** download [`Mission Control Native_1.5.0_aarch64.dmg`](../installers/Mission%20Control%20Native_1.5.0_aarch64.dmg), open it and drag **Mission Control Native** into Applications. This is the pure Rust/egui build, distinct from the older Tauri installer named `Mission Control_...dmg`. The local build is ad-hoc signed and is not Apple-notarized; macOS may require approval in Privacy & Security before first use.
- **Intel Mac:** build locally on an Intel Mac with the script below; no tested Intel installer is included.

Run only one edition at a time: they all sit in the same spot at the top of the screen, share one
settings file and use the same "launch at startup" entry.

## The pet

Besides its moods (calm, happy, thinking, stressed, sleepy, comfy), the pet reacts to what you do:

- **Music:** headphones on, and a dance that follows the beat of what's playing (read from Windows' media
  controls and the output level on Windows, or Music/Spotify metadata and an estimated tempo pulse on macOS). The style follows the genre, guessed from the track's tags, title
  and artist: a rave with colour-cycling eyes (electronic), headbanging (rock), a nod with shades (hip
  hop), a slow eyes-closed sway (lo-fi, jazz), conducting (classical), a droop with a tear (sad songs)
  and a happy bounce (everything else).
- **Typing** (Windows and opt-in on macOS): it looks down at a tiny keyboard and taps along, with your live words per minute
  and your best under the notch. Beating your best earns a celebration when you pause. It only counts
  key presses, never which keys; turn it off in Settings → Typing speed.
- **Network speed:** the eyes glow brighter at 10, 20 and 40 MB/s.
- **Shaking the pointer:** a real shake (a second or two of wide back-and-forth, not a little wiggle)
  makes it dizzy (spiral eyes, stars); keep doing it and it gets cross.
- **Fullscreen video:** it gets squished flat up against the top of the screen as the widget steps aside,
  then pops back down and shakes it off.
- **Idle:** now and then it looks around, stretches, hops, waves or yawns. A click sends hearts up.

## Extreme mode dock (Windows)

On Windows, Extreme mode themes the Start menu and accent colours like the other editions and, in
place of the full-width taskbar, shows a centred **Mission Control dock**:

- Start button, your taskbar's pinned apps (same order), then other running apps after a divider.
- macOS-style magnification under the pointer, the app's name above it, a launch bounce, and a cyan
  dot under running apps (a wider bar for the app in front).
- Click: open, switch to, or minimise the app in front (cycles through an app's windows).
  Middle-click: a new window. Right-click: New window / Close window.
- The Windows taskbar is set to auto-hide while the dock is on, so the tray, clock and notifications
  slide up at the bottom edge as usual (the dock steps aside meanwhile). The dock reserves its strip
  like the taskbar did, so maximised windows end above it.
- Turning Extreme mode off, or quitting, restores your taskbar setting and colours exactly.

## Build from source

Prerequisites are the same as for the Tauri edition (Rust via rustup; on Windows the Visual Studio
Build Tools with *Desktop development with C++*; on macOS the Xcode command line tools for the small
Swift helper). Node.js is **not** needed.

```powershell
cd rust-native
cargo run --release
```

Installers use [cargo-packager](https://github.com/crabnebula-dev/cargo-packager):

```powershell
cargo install cargo-packager --locked
cargo packager --release          # Windows: dist\mission-control_1.5.0_x64-setup.exe
```

```bash
./scripts/package-macos.sh   # macOS: signed app inside dist/Mission Control Native_<version>_<arch>.dmg
```

The local packaging script uses only Cargo and macOS's bundled signing/disk-image tools. It stages the app outside synced folders, includes the Swift helper and icon, verifies signatures and architecture, and verifies the disk image. It does not need a GitHub Actions workflow or Node.js. `packager-macos.json` remains available for cargo-packager users.

### Test a Mac build

Mount the generated DMG, then run:

```bash
python3 scripts/test-macos.py "/Volumes/Mission Control Native/Mission Control Native.app" --report-dir /tmp/mission-control-native-test
python3 scripts/test-macos-pet.py "/Volumes/Mission Control Native/Mission Control Native.app" --report-dir /tmp/mission-control-pet-test
```

This verifies version 1.5.0, the bundle and seven read-only native helper queries (including power), captures all UI pages, checks a normal timed exit and verifies that power history survives a restart. It uses an isolated temporary settings directory and disables startup registration, system theming, AI requests and typing capture; media uses a paused fixture. It does not exercise destructive actions, send AI prompts, run a speed test or install the app. Apple Silicon was built and tested on macOS 27.0.1; older macOS releases and Intel hardware have not been run-tested.

The pet check renders nine fixture cases: rock/classical/paused music, shake, fullscreen squish, speed glow, comfy, a health warning and pet-only hover. It never captures typing or contacts a media player. Live Input Monitoring/Automation grants and AI responses require separate interactive testing.

## How it is built

- `../rust/src-tauri/src/*.rs` (stats, network and speed test, processes, cleaner, Claude Code and
  Codex bridges, system controls, Extreme mode, launch at startup) are **shared** with the Tauri
  edition and compiled unchanged. They only use three things from Tauri (emit an event, spawn a task,
  the `AppHandle` type); `host/` provides those under the name `tauri`, so a fix in one edition's
  backend is a fix in both.
- `src/notch.rs`, `pages.rs`, `controls.rs`, `chat.rs`, `credits.rs` draw the interface. `draw.rs`
  gives egui what the CSS used (gradients clipped to rounded shapes, glows, letter spacing, the inline
  SVG icons as vectors) and `anim.rs` gives it CSS transition semantics with the same cubic-bezier
  curves.
- The window is transparent and lets clicks through except over the widget itself. A pointer thread
  (`pointer.rs`) watches the cursor, like Electron's forwarded mouse moves, and wakes the interface
  only when something visible should change. While nothing moves, nothing is redrawn; small background
  animations (the bar meters) run at 30 fps, everything you interact with at 60 fps.
- Extreme mode's dock (`dock.rs`) is a layered window drawn on the CPU (tiny-skia) from its own
  thread, so it needs no second GPU context, and it only redraws while something moves.
- macOS uses the same Swift helper as the other editions for CoreAudio, CoreWLAN and Bluetooth
  (`build.rs` compiles it; the packager puts it in the app's Resources).

## Development switches

| Variable | Effect |
| --- | --- |
| `MC_SETTINGS_DIR=<folder>` | Use another settings folder (test runs never touch your real settings) |
| `MC_NO_LOGIN=1` | Don't touch the launch-at-startup entry |
| `MC_DIAG=1` | Never change Windows colours, the taskbar or startup (Extreme mode still shows the dock, without reserving space) |
| `MC_SHOTS=<folder>` | Save a PNG of the collapsed notch, hover, every tab and the chat, then stay open (`MC_SHOTS_ONLY=overview,chat` limits it) |
| `MC_DEV_OFFSET_X=<px>` | Shift the window sideways, to test next to an installed copy |
| `MC_NO_AI=1` | Preview the layout without Claude Code / Codex |
| `MC_DEV_QUIT_AFTER=<s>` | Quit normally after that many seconds (tests that Extreme mode restores everything) |
| `MC_PET_TEST=act:dizzy` (`angry`, `celebrate`, `squish`, `unsquish`, `look`, `stretch`, `hop`, `yawn`, `wave`), `glow0`..`glow3` | Loop one pet reaction or speed-glow level |
| `MC_MEDIA_TEST=rock` (`electronic`, `hip hop`, `chill`, `classical`, `sad`, `pop`, `paused`) | macOS: drive the pet with fixture metadata; never contact a player |
| `MC_KEYS_COUNT_INJECTED=1` | Count synthetic key presses too (automated typing tests) |
| `MC_DOCK_DEBUG=1` | Log the dock's apps and how their icons resolved |
| `MC_SHOTS_WAIT=<s>`, `MC_SHOTS_SCROLL=<px>` | With `MC_SHOTS`: wait before the first shot (default 6 s; ~100 fills the charts) / hold pages scrolled down |
| `MC_PET_TEST=comfy\|jolly0..3` | Hold the pet comfy, or repeating one jolly bit (0 hop, 1 dance, 2 tune, 3 wink) |
| `MC_HEALTH_DEMO=1` | Show a sample health finding (popup and Overview card) without running a check |
| `MC_DIAG_POWER=1` | Log every power reading: each part, its source, the totals and projections |
| `MC_POWER_ESTIMATE=1` | Ignore the CPU and NVIDIA sensors, to see what a PC without them gets |
| `MC_DIAG_FPS=1`, `MC_DIAG_ANIM=1` | Log every frame / every running animation (to find what keeps the widget repainting) |
