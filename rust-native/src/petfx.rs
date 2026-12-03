// The pet's reactions and little activities, layered on top of its moods (notch.rs):
// - music: headphones on and a dance that follows the beat, styled by genre (rave, headbang, nod with
//   shades, slow sway, conducting, a sad droop, happy bounce)
// - typing: looks down at a tiny keyboard and taps along, with a live words-per-minute pill; beating the
//   best speed earns a celebration
// - network speed: the eyes glow brighter at 10, 20 and 40 MB/s
// - shaking the pointer: dizzy (spiral eyes, orbiting stars), and cross if it keeps happening
// - fullscreen video: squished flat as the widget steps aside, then pops back and shakes it off
// - idle: looking around, stretching, hopping, waving, yawning; a boop on click sends hearts up
// Everything is a function of time with springy easing, so it stays smooth at any frame rate.
use crate::app::{App, Mode};
use crate::draw::*;
use crate::media::Genre;
use crate::theme::*;
use eframe::egui::{pos2, vec2, Align2, Color32, Painter, Pos2, Rect, Shape, Stroke, Vec2};
use std::f32::consts::{PI, TAU};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Act {
    None,
    Dizzy,
    Angry,
    Celebrate,
    Squish,
    Unsquish,
    LookAround,
    Stretch,
    Hop,
    Yawn,
    Wave,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Eyes {
    Auto,
    Happy,
    Dizzy,
    Angry,
    Closed,
    Squeeze,
    Star,
    Sleepy,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mouth {
    None,
    Smile(f32),
    O(f32),
    Wavy,
    Grr,
    Flat,
}

#[derive(Clone, Copy, Debug)]
pub struct Pose {
    /// a reaction or activity is driving the body (overrides the mood's idle bob)
    pub active: bool,
    pub off: Vec2,
    pub sx: f32,
    pub sy: f32,
    pub eyes: Eyes,
    pub mouth: Mouth,
    /// fin angles (left, right), radians
    pub fins: Option<(f32, f32)>,
    /// where the eyes look (overrides following the pointer)
    pub look: Option<Vec2>,
    pub tint: Option<Color32>,
    /// squash against the top edge (the pet hangs from the top of the screen) instead of its feet
    pub from_top: bool,
}

impl Default for Pose {
    fn default() -> Self {
        Self { active: false, off: Vec2::ZERO, sx: 1.0, sy: 1.0, eyes: Eyes::Auto, mouth: Mouth::None, fins: None, look: None, tint: None, from_top: false }
    }
}

pub struct Fx {
    pub act: Act,
    pub act_start: f64,
    act_len: f64,
    said_phew: bool,
    seen_shakes: u32,
    shake_times: Vec<f64>,
    /// 0..3: network at 10 / 20 / 40 MB/s or more
    pub net_level: u8,
    net_low_since: f64,
    pub next_bit: f64,
    // typing
    pub typing: bool,
    pub wpm: f32,
    pub best: f32,
    peak: f32,
    burst_secs: f64,
    last_key: f64,
    pub key_at: f64,
    best_loaded: bool,
    // boop
    pub hearts: Vec<f64>,
    // music
    pub media: crate::media::Shared,
    pub music: crate::media::Now,
    music_since: f64,
    next_note: f64,
    notes: Vec<(f64, f32)>,
    // smoothing of the pose (removes jumps between activities)
    sm_off: Vec2,
    sm_s: Vec2,
    last_t: f64,
    /// when the window should hide after the squish (fullscreen idle)
    pub hide_at: Option<f64>,
    top_anchor: bool,
}

impl Fx {
    pub fn new(media: crate::media::Shared) -> Self {
        Self {
            act: Act::None,
            act_start: 0.0,
            act_len: 0.0,
            said_phew: true,
            seen_shakes: 0,
            shake_times: vec![],
            net_level: 0,
            net_low_since: 0.0,
            next_bit: 25.0,
            typing: false,
            wpm: 0.0,
            best: 0.0,
            peak: 0.0,
            burst_secs: 0.0,
            last_key: -10.0,
            key_at: -10.0,
            best_loaded: false,
            hearts: vec![],
            media,
            music: Default::default(),
            music_since: 0.0,
            next_note: 0.0,
            notes: vec![],
            sm_off: Vec2::ZERO,
            sm_s: vec2(1.0, 1.0),
            last_t: 0.0,
            hide_at: None,
            top_anchor: false,
        }
    }

    pub fn start(&mut self, act: Act, now: f64, len: f64) {
        self.act = act;
        self.act_start = now;
        self.act_len = len;
        if act == Act::Unsquish {
            self.said_phew = false;
        }
    }

    fn t(&self, now: f64) -> f32 {
        (now - self.act_start) as f32
    }

    /// Anything moving right now (the UI keeps repainting while true)
    pub fn animating(&self, now: f64) -> bool {
        self.act != Act::None || self.typing || self.music.playing || self.net_level > 0 || self.hearts.iter().any(|h| now - h < 1.6) || now - self.key_at < 0.4
    }
}

fn pick<'a>(list: &[&'a str]) -> &'a str {
    list[(rand::random::<u32>() as usize) % list.len()]
}

