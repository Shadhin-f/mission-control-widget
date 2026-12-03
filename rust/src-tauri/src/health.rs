// AI health checks (ported from the pure Rust edition's health.rs, which draws its own interface; this
// is the same logic behind the web interface). At startup, under sustained strain (CPU pinned, RAM full,
// hot GPU, disk almost full, heavy load) and after long fullscreen sessions, a small model (Haiku, or
// Codex's smallest at low effort; no tools) reads a snapshot of the stats and busiest processes and returns
// a verdict, suggestion and fix. Checks and hourly stats go to health-log.json, the same file and format
// the pure Rust edition writes. Without Claude Code or Codex the widget still warns locally.
use crate::App;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::Emitter;

const SYSTEM: &str = "You are the health checker inside a PC monitoring widget. You get a JSON snapshot of the computer's live stats and the reason the check ran. Decide whether anything needs the user's attention: overheating, memory pressure, a runaway or stuck process, a nearly full disk, sustained full load that isn't from something the user is obviously running, or anything else abnormal. Be factual: use only the numbers given and never invent readings. Heavy load from a game, render, compile or download the user is running is normal unless temperatures or memory are at risk. Reply with only one JSON object and nothing else: {\"status\":\"ok|warn|critical\",\"title\":\"at most 60 characters\",\"summary\":\"at most 160 characters, plain words, cite the key numbers\",\"action\":\"one thing the user could do, at most 100 characters, or empty\",\"fix\":\"if an AI agent with this computer's native shell (zsh on macOS, PowerShell on Windows) could safely fix or relieve it, a precise instruction for that agent; otherwise empty\"}";

#[derive(Clone, Debug)]
struct Event {
    id: u64,
    at: f64,
    kind: String,
    /// checking | ok | warn | critical
    status: String,
    title: String,
    summary: String,
    action: String,
    fix: String,
    /// who judged it: "Haiku", "Codex", or "Mission Control" (no AI)
    by: String,
    snap: Value,
}

impl Event {
    fn to_json(&self) -> Value {
        json!({ "id": self.id, "at": self.at, "kind": self.kind, "status": self.status, "title": self.title, "summary": self.summary, "action": self.action, "fix": self.fix, "by": self.by, "snap": self.snap })
    }
    fn from_json(v: &Value) -> Option<Self> {
        let s = |k: &str| v[k].as_str().unwrap_or("").to_string();
        Some(Self { id: v["id"].as_u64()?, at: v["at"].as_f64()?, kind: s("kind"), status: s("status"), title: s("title"), summary: s("summary"), action: s("action"), fix: s("fix"), by: s("by"), snap: v["snap"].clone() })
    }
    fn bad(&self) -> bool {
        self.status == "warn" || self.status == "critical"
    }
    /// What the interface needs (the snapshot stays in the log)
    fn public(&self) -> Value {
        json!({ "id": self.id, "at": self.at, "kind": self.kind, "status": self.status, "title": self.title, "summary": self.summary, "action": self.action, "fix": !self.fix.is_empty(), "by": self.by })
    }
}

/// One hour of stats, added up as samples arrive.
#[derive(Default, Clone)]
struct Hour {
    key: String,
    n: f64,
    cpu: (f64, f64),
    ram: (f64, f64),
    gpu: (f64, f64),
    gpu_t: f64,
    net: f64,
}

impl Hour {
    fn to_json(&self) -> Value {
        let n = self.n.max(1.0);
        let r = |v: f64| (v * 10.0).round() / 10.0;
        json!({ "n": self.n, "cpuAvg": r(self.cpu.0 / n), "cpuMax": r(self.cpu.1), "ramAvg": r(self.ram.0 / n), "ramMax": r(self.ram.1), "gpuAvg": r(self.gpu.0 / n), "gpuMax": r(self.gpu.1), "gpuTempMax": r(self.gpu_t), "netMax": self.net.round() })
    }
}

#[derive(Default)]
struct St {
    events: Vec<Event>,
    since: HashMap<&'static str, f64>,
    cooldown: HashMap<String, f64>,
    first_stats: f64,
    startup_done: bool,
    pending: Option<(f64, String, String)>,
    checking: bool,
    next_id: u64,
    hour: Hour,
    hours: BTreeMap<String, Value>,
    loaded: bool,
    /// the latest stats sample, for "Check now" and the snapshot
    stats: Value,
}

pub struct Health {
    st: Mutex<St>,
    t0: Instant,
}

