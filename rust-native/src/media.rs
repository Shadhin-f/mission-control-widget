// What's playing, for the pet: the system media session (title, artist, app, genre tags) and the live
// output level, with a simple beat detector so the pet can move in time with the music.
// Windows: system media controls + output peak meter. macOS: Music/Spotify metadata and a tempo pulse
// (track BPM when available, otherwise a genre estimate); no microphone or system-audio recording.
use std::sync::{Arc, Mutex};
use std::time::Instant;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Genre {
    #[default]
    None,
    Electronic,
    Rock,
    HipHop,
    Chill,
    Classical,
    Sad,
    Pop,
}

#[derive(Clone, Default)]
#[allow(dead_code)] // title/artist are kept for display and debugging
pub struct Now {
    pub playing: bool,
    pub title: String,
    pub artist: String,
    pub genre: Genre,
    /// Animation intensity 0..1: measured output on Windows, synthetic tempo pulse on macOS.
    pub level: f32,
    pub last_beat: Option<Instant>,
    /// seconds between recent beats (tempo estimate)
    pub beat_gap: f32,
}

impl Now {
    pub fn beat_age(&self) -> f32 {
        self.last_beat.map(|t| t.elapsed().as_secs_f32()).unwrap_or(99.0)
    }
}

pub type Shared = Arc<Mutex<Now>>;

/// Guesses a genre from the session's genre tags, the title, the artist and the app.
pub fn classify(tags: &[String], title: &str, artist: &str) -> Genre {
    let hay = format!("{} | {} | {}", tags.join(" "), title, artist).to_lowercase();
    let any = |words: &[&str]| words.iter().any(|w| hay.contains(w));
    if any(&["sad", "slowed", "heartbreak", "lonely", "broken heart", "tears", "miss you", "crying"]) {
        return Genre::Sad;
    }
    if any(&["lofi", "lo-fi", "lo fi", "chill", "ambient", "jazz", "acoustic", "study music", "sleep music", "relax", "bossa", "chillhop", "coffee shop", "rain sounds", "meditation"]) {
        return Genre::Chill;
    }
    if any(&["classical", "orchestra", "symphony", "sonata", "concerto", "mozart", "beethoven", "bach", "chopin", "vivaldi", "debussy", "tchaikovsky", "hans zimmer", "einaudi", "soundtrack", " ost", "piano"]) {
        return Genre::Classical;
    }
    if any(&["metal", "rock", "punk", "grunge", "linkin park", "metallica", "nirvana", "ac/dc", "acdc", "queen", "foo fighters", "slipknot", "green day", "imagine dragons", "guns n", "iron maiden", "arctic monkeys", "system of a down", "bring me the horizon", "white stripes", "evanescence", "my chemical romance"]) {
        return Genre::Rock;
    }
    if any(&["hip hop", "hip-hop", "hiphop", "rap", "trap", "drill", "drake", "eminem", "kendrick", "travis scott", "50 cent", "snoop", "tupac", "2pac", "kanye", "j. cole", "post malone", "juice wrld", "xxxtentacion", "migos", "cardi b", "nicki minaj", "lil "]) {
        return Genre::HipHop;
    }
    if any(&["edm", "house", "techno", "trance", "dubstep", "drum and bass", "dnb", "phonk", "electro", "rave", "bass boosted", "hardstyle", "synthwave", "remix", "club mix", "skrillex", "avicii", "marshmello", "alan walker", "martin garrix", "deadmau5", "daft punk", "calvin harris", "tiesto", "tiësto", "zedd", "porter robinson", "david guetta"]) {
        return Genre::Electronic;
    }
    Genre::Pop
}

#[cfg(windows)]
pub fn spawn() -> Shared {
    let shared: Shared = Arc::new(Mutex::new(Now::default()));
    let out = shared.clone();
    std::thread::Builder::new().name("mc-media".into()).spawn(move || win::run(out)).ok();
    shared
}