/// Once a frame, before drawing: read the inputs and decide what the pet is doing.
pub fn update(app: &mut App) {
    let now = app.now;
    let collapsed = app.mode == Mode::Collapsed;
    app.fx.music = app.fx.media.lock().map(|m| m.clone()).unwrap_or_default();
    if app.fx.music.playing && app.fx.music_since == 0.0 {
        app.fx.music_since = now;
    } else if !app.fx.music.playing {
        app.fx.music_since = 0.0;
    }

    // ---- pointer shakes: dizzy, then cross when it keeps happening ----
    let shakes = app.ptr.lock().map(|p| p.shakes).unwrap_or(0);
    let squished = matches!(app.fx.act, Act::Squish | Act::Unsquish);
    if shakes > app.fx.seen_shakes {
        app.fx.seen_shakes = shakes;
        if !squished {
            app.fx.shake_times.retain(|t| now - t < 14.0);
            app.fx.shake_times.push(now);
            if app.fx.shake_times.len() >= 3 {
                app.fx.shake_times.clear();
                app.fx.start(Act::Angry, now, 3.4);
                let m = pick(&["Hey! Stop shaking me!", "Grr... I'm not a snow globe!", "That's it, I'm cross now.", "Do you mind?! I was comfy!"]);
                app.say(m, Some("shake-angry"), 3200.0, 4000.0);
            } else if app.fx.act != Act::Angry {
                app.fx.start(Act::Dizzy, now, 3.2);
                let m = pick(&["Whoa... the room is spinning", "Easy there, I'm getting dizzy!", "Wheee... no, wait, too fast!", "So... many... cursors..."]);
                app.say(m, Some("shake-dizzy"), 2800.0, 3500.0);
            }
        }
    }

    // ---- network speed -> eye glow level (fast up, down after 3 s) ----
    let s = &app.stats;
    let mb = s["net"]["down"].as_f64().unwrap_or(0.0).max(s["net"]["up"].as_f64().unwrap_or(0.0)) / (1024.0 * 1024.0);
    let target: u8 = if s.is_null() { 0 } else if mb >= 40.0 { 3 } else if mb >= 20.0 { 2 } else if mb >= 10.0 { 1 } else { 0 };
    let test = std::env::var("MC_PET_TEST").unwrap_or_default();
    let target = test.strip_prefix("glow").and_then(|d| d.parse::<u8>().ok()).unwrap_or(target).min(3);
    let fx = &mut app.fx;
    if target >= fx.net_level {
        fx.net_level = target;
        fx.net_low_since = 0.0;
    } else if fx.net_low_since == 0.0 {
        fx.net_low_since = now;
    } else if now - fx.net_low_since > 3.0 {
        fx.net_level = target;
        fx.net_low_since = 0.0;
    }

    // ---- typing ----
    if !fx.best_loaded {
        fx.best_loaded = true;
        fx.best = app.settings["typingBest"].as_f64().unwrap_or(0.0) as f32;
    }
    let keys_on = crate::keys::enabled();
    let mut celebrate: Option<f32> = None;
    if keys_on {
        let times = crate::keys::recent(15.0);
        let kn = crate::keys::now();
        if let Some(&last) = times.last() {
            if last > fx.last_key {
                fx.last_key = last;
                fx.key_at = now;
            }
            // the current burst: keys with no gap over 3 s
            let mut start = last;
            for w in times.windows(2).rev() {
                if w[1] - w[0] > 3.0 {
                    break;
                }
                start = w[0];
            }
            let active = kn - last < 1.8;
            let span = (kn.min(last + 0.4) - start).clamp(1.5, 10.0);
            let count = times.iter().filter(|t| **t >= kn.min(last + 0.4) - span).count();
            if active && count >= 6 {
                if !fx.typing {
                    fx.peak = 0.0;
                }
                fx.typing = true;
                fx.wpm = (count as f64 / 5.0 / (span / 60.0)) as f32;
                fx.burst_secs = last - start;
                // a record only counts after some steady typing, not a short burst
                if fx.burst_secs >= 6.0 {
                    fx.peak = fx.peak.max(fx.wpm);
                }
            } else if fx.typing && !active {
                fx.typing = false;
                if fx.peak >= 15.0 && fx.peak > fx.best + 0.5 {
                    celebrate = Some(fx.peak);
                }
            }
        }
    } else {
        fx.typing = false;
    }
    if let Some(w) = celebrate {
        let had = app.fx.best > 0.0;
        app.fx.best = w;
        app.set_setting("typingBest", serde_json::json!(w.round()));
        app.fx.start(Act::Celebrate, now, 2.8);
        let m = if had { format!("New typing record: {} WPM!", w.round()) } else { format!("First record set: {} WPM!", w.round()) };
        app.say(m, None, 4200.0, 0.0);
    }

    // ---- activity expiry and the "phew" after a squeeze ----
    let fx = &mut app.fx;
    if fx.act == Act::Unsquish && !fx.said_phew && now - fx.act_start > 1.0 {
        fx.said_phew = true;
        let m = pick(&["Phew! That was a tight squeeze.", "Ahh, room to breathe again!", "Squished... but still cute.", "Pop! I'm back."]);
        app.say(m, Some("phew"), 3000.0, 0.0);
    }
    let fx = &mut app.fx;
    if fx.act != Act::None && fx.act != Act::Squish && now > fx.act_start + fx.act_len {
        fx.act = Act::None;
    }

    // ---- idle antics now and then (only when nothing else is going on) ----
    let calm = matches!(app.pet.mood, crate::notch::Mood::Calm | crate::notch::Mood::Comfy);
    let idle_s = app.user_idle;
    let fx = &mut app.fx;
    if fx.act == Act::None && collapsed && calm && !fx.typing && !fx.music.playing && now >= fx.next_bit {
        let mut bits = vec![(Act::LookAround, 2.6), (Act::Stretch, 2.0), (Act::Hop, 1.2), (Act::Wave, 1.8)];
        if idle_s > 45.0 {
            bits.push((Act::Yawn, 2.8));
            bits.push((Act::Yawn, 2.8));
        }
        let (a, len) = bits[(rand::random::<u32>() as usize) % bits.len()];
        fx.start(a, now, len);
        fx.next_bit = now + 22.0 + rand::random::<f64>() * 20.0;
    }
    if let Some(k) = test.strip_prefix("act:") {
        // dev: MC_PET_TEST=act:dizzy|angry|celebrate|squish|unsquish|look|stretch|hop|yawn|wave repeats it
        let (a, len) = match k {
            "dizzy" => (Act::Dizzy, 3.2),
            "angry" => (Act::Angry, 3.4),
            "celebrate" => (Act::Celebrate, 2.8),
            "squish" => (Act::Squish, 2.5),
            "unsquish" => (Act::Unsquish, 1.9),
            "look" => (Act::LookAround, 2.6),
            "stretch" => (Act::Stretch, 2.0),
            "hop" => (Act::Hop, 1.2),
            "yawn" => (Act::Yawn, 2.8),
            _ => (Act::Wave, 1.8),
        };
        if fx.act == Act::None || now > fx.act_start + len + 0.6 {
            fx.start(a, now, len);
        }
    }
    fx.hearts.retain(|h| now - h < 1.6);
    // music notes drift up now and then
    if fx.music.playing && collapsed && now >= fx.next_note {
        let gap = match fx.music.genre {
            Genre::Chill | Genre::Classical | Genre::Sad => 1.6,
            _ => 0.9,
        };
        fx.notes.push((now, if rand::random::<bool>() { 1.0 } else { -1.0 }));
        fx.next_note = now + gap + rand::random::<f64>() * 0.6;
    }
    fx.notes.retain(|(t, _)| now - t < 2.2);
}