fn log_file() -> PathBuf {
    let dir = std::env::var("MC_SETTINGS_DIR").map(PathBuf::from).unwrap_or_else(|_| dirs::config_dir().unwrap_or_else(crate::util::home).join("Mission Control"));
    dir.join("health-log.json")
}

fn fmt_bytes(b: f64, d: usize) -> String {
    let u = ["B", "KB", "MB", "GB", "TB"];
    let (mut v, mut i) = (b, 0);
    while v >= 1024.0 && i < u.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 { format!("{v:.0} {}", u[i]) } else { format!("{v:.d$} {}", u[i]) }
}

fn ram_pct(s: &Value) -> f64 {
    s["mem"]["used"].as_f64().unwrap_or(0.0) / s["mem"]["total"].as_f64().unwrap_or(1.0).max(1.0) * 100.0
}

impl St {
    fn ensure_loaded(&mut self) {
        if self.loaded {
            return;
        }
        self.loaded = true;
        if let Ok(t) = std::fs::read_to_string(log_file()) {
            if let Ok(v) = serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')) {
                self.events = v["events"].as_array().into_iter().flatten().filter_map(Event::from_json).collect();
                // a check that was still running when the app closed never finished
                for e in self.events.iter_mut().filter(|e| e.status == "checking") {
                    e.status = "ok".into();
                    e.by = "Mission Control".into();
                }
                if let Some(h) = v["hours"].as_object() {
                    self.hours = h.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                }
            }
        }
        self.next_id = self.events.iter().map(|e| e.id).max().unwrap_or(0) + 1;
    }

    fn save(&mut self) {
        while self.events.len() > 200 {
            self.events.remove(0);
        }
        while self.hours.len() > 24 * 30 {
            let k = self.hours.keys().next().cloned().unwrap();
            self.hours.remove(&k);
        }
        let mut hours: Map<String, Value> = self.hours.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        if self.hour.n > 0.0 {
            hours.insert(self.hour.key.clone(), self.hour.to_json());
        }
        let v = json!({ "v": 1, "events": self.events.iter().map(Event::to_json).collect::<Vec<_>>(), "hours": hours });
        let f = log_file();
        if let Some(d) = f.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let tmp = f.with_extension("json.tmp");
        if std::fs::write(&tmp, v.to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, &f);
        }
    }

    /// Highest CPU, RAM and GPU temperature over the last 24 hours of the log.
    fn peaks_24h(&self) -> (f64, f64, f64) {
        let from = (chrono::Local::now() - chrono::Duration::hours(24)).format("%Y-%m-%d %H").to_string();
        let mut p = (self.hour.cpu.1, self.hour.ram.1, self.hour.gpu_t);
        for (_, h) in self.hours.range(from..) {
            p.0 = p.0.max(h["cpuMax"].as_f64().unwrap_or(0.0));
            p.1 = p.1.max(h["ramMax"].as_f64().unwrap_or(0.0));
            p.2 = p.2.max(h["gpuTempMax"].as_f64().unwrap_or(0.0));
        }
        p
    }
}

fn local_status(kind: &str) -> &'static str {
    match kind {
        "cpu" | "ram" | "gpu_temp" | "disk" => "warn",
        _ => "ok",
    }
}

fn local_action(kind: &str) -> &'static str {
    match kind {
        "cpu" => "Open the Apps tab to see what is using it",
        "ram" => "Close apps you are not using",
        "gpu_temp" => "Check airflow and the GPU fan",
        "disk" => "Run the Cleaner",
        _ => "",
    }
}

/// The chat provider the interface uses: the preferred one if installed, else Claude, else Codex.
pub fn provider(app: &App) -> Option<&'static str> {
    let (c, x) = (app.claude.found(), app.codex.found());
    match app.get("chatProvider").as_str() {
        Some("codex") if x => Some("codex"),
        Some("claude") if c => Some("claude"),
        _ if c => Some("claude"),
        _ if x => Some("codex"),
        _ => None,
    }
}

impl Health {
    pub fn new() -> Self {
        Self { st: Mutex::new(St::default()), t0: Instant::now() }
    }

    fn now(&self) -> f64 {
        self.t0.elapsed().as_secs_f64()
    }

