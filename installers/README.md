# Installers (Rust edition)

Ready-to-install builds of the [Rust edition](../rust/README.md). You don't need Rust, Node.js or any
developer tools to use them.

| File | For | Size |
| --- | --- | --- |
| `Mission Control_1.5.0_x64-setup.exe` | Windows 10 / 11, 64-bit: the Tauri Rust edition 1.5.0, with the livelier pet, AI health checks, the Power and Credits tabs and the Extreme mode dock | 2.1 MB |
| `Mission Control_1.5.0_aarch64.dmg` | macOS 12+ on Apple Silicon (M1 and later): the Tauri Rust edition 1.5.0 | 2.9 MB |
| `Mission Control Native_1.5.0_aarch64.dmg` | macOS 12+ on Apple Silicon: the **pure Rust edition**, built and smoke-tested locally on an Apple M4 Mac | 3.8 MB |
| `Mission Control Native_1.5.0_x64-setup.exe` | Windows 10 / 11, 64-bit: the [pure Rust edition](../rust-native/README.md) (no web view) | 4.1 MB |

There is no Intel Mac build yet. On an Intel Mac, build from source (see the main README).

## Windows

1. Download `Mission Control_1.5.0_x64-setup.exe` and run it. It installs for your user account
   only, so no admin rights are needed. Over an earlier version it updates in place, keeping your
   settings.
2. Windows SmartScreen may say it "protected your PC", because the installer isn't code-signed.
   Click **More info**, then **Run anyway**.
3. Start Mission Control from the installer's last page or from the Start menu. The widget appears
   at the top of your screen.

The widget needs Microsoft's **WebView2** runtime. Windows 11 always has it; if a Windows 10 PC
doesn't, the installer downloads it during setup.

## macOS (Apple Silicon)

1. Download `Mission Control_1.5.0_aarch64.dmg`, open it and drag **Mission Control** into
   **Applications** (replacing an older copy if you have one).
2. The app isn't notarized by Apple. The first time, Control-click it in Applications and choose
   **Open**, or open it and then click **Open Anyway** in
   **System Settings → Privacy & Security**.
3. Allow the permissions you want to use when macOS asks. The table in the main README's
   [macOS quick start](../README.md#macos-quick-start) explains each one.

### Pure Rust edition (Apple Silicon)

For the native egui app with no webview, download **`Mission Control Native_1.5.0_aarch64.dmg`** instead. Open the image and drag **Mission Control Native** to Applications. Its bundle identifier is `com.missioncontrol.widget.native`; it is distinct from the Tauri app above. The local build is ad-hoc signed, not notarized.

Version **1.5.0** brings the latest Windows pet behavior to Mac: music styles, opt-in typing speed, pointer-shake reactions, network glow, fullscreen squish, idle gestures, comfy moods and health checks. Network glow replaces the older rocket ride, matching Windows 1.5. Music uses Music/Spotify metadata and track BPM or an estimated tempo, without recording audio. Typing requires Input Monitoring and starts off; only timestamps are retained. Health and fix prompts identify macOS. Read-only installer volumes no longer trigger disk-pressure warnings, and pet-only hover has room for readable stats without an AI CLI.

This installer was compiled from `rust-native` and tested on an Apple M4 running macOS 27.0.1. **16 regression tests passed**, as did the shared Tauri backend compilation. Checks covered bundle/helper signatures, seven read-only native queries, all eleven UI screens, power history across restart and nine pet/health/hover fixture cases. Test settings were isolated; startup, AI requests and keyboard capture were disabled. Music's AppleScript compiled successfully. The Power tab retains battery/adapter telemetry, cost projections, history and calibration, with estimates labelled.

Live Input Monitoring capture, Music/Spotify Automation grants, AI responses, destructive controls, Windows execution, Intel hardware and older macOS releases were not run-tested. The installer is ad-hoc signed and not notarized. Reproduce the build and checks with the [native edition instructions](../rust-native/README.md#build-from-source).

The Tauri macOS installer above was produced by CI (the `Rust edition` workflow on GitHub's macOS runner) and has not been hand-tested on a Mac. The Tauri Windows installer was built and tested on Windows 11.

## Checksums (SHA-256)

```
13b50f443a1e99a08b5ce2f45e73be712b259b886a8d8374701dc59e7d707988  Mission Control Native_1.5.0_aarch64.dmg
4988926f79ed15abf2210d5442b5ddcacf0535025e101c3b79c039a5047aff1f  Mission Control_1.5.0_x64-setup.exe
5acdc6a7a7a9daab2a707c7d4ac5cd28c1210ee178139793f274c24e9daec987  Mission Control Native_1.5.0_x64-setup.exe
142627c51a4089194e964b1e64fd72d229017d1080384020b7e603b6cbf3a6eb  Mission Control_1.5.0_aarch64.dmg
```

To check a download on Windows, run `Get-FileHash <file>` in PowerShell. On a Mac, run
`shasum -a 256 <file>`.