fn ease(t: f32) -> f32 {
    EASE_IN_OUT.at(t.clamp(0.0, 1.0))
}

/// The pose for this frame.
pub fn pose(app: &mut App, now: f64) -> Pose {
    let fx = &app.fx;
    let t = fx.t(now);
    let mut p = Pose::default();
    match fx.act {
        Act::Squish => {
            let k = ease(t / 0.35);
            let w = (t * 18.0).sin() * 0.04 * k;
            // pushed up from below and flattened against the top of the screen
            p = Pose { active: true, sx: 1.0 + 0.42 * k - w, sy: 1.0 - 0.55 * k + w, eyes: Eyes::Squeeze, mouth: Mouth::Wavy, fins: Some((0.5 * k, -0.5 * k)), from_top: true, ..p };
        }
        Act::Unsquish => {
            let k = SPRING.at((t / 0.55).min(1.0));
            let sx = 1.42 - 0.42 * k;
            let sy = 0.45 + 0.55 * k;
            let shake = if (0.55..1.35).contains(&t) { 3.0 * (t * 42.0).sin() * (1.0 - (t - 0.55) / 0.8) } else { 0.0 };
            let eyes = if t < 0.55 { Eyes::Squeeze } else if t < 1.35 { Eyes::Closed } else { Eyes::Happy };
            let mouth = if t < 0.55 { Mouth::O(0.8) } else if t < 1.35 { Mouth::Flat } else { Mouth::Smile(0.9) };
            let flap = if (0.55..1.35).contains(&t) { 0.6 * (t * 30.0).sin() } else { 0.3 };
            p = Pose { active: true, off: vec2(shake, 0.0), sx, sy, eyes, mouth, fins: Some((0.3 + flap, -0.3 - flap)), from_top: true, ..p };
        }
        Act::Dizzy => {
            p = Pose { active: true, off: vec2(2.2 * (t * 5.2).sin(), 1.2 * (t * 10.0 + 1.0).sin()), eyes: Eyes::Dizzy, mouth: Mouth::Wavy, fins: Some((-0.2 + 0.25 * (t * 6.0).sin(), 0.2 + 0.25 * (t * 6.0 + 1.5).sin())), ..p };
        }
        Act::Angry => {
            let puff = 1.0 + 0.04 * (t * 6.0).sin().abs();
            p = Pose { active: true, off: vec2(1.1 * (t * 58.0).sin(), -0.8), sx: puff, sy: puff, eyes: Eyes::Angry, mouth: Mouth::Grr, fins: Some((-0.45 + 0.2 * (t * 40.0).sin(), 0.45 - 0.2 * (t * 40.0).sin())), tint: Some(rgb(0xff, 0x55, 0x55)), ..p };
        }
        Act::Celebrate => {
            let ph = t / 0.65;
            let hop = if ph < 2.0 { (PI * ph.fract()).sin() * if ph < 1.0 { 10.0 } else { 7.0 } } else { 0.0 };
            // squash on each landing
            let land = if ph < 2.2 { (1.0 - ((ph.fract() - 0.0).min(1.0) * 6.0).min(1.0)).max(0.0) * 0.12 } else { 0.0 };
            let wave = 0.9 + 0.5 * (t * 22.0).sin();
            p = Pose { active: true, off: vec2(0.0, -hop), sx: 1.0 + land, sy: 1.0 - land + 0.05 * (hop / 10.0), eyes: Eyes::Star, mouth: Mouth::Smile(1.0), fins: Some((wave, -wave)), ..p };
        }
        Act::LookAround => {
            let look = if t < 0.7 { vec2(-3.6, 0.3) } else if t < 1.5 { vec2(3.6, 0.3) } else if t < 2.1 { vec2(0.0, -2.0) } else { Vec2::ZERO };
            p = Pose { active: false, look: Some(look), ..p };
        }
        Act::Stretch => {
            let k = (PI * (t / 2.0).clamp(0.0, 1.0)).sin();
            let k = ease(k);
            p = Pose { active: true, off: vec2(0.0, -1.5 * k), sx: 1.0 - 0.07 * k, sy: 1.0 + 0.13 * k, eyes: if k > 0.55 { Eyes::Closed } else { Eyes::Auto }, mouth: if k > 0.4 { Mouth::O(0.5 * k) } else { Mouth::None }, fins: Some((0.8 * k, -0.8 * k)), ..p };
        }
        Act::Hop => {
            let (off_y, sx, sy) = if t < 0.2 {
                let k = ease(t / 0.2);
                (0.0, 1.0 + 0.1 * k, 1.0 - 0.1 * k)
            } else if t < 0.75 {
                let k = (t - 0.2) / 0.55;
                (-10.0 * (PI * k).sin(), 0.95, 1.06)
            } else if t < 0.95 {
                let k = (t - 0.75) / 0.2;
                (0.0, 1.0 + 0.12 * (PI * k).sin(), 1.0 - 0.12 * (PI * k).sin())
            } else {
                (0.0, 1.0, 1.0)
            };
            p = Pose { active: true, off: vec2(0.0, off_y), sx, sy, eyes: if t > 0.2 && t < 0.8 { Eyes::Happy } else { Eyes::Auto }, fins: Some((0.5, -0.5)), ..p };
        }
        Act::Yawn => {
            let k = (PI * (t / 2.6).clamp(0.0, 1.0)).sin();
            p = Pose { active: true, sx: 1.0 - 0.03 * k, sy: 1.0 + 0.06 * k, eyes: if k > 0.25 { Eyes::Closed } else { Eyes::Sleepy }, mouth: Mouth::O(k), fins: Some((0.35 * k, -0.35 * k)), ..p };
        }
        Act::Wave => {
            let w = -0.6 + 0.45 * (t * 14.0).sin();
            p = Pose { active: true, off: vec2(0.0, -0.5), eyes: Eyes::Happy, mouth: Mouth::Smile(0.8), fins: Some((0.2, w)), ..p };
        }
        Act::None => {}
    }
    // typing (when nothing bigger is going on): eyes on the keys, fins tapping
    if fx.act == Act::None && fx.typing {
        let tap = now - fx.key_at < 0.25;
        let k = (now * 18.0) as f32;
        let (l, r) = if tap { (0.2 + 0.35 * k.sin().max(0.0), -0.2 - 0.35 * (-k.sin()).max(0.0)) } else { (0.2, -0.2) };
        p = Pose { active: true, off: vec2(0.0, 0.6), look: Some(vec2(0.0, 2.4)), fins: Some((l, r)), mouth: Mouth::Flat, ..p };
    }
    // music (when nothing bigger is going on)
    if matches!(fx.act, Act::None | Act::LookAround) && !fx.typing && fx.music.playing {
        let m = &fx.music;
        let beat = (-m.beat_age() * 7.0).exp();
        let lvl = m.level;
        let gap = m.beat_gap.clamp(0.25, 1.2);
        let tt = now as f32;
        p = match m.genre {
            Genre::Electronic => {
                let hue = (now * 70.0 % 360.0) as f32;
                Pose { active: true, off: vec2(0.0, -3.5 * beat), sx: 1.0 + 0.05 * beat, sy: 1.0 - 0.07 * beat, eyes: Eyes::Auto, mouth: Mouth::Smile(0.6), fins: Some((0.5 + 0.6 * beat, -0.5 - 0.6 * beat)), tint: Some(hsl(hue, 100.0, 64.0)), ..p }
            }
            Genre::Rock => Pose { active: true, off: vec2(0.0, 4.5 * beat - 1.0), sx: 1.0 + 0.04 * beat, sy: 1.0 - 0.06 * beat, eyes: if beat > 0.45 { Eyes::Squeeze } else { Eyes::Angry }, mouth: Mouth::O(0.3 + 0.5 * beat), fins: Some((0.9 * beat, -0.9 * beat)), tint: Some(rgb(0xff, 0x8a, 0x3d)), ..p },
            Genre::HipHop => Pose { active: true, off: vec2(1.8 * (tt * PI / gap).sin(), 2.6 * beat), eyes: Eyes::Auto, mouth: Mouth::Smile(0.5), fins: Some((0.25 + 0.3 * beat, -0.25 - 0.3 * beat)), ..p },
            Genre::Chill => Pose { active: true, off: vec2(2.0 * (tt * 1.6).sin(), 0.8 * (tt * 3.2).sin()), eyes: Eyes::Closed, mouth: Mouth::Smile(0.45), fins: Some((0.25 + 0.15 * (tt * 1.6).sin(), -0.25 + 0.15 * (tt * 1.6).sin())), ..p },
            Genre::Classical => Pose { active: true, off: vec2(1.6 * (tt * 1.4).sin(), 0.5 * (tt * 2.8).sin()), eyes: Eyes::Closed, mouth: Mouth::Smile(0.35), fins: Some((0.15, -0.3 - 0.45 * (tt * 2.4).sin())), ..p },
            Genre::Sad => Pose { active: true, off: vec2(1.2 * (tt * 1.1).sin(), 1.0), sx: 1.02, sy: 0.97, eyes: Eyes::Sleepy, mouth: Mouth::Flat, fins: Some((-0.35, 0.35)), tint: Some(rgb(0x7a, 0x9c, 0xff)), ..p },
            _ => Pose { active: true, off: vec2(0.8 * (tt * PI / gap).sin(), -3.0 * beat), sx: 1.0 + 0.04 * beat, sy: 1.0 - 0.05 * beat, eyes: Eyes::Happy, mouth: Mouth::Smile(0.7), fins: Some((0.4 + 0.4 * beat, -0.4 - 0.4 * beat)), ..p },
        };
        let _ = lvl;
    }
    // smooth the body so switching between activities never jumps
    let dt = ((now - app.fx.last_t) as f32).clamp(0.0, 0.1);
    app.fx.last_t = now;
    let k = 1.0 - (-dt * 22.0).exp();
    app.fx.sm_off += (p.off - app.fx.sm_off) * k;
    app.fx.sm_s += (vec2(p.sx, p.sy) - app.fx.sm_s) * k;
    if p.active || (app.fx.sm_s - vec2(1.0, 1.0)).length() > 0.002 || app.fx.sm_off.length() > 0.05 {
        p.active = true;
    }
    // the squeeze anchor stays at the top until the pet is back to its normal shape
    if matches!(app.fx.act, Act::Squish | Act::Unsquish) || (app.fx.sm_s - vec2(1.0, 1.0)).length() > 0.01 && app.fx.top_anchor {
        p.from_top = true;
    }
    app.fx.top_anchor = p.from_top;
    p.off = app.fx.sm_off;
    p.sx = app.fx.sm_s.x;
    p.sy = app.fx.sm_s.y;
    p
}