    /// Everything the interface shows: the latest checks (newest first), whether one is running, 24 h peaks.
    pub fn state(&self, app: &App) -> Value {
        let mut st = self.st.lock().unwrap();
        st.ensure_loaded();
        let (c, m, g) = st.peaks_24h();
        let who = match provider(app) {
            Some("codex") => "Codex's small model",
            Some(_) => "Haiku",
            None => "",
        };
        json!({
            "enabled": app.on("healthChecks"),
            "checking": st.checking,
            "events": st.events.iter().rev().take(5).map(Event::public).collect::<Vec<_>>(),
            "peaks": { "cpu": c, "ram": m, "gpuTemp": g },
            "checkedBy": who,
            "fixLabel": if provider(app) == Some("codex") { "Fix with Codex" } else { "Fix with Opus" },
        })
    }

    /// Sends the state to the interface; `alert` puts that check in the popup under the notch for
    /// `secs` seconds (0 = until dismissed).
    fn send(&self, app: &App, alert: Option<(u64, f64)>) {
        let mut v = self.state(app);
        if let Some((id, secs)) = alert {
            let ev = self.st.lock().unwrap().events.iter().find(|e| e.id == id).map(Event::public);
            v["alert"] = json!({ "event": ev, "secs": secs });
        }
        let _ = app.handle.emit("health", v);
    }

    /// The popup timing the pure Rust edition uses: problems (and checks still running) stay until
    /// dismissed, anything else for 9 s.
    fn show(&self, app: &App, id: u64) {
        let bad = self.st.lock().unwrap().events.iter().find(|e| e.id == id).is_some_and(|e| e.bad() || e.status == "checking");
        self.send(app, Some((id, if bad { 0.0 } else { 9.0 })));
    }