#[cfg(not(any(windows, target_os = "macos")))]
pub fn spawn() -> Shared {
    Arc::new(Mutex::new(Now::default()))
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::time::Duration;
    use windows::Media::Control::{GlobalSystemMediaTransportControlsSessionManager as Manager, GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status};
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};

    struct Session {
        playing: bool,
        title: String,
        artist: String,
        tags: Vec<String>,
    }

    fn session() -> Option<Session> {
        let mgr = Manager::RequestAsync().ok()?.get().ok()?;
        let s = mgr.GetCurrentSession().ok()?;
        let playing = s.GetPlaybackInfo().ok()?.PlaybackStatus().ok()? == Status::Playing;
        let props = s.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
        let title = props.Title().map(|t| t.to_string()).unwrap_or_default();
        let artist = props.Artist().map(|t| t.to_string()).unwrap_or_default();
        let tags = props.Genres().ok().map(|g| g.into_iter().map(|h| h.to_string()).collect()).unwrap_or_default();
        Some(Session { playing, title, artist, tags })
    }

    fn meter() -> Option<IAudioMeterInformation> {
        unsafe {
            let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let dev = en.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
            dev.Activate::<IAudioMeterInformation>(CLSCTX_ALL, None).ok()
        }
    }

    pub fn run(out: Shared) {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
        let mut last_session = Instant::now() - Duration::from_secs(10);
        let mut m: Option<IAudioMeterInformation> = None;
        let (mut level, mut avg) = (0.0f32, 0.0f32);
        let mut last_beat: Option<Instant> = None;
        let mut gaps: Vec<f32> = Vec::new();
        let mut playing = false;
        loop {
            if last_session.elapsed() > Duration::from_millis(2000) {
                last_session = Instant::now();
                let s = session();
                playing = s.as_ref().is_some_and(|s| s.playing);
                let mut o = out.lock().unwrap();
                match s {
                    Some(s) => {
                        o.genre = if s.playing { classify(&s.tags, &s.title, &s.artist) } else { Genre::None };
                        o.title = s.title;
                        o.artist = s.artist;
                    }
                    None => o.genre = Genre::None,
                }
                o.playing = playing;
                drop(o);
                // pick up a changed default output device
                m = if playing { meter() } else { None };
            }
            if !playing {
                std::thread::sleep(Duration::from_millis(500));
                continue;
            }
            // ~30 samples a second while music plays
            let peak = m.as_ref().and_then(|m| unsafe { m.GetPeakValue().ok() }).unwrap_or(0.0);
            level = if peak > level { peak } else { level * 0.86 + peak * 0.14 };
            avg = avg * 0.95 + peak * 0.05;
            let now = Instant::now();
            let since = last_beat.map(|t| now.duration_since(t).as_secs_f32()).unwrap_or(9.0);
            if peak > 0.06 && peak > avg * 1.3 && since > 0.24 {
                if since < 2.0 {
                    gaps.push(since);
                    if gaps.len() > 8 {
                        gaps.remove(0);
                    }
                }
                last_beat = Some(now);
            }
            {
                let mut o = out.lock().unwrap();
                o.level = level.min(1.0);
                o.last_beat = last_beat;
                o.beat_gap = if gaps.is_empty() { 0.5 } else { gaps.iter().sum::<f32>() / gaps.len() as f32 };
            }
            std::thread::sleep(Duration::from_millis(33));
        }
    }
}