// ---------------- drawing ----------------

/// Eyes for the non-standard styles. Returns false for Auto (the regular eyes are drawn instead).
pub fn draw_eye(p: &Painter, style: Eyes, center: Pos2, w: f32, h: f32, left: bool, col: Color32, now: f64, glow_k: f32) -> bool {
    let blur = 3.0 + 3.0 * glow_k;
    match style {
        Eyes::Auto | Eyes::Happy | Eyes::Sleepy => false,
        Eyes::Dizzy => {
            // a little spiral
            let spin = (now * 7.0) as f32 * if left { 1.0 } else { -1.0 };
            let pts: Vec<Pos2> = (0..=26).map(|i| {
                let u = i as f32 / 26.0;
                let a = spin + u * TAU * 1.6;
                center + vec2(a.cos(), a.sin()) * (0.6 + u * w.max(h) * 0.55)
            }).collect();
            glow_line(p, &pts, 1.3, col, blur * 0.6);
            true
        }
        Eyes::Angry => {
            // slanted, a bit narrower: \ /
            let s = if left { 1.0 } else { -1.0 };
            let a = center + vec2(-w * 0.6, -h * 0.25 * s);
            let b = center + vec2(w * 0.6, h * 0.25 * s);
            glow_line(p, &[a, b], 2.4, col, blur * 0.6);
            let r = Rect::from_center_size(center + vec2(0.0, h * 0.2), vec2(w * 0.8, h * 0.35));
            fill(p, r, 1.5, col);
            true
        }
        Eyes::Closed => {
            // content arcs: ‿
            let pts = arc_pts(center + vec2(0.0, -1.0), w * 0.55, 0.15 * PI, 0.85 * PI);
            glow_line(p, &pts, 1.8, col, blur * 0.5);
            true
        }
        Eyes::Squeeze => {
            // > <
            let s = if left { 1.0 } else { -1.0 };
            let pts = vec![center + vec2(-w * 0.5 * s, -h * 0.4), center + vec2(w * 0.5 * s, 0.0), center + vec2(-w * 0.5 * s, h * 0.4)];
            glow_line(p, &pts, 1.8, col, blur * 0.5);
            true
        }
        Eyes::Star => {
            let r = w.max(h) * 0.62;
            let pts: Vec<Pos2> = (0..10).map(|i| {
                let a = -PI / 2.0 + i as f32 * TAU / 10.0 + (now * 3.0) as f32 * 0.4;
                let rr = if i % 2 == 0 { r } else { r * 0.45 };
                center + vec2(a.cos(), a.sin()) * rr
            }).collect();
            fill_star(p, &pts, rgb(0xff, 0xe0, 0x7a));
            true
        }
    }
}