    /// Called for every stats sample (once a second).
    pub fn on_stats(&self, app: &Arc<App>, s: Value) {
        let now = self.now();
        let cpu = s["cpu"].as_f64().unwrap_or(0.0);
        let ram = ram_pct(&s);
        let gpu = s["gpu"]["util"].as_f64().unwrap_or(0.0);
        let gpu_t = s["gpu"]["temp"].as_f64().unwrap_or(0.0);
        let net = s["net"]["down"].as_f64().unwrap_or(0.0).max(s["net"]["up"].as_f64().unwrap_or(0.0));
        let enabled = app.on("healthChecks");
        let trigger = {
            let mut st = self.st.lock().unwrap();
            st.ensure_loaded();
            st.stats = s.clone();
            // hourly stats log
            let key = chrono::Local::now().format("%Y-%m-%d %H").to_string();
            if st.hour.key != key {
                let had = st.hour.n > 0.0;
                if had {
                    let (k, done) = (st.hour.key.clone(), st.hour.to_json());
                    st.hours.insert(k, done);
                }
                st.hour = Hour { key, ..Default::default() };
                if had {
                    st.save();
                }
            }
            let hr = &mut st.hour;
            hr.n += 1.0;
            hr.cpu = (hr.cpu.0 + cpu, hr.cpu.1.max(cpu));
            hr.ram = (hr.ram.0 + ram, hr.ram.1.max(ram));
            hr.gpu = (hr.gpu.0 + gpu, hr.gpu.1.max(gpu));
            hr.gpu_t = hr.gpu_t.max(gpu_t);
            hr.net = hr.net.max(net);
            if !enabled {
                return;
            }
            if st.first_stats == 0.0 {
                st.first_stats = now;
                // dev: MC_HEALTH_DEMO=1 shows a sample finding, to see the popup and the card
                if std::env::var_os("MC_HEALTH_DEMO").is_some() {
                    let id = st.next_id;
                    st.next_id += 1;
                    st.events.push(Event {
                        id,
                        at: crate::util::now_ms(),
                        kind: "ram".into(),
                        status: "warn".into(),
                        title: "Chrome is holding 9.2 GB of RAM".into(),
                        summary: "RAM has been 93% full for 2 min; 41 Chrome processes use 9.2 GB of 15.8 GB.".into(),
                        action: "Close tabs you don't need, or restart Chrome".into(),
                        fix: "Find the Chrome tabs using the most memory and suggest which to close.".into(),
                        by: "Haiku".into(),
                        snap: Value::Null,
                    });
                    drop(st);
                    self.show(app, id);
                    return;
                }
            }
            // sustained conditions: (key, holds now, seconds it must hold)
            let disk_low = s["disks"].as_array().into_iter().flatten().find(|d| d["free"].as_f64().unwrap_or(1.0) / d["total"].as_f64().unwrap_or(1.0).max(1.0) < 0.06).cloned();
            let conds: [(&'static str, bool, f64); 5] = [
                ("cpu", cpu >= 92.0, 90.0),
                ("ram", ram >= 92.0, 30.0),
                ("gpu_temp", gpu_t >= 84.0, 30.0),
                ("disk", disk_low.is_some(), 0.0),
                ("heavy", cpu >= 85.0 || gpu >= 90.0 || ram >= 88.0, 60.0),
            ];
            let mut fire: Option<(&'static str, f64)> = None;
            for (k, on, need) in conds {
                if !on {
                    st.since.remove(k);
                    continue;
                }
                let t0 = *st.since.entry(k).or_insert(now);
                if now - t0 >= need && fire.is_none() {
                    fire = Some((k, now - t0));
                }
            }
            let total = s["mem"]["total"].as_f64().unwrap_or(0.0);
            if let Some((k, held)) = fire {
                let cool = if k == "disk" { 6.0 * 3600.0 } else { 20.0 * 60.0 };
                if st.cooldown.get(k).is_some_and(|t| now - t < cool) {
                    None
                } else {
                    let mins = (held / 60.0).max(1.0).round();
                    let (title, summary) = match k {
                        "cpu" => (format!("CPU pinned at {cpu:.0}%"), format!("The processor has been above 92% for about {mins:.0} min.")),
                        "ram" => (format!("RAM {ram:.0}% full"), format!("{} of {} in use for over 30 s; apps may slow down or crash.", fmt_bytes(s["mem"]["used"].as_f64().unwrap_or(0.0), 1), fmt_bytes(total, 1))),
                        "gpu_temp" => (format!("GPU at {gpu_t:.0}°C"), format!("{} has been at or above 84°C for over 30 s.", s["gpu"]["name"].as_str().unwrap_or("The GPU"))),
                        "disk" => {
                            let d = disk_low.clone().unwrap_or(Value::Null);
                            (format!("{} almost full", d["drive"].as_str().unwrap_or("A drive")), format!("Only {} left of {}.", fmt_bytes(d["free"].as_f64().unwrap_or(0.0), 1), fmt_bytes(d["total"].as_f64().unwrap_or(0.0), 0)))
                        }
                        _ => ("Heavy load".to_string(), format!("CPU {cpu:.0}%, GPU {gpu:.0}%, RAM {ram:.0}% for over a minute.")),
                    };
                    // one strain episode gives one check: the specific finding also counts for "heavy"
                    st.cooldown.insert(k.to_string(), now);
                    st.cooldown.insert("heavy".into(), now);
                    Some((k.to_string(), title, summary))
                }
            } else if !st.startup_done && now - st.first_stats > 25.0 {
                st.startup_done = true;
                Some(("startup".into(), "Startup check".into(), format!("CPU {cpu:.0}%, RAM {ram:.0}%, GPU {gpu:.0}%{}.", if gpu_t > 0.0 { format!(" at {gpu_t:.0}°C") } else { String::new() })))
            } else if st.pending.as_ref().is_some_and(|p| now >= p.0) {
                st.pending.take().map(|(_, title, summary)| ("after_game".into(), title, summary))
            } else {
                None
            }
        };
        if let Some((kind, title, summary)) = trigger {
            self.start(app, &kind, title, summary);
        }
    }

    /// A long fullscreen session (usually a game) just ended: check once the stats are flowing again.
    pub fn after_fullscreen(&self, app: &App, secs: f64) {
        if secs < 300.0 || !app.on("healthChecks") {
            return;
        }
        let at = self.now() + 20.0;
        self.st.lock().unwrap().pending = Some((at, "After your fullscreen session".into(), format!("A fullscreen app ran for {:.0} min; checking that everything settled.", secs / 60.0)));
    }

    /// Run a check now (the Check now button).
    pub fn check_now(&self, app: &Arc<App>) {
        let s = {
            let mut st = self.st.lock().unwrap();
            st.ensure_loaded();
            st.stats.clone()
        };
        let summary = format!("CPU {:.0}%, RAM {:.0}%, GPU {:.0}%.", s["cpu"].as_f64().unwrap_or(0.0), ram_pct(&s), s["gpu"]["util"].as_f64().unwrap_or(0.0));
        self.start(app, "manual", "Health check".into(), summary);
    }

    fn start(&self, app: &Arc<App>, kind: &str, title: String, summary: String) {
        let snap = snapshot(app, &self.st.lock().unwrap().stats, kind, &summary);
        let (id, ai, bad) = {
            let mut st = self.st.lock().unwrap();
            let id = st.next_id;
            st.next_id += 1;
            let ai = provider(app).filter(|_| !st.checking);
            let by = match ai {
                Some("codex") => "Codex",
                Some(_) => "Haiku",
                None => "Mission Control",
            };
            let ev = Event {
                id,
                at: crate::util::now_ms(),
                kind: kind.into(),
                status: if ai.is_some() { "checking".into() } else { local_status(kind).into() },
                title,
                summary,
                action: local_action(kind).into(),
                fix: String::new(),
                by: by.into(),
                snap: snap.clone(),
            };
            let bad = ev.bad() || (ai.is_some() && local_status(kind) == "warn");
            st.events.push(ev);
            if ai.is_some() {
                st.checking = true;
            }
            st.save();
            (id, ai, bad)
        };
        // a real problem shows at once (the AI's verdict replaces the text when it arrives); routine checks
        // only pop up with their result
        if bad || (ai.is_none() && kind == "manual") {
            self.show(app, id);
        } else {
            self.send(app, None);
        }
        let Some(prov) = ai else { return };
        let me = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut snap = snap;
            let procs = tokio::task::spawn_blocking(top_processes).await.unwrap_or_default();
            snap["topCpu"] = procs.0;
            snap["topMemory"] = procs.1;
            let prompt = format!("Operating system: {}. Use commands appropriate to this OS.\nSnapshot:\n{}", std::env::consts::OS, serde_json::to_string_pretty(&snap).unwrap_or_default());
            let reply = if prov == "codex" { me.codex.quick(&format!("{SYSTEM}\n\n{prompt}"), 90).await } else { me.claude.quick(SYSTEM, &prompt, 60).await };
            me.health.on_result(&me, id, reply, snap);
        });
    }