#[cfg(target_os = "macos")]
pub fn spawn() -> Shared {
    let shared = Arc::new(Mutex::new(Now::default()));
    let out = shared.clone();
    std::thread::Builder::new().name("mc-media".into()).spawn(move || mac::run(out)).ok();
    shared
}

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use serde_json::{json, Value};
    use std::time::Duration;

    fn session(v: &Value) -> Now {
        if v["status"] != "Playing" { return Now::default(); }
        let title = v["title"].as_str().unwrap_or("").to_owned();
        let artist = v["artist"].as_str().unwrap_or("").to_owned();
        let tags = vec![v["genre"].as_str().unwrap_or("").to_owned()];
        let genre = classify(&tags, &title, &artist);
        let estimated_bpm = match genre {
            Genre::Electronic => 128.0, Genre::Rock => 120.0, Genre::HipHop => 90.0,
            Genre::Chill | Genre::Sad => 75.0, Genre::Classical => 80.0, _ => 110.0,
        };
        let bpm = v["bpm"].as_f64().filter(|b| b.is_finite() && (30.0..=300.0).contains(b)).unwrap_or(estimated_bpm);
        Now { playing: true, title, artist, genre, beat_gap: (60.0 / bpm) as f32, ..Now::default() }
    }

    fn pulse(now: &mut Now, at: Instant) {
        if !now.playing { now.level = 0.0; now.last_beat = None; return; }
        let gap = Duration::from_secs_f32(now.beat_gap);
        let elapsed = now.last_beat.map(|t| at.saturating_duration_since(t)).unwrap_or(gap);
        if elapsed >= gap {
            // Keep phase stable even when querying metadata takes longer than a beat.
            now.last_beat = Some(at - Duration::from_nanos((elapsed.as_nanos() % gap.as_nanos()) as u64));
        }
        let age = now.last_beat.map(|t| at.saturating_duration_since(t).as_secs_f32()).unwrap_or(0.0);
        now.level = 0.15 + 0.65 * (-age * 10.0).exp();
    }

    pub fn run(out: Shared) {
        let demo = std::env::var("MC_MEDIA_TEST").ok();
        let mut polled = Instant::now() - Duration::from_secs(10);
        let mut now = Now::default();
        loop {
            if polled.elapsed() >= Duration::from_secs(2) {
                let value = if let Some(genre) = &demo {
                    json!({"status":if genre == "paused" {"Paused"} else {"Playing"}, "title":"Demo track", "artist":"Test fixture", "genre":genre, "bpm":120})
                } else { tauri::async_runtime::block_on(crate::sys_mac::media_state()) };
                let mut next = session(&value);
                if next.playing && next.title == now.title && next.artist == now.artist { next.last_beat = now.last_beat; }
                now = next;
                polled = Instant::now();
            }
            pulse(&mut now, Instant::now());
            *out.lock().unwrap() = now.clone();
            std::thread::sleep(Duration::from_millis(if now.playing { 33 } else { 500 }));
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn metadata_drives_genre_and_validated_tempo() {
            let mut n = session(&json!({"status":"Playing", "title":"Song", "artist":"Artist", "genre":"rock", "bpm":120}));
            assert!(n.playing);
            assert_eq!(n.genre, Genre::Rock);
            assert_eq!(n.beat_gap, 0.5);
            let t = Instant::now();
            pulse(&mut n, t);
            assert!((n.level - 0.8).abs() < 0.001);
            pulse(&mut n, t + Duration::from_millis(250));
            assert!(n.level < 0.25);
            pulse(&mut n, t + Duration::from_millis(1050));
            assert_eq!(n.last_beat, Some(t + Duration::from_millis(1000)));
            for bpm in [0, -1, 999] {
                let n = session(&json!({"status":"Playing", "genre":"chill", "bpm":bpm}));
                assert!((n.beat_gap - 0.8).abs() < 0.001);
            }
        }
        #[test]
        fn pause_or_unavailable_metadata_stops_dancing() {
            for v in [Value::Null, json!({"status":"Paused", "genre":"rock"})] {
                let mut n = session(&v);
                pulse(&mut n, Instant::now());
                assert!(!n.playing);
                assert_eq!(n.genre, Genre::None);
                assert_eq!(n.level, 0.0);
                assert!(n.last_beat.is_none());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn genre_priorities_and_fallback() {
        for (tag, expected) in [("metal", Genre::Rock), ("lofi", Genre::Chill), ("sad remix", Genre::Sad), ("drum and bass", Genre::Electronic), ("orchestra", Genre::Classical), ("rap", Genre::HipHop), ("", Genre::Pop)] {
            assert_eq!(classify(&[tag.into()], "", ""), expected);
        }
    }
}