/// The mouth, between the cheeks under the visor.
pub fn draw_mouth(p: &Painter, m: Mouth, c: Pos2, s: f32) {
    let col = rgba(26, 36, 58, 0.85);
    match m {
        Mouth::None => {}
        Mouth::Smile(k) => {
            let pts = arc_pts(c + vec2(0.0, -1.6 * s), 2.4 * s * (0.6 + 0.4 * k), 0.15 * PI, 0.85 * PI);
            line(p, pts, 1.1 * s, col);
        }
        Mouth::O(k) => {
            if k > 0.05 {
                p.add(egui::epaint::EllipseShape::filled(c + vec2(0.0, 0.3 * s), vec2(1.4 + 1.2 * k, 1.0 + 2.0 * k) * s, col));
            }
        }
        Mouth::Wavy => {
            let pts: Vec<Pos2> = (0..=12).map(|i| {
                let u = i as f32 / 12.0;
                c + vec2((u - 0.5) * 6.0, (u * TAU * 1.5).sin() * 0.9) * s
            }).collect();
            line(p, pts, 1.0 * s, col);
        }
        Mouth::Grr => {
            let pts: Vec<Pos2> = (0..=6).map(|i| c + vec2((i as f32 - 3.0) * 1.1, if i % 2 == 0 { -0.8 } else { 0.8 }) * s).collect();
            line(p, pts, 1.0 * s, col);
        }
        Mouth::Flat => {
            line(p, vec![c + vec2(-2.0, 0.0) * s, c + vec2(2.0, 0.0) * s], 1.1 * s, col);
        }
    }
}