    /// The AI's verdict arrived.
    fn on_result(&self, app: &App, id: u64, reply: Option<String>, snap: Value) {
        let parsed = reply.as_deref().and_then(|r| {
            let (a, b) = (r.find('{')?, r.rfind('}')?);
            serde_json::from_str::<Value>(&r[a..=b]).ok()
        });
        let (bad, routine) = {
            let mut st = self.st.lock().unwrap();
            st.checking = false;
            let Some(e) = st.events.iter_mut().find(|e| e.id == id) else { return };
            e.snap = snap;
            match parsed {
                Some(p) => {
                    let s = p["status"].as_str().unwrap_or("ok");
                    e.status = if matches!(s, "ok" | "warn" | "critical") { s.into() } else { "ok".into() };
                    let cut = |s: &str, n: usize| s.chars().take(n).collect::<String>();
                    if let Some(t) = p["title"].as_str().filter(|t| !t.trim().is_empty()) {
                        e.title = cut(t.trim(), 70);
                    }
                    if let Some(t) = p["summary"].as_str().filter(|t| !t.trim().is_empty()) {
                        e.summary = cut(t.trim(), 200);
                    }
                    e.action = cut(p["action"].as_str().unwrap_or("").trim(), 120);
                    e.fix = cut(p["fix"].as_str().unwrap_or("").trim(), 600);
                }
                None => {
                    // no usable answer: keep Mission Control's own reading
                    e.status = local_status(&e.kind).into();
                    e.by = "Mission Control".into();
                    if e.summary.len() < 150 {
                        e.summary.push_str(" (AI check unavailable.)");
                    }
                }
            }
            let r = (e.bad(), matches!(e.kind.as_str(), "startup" | "manual" | "after_game"));
            st.save();
            r
        };
        if bad || routine {
            self.show(app, id);
        } else {
            // it turned out fine: a popup still showing the check lets go after a moment
            self.send(app, Some((id, 6.0)));
        }
    }

    /// "Fix it": sets the top model (Opus / Codex at high effort) for a fresh chat and returns the prompt
    /// the interface sends, in the user's permission mode. Call after the chat was reset.
    pub fn fix_prompt(&self, app: &App, id: u64) -> Result<Value, String> {
        let e = self.st.lock().unwrap().events.iter().find(|e| e.id == id).cloned().ok_or("That check is no longer in the log")?;
        let prov = provider(app).ok_or("Connect Claude Code or Codex to fix issues")?;
        let snap = serde_json::to_string(&e.snap).unwrap_or_default();
        let prompt = format!(
            "Mission Control's health check found a problem on this PC and I pressed \"Fix it\".\n\nFinding: {}. {}\nSuggested: {}\nTask: {}\n\nSnapshot when it was found: {}\nOperating system: {}. Use commands appropriate to this OS.\n\nCheck the current state first (it may have changed), then fix or relieve the problem. Keep it safe: say exactly what you will do and ask me before closing apps that may have unsaved work, deleting anything, or changing system settings. Finish with one line on what changed.",
            e.title,
            e.summary,
            if e.action.is_empty() { "-" } else { &e.action },
            if e.fix.is_empty() { "Find the cause and resolve it." } else { &e.fix },
            snap,
            std::env::consts::OS
        );
        if prov == "codex" {
            *app.codex.model_override.lock().unwrap() = Some((None, "high".into()));
        } else {
            *app.claude.model_override.lock().unwrap() = Some(("opus".into(), "high".into()));
        }
        Ok(json!({ "provider": prov, "prompt": prompt }))
    }
}

fn snapshot(app: &App, s: &Value, kind: &str, note: &str) -> Value {
    let gb = |b: f64| (b / 1073741824.0 * 10.0).round() / 10.0;
    let st = app.stats.static_info.lock().unwrap().clone();
    let disks: Vec<Value> = s["disks"].as_array().into_iter().flatten().map(|d| json!({ "drive": d["drive"], "freeGB": gb(d["free"].as_f64().unwrap_or(0.0)), "totalGB": gb(d["total"].as_f64().unwrap_or(0.0)) })).collect();
    let (wall, cpu_w, on_battery) = match app.power.get() {
        Some(p) => {
            let pw = p.snap.lock().unwrap();
            (pw.wall_w.round(), pw.parts.iter().find(|p| p.kind == "cpu").map(|p| (p.watts * 10.0).round() / 10.0), pw.on_battery)
        }
        None => (0.0, None, false),
    };
    json!({
        "reason": kind,
        "note": note,
        "localTime": chrono::Local::now().format("%a %H:%M").to_string(),
        "cpuModel": st["cpuModel"],
        "cpuPercent": (s["cpu"].as_f64().unwrap_or(0.0) * 10.0).round() / 10.0,
        "cpuCores": st["cores"],
        "ram": { "usedGB": gb(s["mem"]["used"].as_f64().unwrap_or(0.0)), "totalGB": gb(s["mem"]["total"].as_f64().unwrap_or(0.0)), "percent": ram_pct(s).round() },
        "gpu": s["gpu"],
        "disks": disks,
        "network": { "downBytesPerSec": s["net"]["down"], "upBytesPerSec": s["net"]["up"] },
        "uptimeHours": (s["uptime"].as_f64().unwrap_or(0.0) / 360.0).round() / 10.0,
        "power": { "wallWatts": wall, "cpuPackageWatts": cpu_w, "onBattery": on_battery },
        "os": st["os"],
    })
}

/// The busiest processes by CPU (percent of the whole CPU) and by memory, grouped by name.
fn top_processes() -> (Value, Value) {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let kind = ProcessRefreshKind::nothing().with_cpu().with_memory();
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    std::thread::sleep(std::time::Duration::from_millis(1000));
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1) as f64;
    let mut by: HashMap<String, (f64, f64, u32)> = HashMap::new();
    for p in sys.processes().values() {
        let n = p.name().to_string_lossy().to_string();
        if n.is_empty() || n.eq_ignore_ascii_case("System Idle Process") || n.eq_ignore_ascii_case("Idle") {
            continue;
        }
        let e = by.entry(n).or_default();
        e.0 += p.cpu_usage() as f64 / cores;
        e.1 += p.memory() as f64;
        e.2 += 1;
    }
    let mut v: Vec<(String, (f64, f64, u32))> = by.into_iter().collect();
    v.sort_by(|a, b| b.1 .0.total_cmp(&a.1 .0));
    let cpu: Vec<Value> = v.iter().take(6).filter(|x| x.1 .0 >= 0.5).map(|(n, (c, _, k))| json!({ "name": n, "cpuPercent": (c * 10.0).round() / 10.0, "processes": k })).collect();
    v.sort_by(|a, b| b.1 .1.total_cmp(&a.1 .1));
    let mem: Vec<Value> = v.iter().take(6).map(|(n, (_, m, k))| json!({ "name": n, "memoryGB": (m / 1073741824.0 * 100.0).round() / 100.0, "processes": k })).collect();
    (Value::Array(cpu), Value::Array(mem))
}