/// Extras drawn over the pet: headphones, shades, stars, steam, confetti, hearts, notes, keyboard + WPM.
/// `o` maps pet coordinates (46x44 box) to the screen.
pub fn draw_front(app: &mut App, p: &Painter, o: &dyn Fn(f32, f32) -> Pos2, now: f64, collapsed: bool, pc: Color32) {
    let fx = &app.fx;
    let t = fx.t(now);
    // headphones while music plays
    let hk = app.a.v("phones", if fx.music.playing { 1.0 } else { 0.0 }, 0.5, SPRING);
    if hk > 0.01 {
        let beat = (-fx.music.beat_age() * 7.0).exp();
        let lift = (1.0 - hk) * -10.0;
        let band: Vec<Pos2> = (0..=24).map(|i| {
            let a = PI + i as f32 / 24.0 * PI;
            o(23.0 + a.cos() * 19.0, 21.0 + lift + a.sin() * 19.5)
        }).collect();
        let col = fade(rgb(0x2a, 0x36, 0x52), hk);
        p.add(Shape::line(band.clone(), Stroke::new(3.2, col)));
        p.add(Shape::line(band, Stroke::new(1.0, fade(lerp_c(CYAN, pc, 0.5), 0.55 * hk))));
        for (x, sgn) in [(3.0, -1.0f32), (43.0, 1.0)] {
            let cup = Rect::from_center_size(o(x, 21.5 + lift), vec2(6.5, 11.0));
            fill(p, cup, 3.0, fade(rgb(0x1c, 0x26, 0x3e), hk));
            let lite = Rect::from_center_size(o(x + sgn * 1.2, 21.5 + lift), vec2(2.0, 6.0 + 2.0 * beat));
            glow(p, lite, 1.0, 5.0, fade(pc, 0.5 * hk * (0.4 + 0.6 * beat)));
            fill(p, lite, 1.0, fade(pc, hk * (0.55 + 0.45 * beat)));
        }
    }
    // shades for hip hop
    let sk = app.a.v("shades", if fx.music.playing && fx.music.genre == Genre::HipHop && !fx.typing && fx.act == Act::None { 1.0 } else { 0.0 }, 0.45, SPRING);
    if sk > 0.01 {
        let dy = (1.0 - sk) * -8.0;
        for x in [16.5, 29.5] {
            let r = Rect::from_center_size(o(x, 20.0 + dy), vec2(10.5, 6.5));
            fill(p, r, 2.5, fade(rgb(0x05, 0x06, 0x0a), sk));
            let g = Rect::from_min_size(r.min + vec2(1.5, 1.2), vec2(3.0, 1.3));
            fill(p, g, 0.6, fade(Color32::WHITE, 0.55 * sk));
        }
        p.line_segment([o(21.7, 19.0 + dy), o(24.3, 19.0 + dy)], Stroke::new(1.4, fade(rgb(0x05, 0x06, 0x0a), sk)));
    }
    // music notes drifting up and out
    for (t0, side) in fx.notes.clone() {
        let ph = ((now - t0) / 2.2) as f32;
        let x = 23.0 + side * (22.0 + 10.0 * ph) + 2.5 * (ph * 8.0).sin();
        let y = 30.0 - 26.0 * ph;
        let col = [PINK, CYAN, VIOLET, rgb(0xff, 0xe0, 0x7a)][((t0 * 7.0) as usize) % 4];
        note(p, o(x, y), fade(col, (PI * ph).sin()));
    }
    // dizzy stars circling the head
    if fx.act == Act::Dizzy {
        for i in 0..3 {
            let a = (now * 4.0) as f32 + i as f32 * TAU / 3.0;
            let q = o(23.0 + a.cos() * 17.0, 4.0 + a.sin() * 3.5);
            let col = fade(rgb(0xff, 0xe0, 0x7a), (0.6 + 0.4 * a.sin()).clamp(0.2, 1.0));
            let pts: Vec<Pos2> = (0..10).map(|k| {
                let aa = -PI / 2.0 + k as f32 * TAU / 10.0 + a;
                let rr = if k % 2 == 0 { 3.2 } else { 1.4 };
                q + vec2(aa.cos(), aa.sin()) * rr
            }).collect();
            fill_star(p, &pts, col);
        }
    }
    // cross: steam puffs from both sides of the head
    if fx.act == Act::Angry {
        for i in 0..4 {
            let ph = ((t * 1.6 + i as f32 * 0.25) % 1.0).clamp(0.0, 1.0);
            let side = if i % 2 == 0 { -1.0 } else { 1.0 };
            let q = o(23.0 + side * (16.0 + 7.0 * ph), 8.0 - 8.0 * ph);
            p.circle_filled(q, 1.6 + 3.2 * ph, fade(rgba(235, 240, 255, 0.75), 1.0 - ph));
        }
        // the little anger mark
        let q = o(37.0, 5.0);
        for a in [0.25f32, 1.0, 1.75, 2.5] {
            let d = vec2((a * PI).cos(), (a * PI).sin());
            p.line_segment([q + d * 1.2, q + d * 3.4], Stroke::new(1.4, rgb(0xff, 0x4d, 0x6d)));
        }
    }
    // celebration confetti (falls under the notch when collapsed)
    if fx.act == Act::Celebrate {
        let cols = [CYAN, PINK, VIOLET, GREEN, AMBER, rgb(0xff, 0xe0, 0x7a)];
        for i in 0..22 {
            let fi = i as f32;
            let a = fi * 2.399;
            let ph = (t / 2.6).clamp(0.0, 1.0);
            let vx = a.cos() * (14.0 + (fi * 3.7) % 18.0);
            let vy = -22.0 - (fi * 5.3) % 14.0;
            let x = 23.0 + vx * ph * 2.2;
            let y = 20.0 + vy * ph * 1.6 + 120.0 * ph * ph;
            if !collapsed && y > 40.0 {
                continue;
            }
            let q = o(x, y);
            let rot = fi + t * 6.0;
            let d = vec2(rot.cos(), rot.sin()) * 2.0;
            p.line_segment([q - d, q + d], Stroke::new(1.6, fade(cols[i % cols.len()], 1.0 - ph * ph)));
        }
    }
    // boop: hearts floating up
    for h in fx.hearts.clone() {
        let ph = ((now - h) / 1.6) as f32;
        for (i, dx) in [(-1.0f32), 1.0].into_iter().enumerate() {
            let q = o(23.0 + dx * (10.0 + 10.0 * ph) + 2.0 * (ph * 9.0 + i as f32).sin(), 14.0 - 16.0 * ph);
            heart(p, q, 2.6 + 1.2 * ph, fade(rgb(0xff, 0x6b, 0x9d), 1.0 - ph));
        }
    }
    // sweat drops flying off while shaking off the squeeze
    if fx.act == Act::Unsquish && (0.55..1.5).contains(&t) {
        let ph = ((t - 0.55) / 0.95).clamp(0.0, 1.0);
        for (dx, dy) in [(-1.0f32, -0.6f32), (1.0, -0.8), (1.2, 0.2), (-1.2, 0.1)] {
            let q = o(23.0 + dx * (18.0 + 16.0 * ph), 14.0 + dy * 14.0 * ph + 10.0 * ph * ph);
            p.add(egui::epaint::EllipseShape::filled(q, vec2(1.6, 2.3), fade(rgb(0x7f, 0xd8, 0xff), 1.0 - ph)));
        }
    }
    // sad: a tear now and then
    if fx.music.playing && fx.music.genre == Genre::Sad && fx.act == Act::None {
        let ph = ((now / 3.0) % 1.0) as f32;
        if ph < 0.6 {
            let k = ph / 0.6;
            let q = o(31.0, 26.0 + 10.0 * EASE_IN.at(k));
            p.add(egui::epaint::EllipseShape::filled(q, vec2(1.3, 1.9), fade(rgb(0x9e, 0xd8, 0xff), (1.0 - k) * 0.9)));
        }
    }
    // typing: a tiny keyboard and the live words-per-minute pill (under the collapsed notch)
    let tk = app.a.v("typing_k", if app.fx.typing && collapsed { 1.0 } else { 0.0 }, 0.45, SPRING);
    if tk > 0.01 {
        let fx = &app.fx;
        let y0 = 45.0 + 6.0 * (1.0 - tk);
        let kb = Rect::from_min_max(o(7.0, y0), o(39.0, y0 + 8.0));
        let mut q = p.clone();
        q.set_opacity(tk.min(1.0) * p.opacity());
        boxed(&q, kb, 2.5, rgb(0x16, 0x20, 0x36), rgba(110, 200, 255, 0.35));
        let lit = ((fx.key_at * 13.0) as usize) % 18;
        let fresh = now - fx.key_at < 0.18;
        for i in 0..18 {
            let (row, col) = (i / 9, i % 9);
            let kr = Rect::from_min_size(kb.min + vec2(1.6 + col as f32 * 3.3, 1.5 + row as f32 * 3.0), vec2(2.6, 2.1));
            let on = fresh && i == lit;
            if on {
                glow(&q, kr, 0.5, 4.0, fade(CYAN, 0.8));
            }
            fill(&q, kr, 0.5, if on { CYAN } else { rgba(110, 200, 255, 0.28) });
        }
        // the WPM pill
        let wpm = app.a.v("wpm", fx.wpm, 0.4, SMOOTH);
        let record = fx.best > 0.0 && fx.peak > fx.best + 0.5;
        let label = format!("{} WPM", wpm.round());
        let sub = if record { "NEW BEST".to_string() } else if fx.best > 0.0 { format!("best {}", fx.best.round()) } else { "typing".to_string() };
        let g1 = galley(&q, &label, font6(11.0), TEXT, 0.0);
        let g2 = galley(&q, &sub, font(9.0), if record { rgb(0xff, 0xe0, 0x7a) } else { DIM }, 0.4);
        let w = g1.size().x + 8.0 + g2.size().x + 18.0;
        let c = o(23.0, y0 + 19.0);
        let pill = Rect::from_center_size(c, vec2(w, 18.0));
        if record {
            glow(&q, pill, 9.0, 10.0, rgba(255, 224, 122, 0.35));
        }
        boxed(&q, pill, 9.0, rgb(0x0a, 0x10, 0x1e), if record { rgba(255, 224, 122, 0.6) } else { LINE2 });
        let gw1 = g1.size().x;
        put(&q, pos2(pill.left() + 9.0, c.y), Align2::LEFT_CENTER, g1, TEXT);
        put(&q, pos2(pill.left() + 9.0 + gw1 + 8.0, c.y), Align2::LEFT_CENTER, g2, DIM);
    }
}

fn heart(p: &Painter, c: Pos2, r: f32, col: Color32) {
    p.circle_filled(c + vec2(-r * 0.5, -r * 0.2), r * 0.55, col);
    p.circle_filled(c + vec2(r * 0.5, -r * 0.2), r * 0.55, col);
    p.add(Shape::convex_polygon(vec![c + vec2(-r, -0.05 * r), c + vec2(r, -0.05 * r), c + vec2(0.0, r * 1.05)], col, Stroke::NONE));
}

/// A little music note (head, stem, flag).
pub fn note(p: &Painter, at: Pos2, c: Color32) {
    p.add(egui::epaint::EllipseShape::filled(at, vec2(3.2, 2.4), c));
    let top = at + vec2(2.8, -9.0);
    p.line_segment([at + vec2(2.8, -0.5), top], Stroke::new(1.2, c));
    p.add(Shape::line(vec![top, top + vec2(3.0, 2.0), top + vec2(4.0, 5.0)], Stroke::new(1.2, c)));
}

use eframe::egui;
