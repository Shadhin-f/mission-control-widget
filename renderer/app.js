/* Mission Control renderer */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
/* global mc */ // exposed by preload.js

// ---------------- formatting ----------------
const GB = 1024 ** 3;
function fmtBytes(b, d = 1) {
  if (b == null) return '--';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i === 0 ? 0 : b >= 100 ? 0 : d)} ${u[i]}`;
}
const fmtRate = (b) => (b == null ? '--' : `${fmtBytes(b, b >= 1024 ** 2 ? 1 : 0)}/s`);
const fmtMbps = (m) => (m == null ? '--' : m >= 100 ? m.toFixed(0) : m.toFixed(1));
function fmtUptime(s) {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h ${m}m` : `${h}h ${m}m`;
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hueOf = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };

// ---------------- state ----------------
const state = {
  mode: 'collapsed', tab: 'overview', pinned: false, hover: false,
  stats: null, latency: null, settings: {}, static: {},
  hist: { cpu: [], ram: [], gpu: [], down: [], up: [] }, lastPush: performance.now(),
  latHist: [], userIdle: 0, claudeBusy: false, speedRunning: false,
};
const HIST = 90;

// ---------------- number tweening ----------------
function tweenNum(el, to, fmt = (v) => Math.round(v)) {
  if (!el) return;
  const from = el._v ?? to;
  el._v = to;
  if (Math.abs(from - to) < 0.05 || document.hidden) { el.textContent = fmt(to); return; }
  const t0 = performance.now(), dur = 650;
  cancelAnimationFrame(el._raf);
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}

// ---------------- click-through: only the widget itself catches the mouse ----------------
let interactive = false;
function setInteractive(v) { if (v !== interactive) { interactive = v; mc.setInteractive(v); } }
document.addEventListener('mousemove', (e) => {
  const hit = !!(e.target && e.target.closest && e.target.closest('.hit'));
  setInteractive(hit || $('#cl-confirm').classList.contains('show'));
  const overNotch = hit && state.mode === 'collapsed';
  if (overNotch !== state.hover) setHover(overNotch);
});
document.addEventListener('mouseleave', () => { setInteractive(false); setHover(false); });

let hoverTimer;
function setHover(v) {
  state.hover = v;
  clearTimeout(hoverTimer);
  if (v) hoverTimer = setTimeout(() => { if (state.hover && state.mode === 'collapsed') { $('#shell').classList.add('hover'); hideBubble(); } pet.refresh(); }, 140);
  else hoverTimer = setTimeout(() => { $('#shell').classList.remove('hover'); pet.refresh(); }, 260);
}

// ---------------- modes ----------------
// The window is small while collapsed (cheap to composite) and grows before expanding.
let shrinkTimer;
async function setMode(m) {
  if (m === 'chat' && !state.provider) m = 'panel'; // no Claude Code or Codex installed
  if (m === state.mode) return;
  state.mode = m;
  clearTimeout(shrinkTimer);
  if (m === 'collapsed') shrinkTimer = setTimeout(() => { if (state.mode === 'collapsed') mc.setSize('small'); }, 750);
  else { await mc.setSize('full'); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }
  if (state.mode !== m) return;
  const shell = $('#shell');
  shell.classList.remove('mode-panel', 'mode-chat', 'hover');
  if (m !== 'collapsed') shell.classList.add(`mode-${m}`);
  if (m === 'panel') fitPanel(); else shell.style.height = '';
  if (m !== 'collapsed') { mc.focus(); hideBubble(); }
  if (m === 'chat') setTimeout(() => $('#chat-in').focus(), 350);
  if (m === 'panel') { onTab(state.tab); requestAnimationFrame(moveInk); }
  if (m !== 'panel') { stopAppsPolling(); controls.stop(); power.stop(); }
  pet.refresh();
  health.renderPopup();
  loop.kick();
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-open]');
  if (b) setMode(b.dataset.open);
});
$('#pet').addEventListener('click', () => fx.boop());
$('#pet').addEventListener('click', () => setMode(state.mode === 'collapsed' ? 'panel' : 'collapsed'));
$('#pet').addEventListener('contextmenu', (e) => { e.preventDefault(); setMode(state.mode === 'chat' ? 'collapsed' : 'chat'); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if ($('#cl-confirm').classList.contains('show')) closeConfirm();
    else if (controls.drawer) controls.closeDrawer();
    else setMode('collapsed');
  }
});
mc.onBlur(() => { if (state.settings.collapseOnBlur && !state.pinned && !$('#cl-confirm').classList.contains('show')) setMode('collapsed'); });
mc.onOpen((m) => setMode(m));
$('#btn-pin').addEventListener('click', () => { state.pinned = !state.pinned; $('#btn-pin').classList.toggle('on', state.pinned); toast(state.pinned ? 'Pinned open' : 'Unpinned'); });

// The panel's height follows the active tab's content (no empty space), animated by the shell's spring transition
const BAR_H = 46, TABS_H = 40, MAX_PANEL_H = 668;
function fitPanel() {
  if (state.mode !== 'panel') return;
  const page = $(`.page[data-page="${state.tab}"]`);
  if (!page) return;
  // A tab taller than the panel's maximum scrolls inside it instead of being cut off
  const room = MAX_PANEL_H - BAR_H - TABS_H;
  page.style.maxHeight = `${room}px`;
  page.style.overflowY = page.scrollHeight > room + 1 ? 'auto' : '';
  $('#shell').style.height = `${Math.min(MAX_PANEL_H, BAR_H + TABS_H + Math.ceil(Math.min(page.scrollHeight, room)))}px`;
}
let fitQueued = false;
const pageObserver = new ResizeObserver(() => {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => { fitQueued = false; fitPanel(); });
});
$$('.page').forEach((p) => pageObserver.observe(p));

// ---------------- tabs ----------------
function moveInk() {
  const t = $(`.tab[data-tab="${state.tab}"]`), ink = $('.tab-ink');
  if (!t) return;
  ink.style.width = `${t.offsetWidth - 20}px`;
  ink.style.transform = `translateX(${t.offsetLeft + 10}px)`;
}
const TAB_ORDER = ['overview', 'controls', 'network', 'power', 'apps', 'cleaner', 'settings', 'credits'];
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  const prev = state.tab;
  state.tab = t.dataset.tab;
  $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
  const dir = TAB_ORDER.indexOf(state.tab) > TAB_ORDER.indexOf(prev);
  $$('.page').forEach((p) => {
    const on = p.dataset.page === state.tab;
    p.classList.toggle('left', !on && (p.dataset.page === prev ? dir : !dir));
    p.classList.toggle('active', on);
  });
  moveInk();
  fitPanel();
  onTab(state.tab);
}));
function onTab(tab) {
  if (tab === 'apps') startAppsPolling(); else stopAppsPolling();
  if (tab === 'controls') controls.start(); else controls.stop();
  if (tab === 'cleaner' && !cleanerState.scanned && !cleanerState.busy) scanCache();
  if (tab === 'power') power.start(); else power.stop();
  if (tab === 'credits') credits.load(false);
  loop.kick();
}

// ---------------- the pet's activities (ported from the pure Rust edition's petfx.rs) ----------------
// Layered on top of the moods: music (headphones and a beat-synced dance by genre), typing (a tiny keyboard
// and a live words-per-minute pill, with a celebration for a new best), network speed (eyes glow brighter at
// 10 / 20 / 40 MB/s), pointer shakes (dizzy, then cross), the fullscreen squeeze, idle antics and hearts on
// a boop. Everything is a function of time with smoothing, and it only animates while something happens.
const TAU = Math.PI * 2;
const clamp01 = (t) => Math.max(0, Math.min(1, t));
const easeIO = (t) => { t = clamp01(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const easeBack = (t) => { t = clamp01(t); const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const pickOne = (list) => list[Math.floor(Math.random() * list.length)];
const fxNow = () => performance.now() / 1000;
const fx = {
  el: $('#pet'), float: $('#pet .pet-float'), finL: $('#pet .fin.l'), finR: $('#pet .fin.r'),
  outer: $('#pet .pet-fx'), face: $('#pet .pet-face'),
  act: 'none', start: 0, len: 0, saidPhew: true, shakeTimes: [], netLevel: 0, netLowSince: 0, nextBit: fxNow() + 25,
  typing: false, wpm: 0, best: 0, peak: 0, lastKey: -10, keyAt: -10, keyTimes: [], bestLoaded: false,
  hearts: [], music: { playing: false }, musicAt: 0, nextNote: 0, notes: [],
  sm: { ox: 0, oy: 0, sx: 1, sy: 1 }, lastT: 0, topAnchor: false, raf: 0, tinted: false,
  k: { phones: 0, shades: 0, typing: 0, wpm: 0 },
  on() { return !!mc.onMusic; },
  startAct(act, len) { this.act = act; this.start = fxNow(); this.len = len; if (act === 'unsquish') this.saidPhew = false; this.kick(); },
  kick() { if (!this.raf) this.raf = requestAnimationFrame(() => this.frame()); },
  beat() { return Math.exp(-((this.music.beatAge || 99) + (fxNow() - this.musicAt)) * 7); },
  animating(now) {
    const sm = this.sm;
    return this.act !== 'none' || this.typing || this.music.playing || this.hearts.length > 0 || this.notes.length > 0 || now - this.keyAt < 0.4
      || this.k.phones > 0.01 || this.k.shades > 0.01 || this.k.typing > 0.01
      || Math.abs(sm.sx - 1) > 0.002 || Math.abs(sm.sy - 1) > 0.002 || Math.hypot(sm.ox, sm.oy) > 0.05;
  },
  frame() {
    this.raf = 0;
    if (document.hidden) return;
    const now = fxNow();
    this.update(now);
    const p = this.pose(now);
    this.apply(p);
    this.draw(now, p);
    if (this.animating(now)) this.kick(); else this.rest();
  },
  // nothing going on: hand the pet back to its CSS moods
  rest() {
    this.el.classList.remove('fx-on', 'fx-eyes-hide', 'fx-happy', 'fx-sleepy');
    this.float.style.transform = ''; this.float.style.transformOrigin = '';
    this.finL.style.transform = ''; this.finR.style.transform = '';
    if (this.tinted) { this.tinted = false; this.el.style.removeProperty('--pc'); pet.hueStep = null; pet.refresh(); }
    pet.lookOverride = null;
    for (const c of [this.outer, this.face]) c.getContext('2d').clearRect(0, 0, c.width, c.height);
  },
  // ---- inputs ----
  onShake() {
    const now = fxNow();
    if (this.act === 'squish' || this.act === 'unsquish') return;
    this.shakeTimes = this.shakeTimes.filter((t) => now - t < 14);
    this.shakeTimes.push(now);
    if (this.shakeTimes.length >= 3) {
      this.shakeTimes = [];
      this.startAct('angry', 3.4);
      say(pickOne(['Hey! Stop shaking me!', "Grr... I'm not a snow globe!", "That's it, I'm cross now.", 'Do you mind?! I was comfy!']), 'shake-angry', 3200, 4000);
    } else if (this.act !== 'angry') {
      this.startAct('dizzy', 3.2);
      say(pickOne(['Whoa... the room is spinning', "Easy there, I'm getting dizzy!", 'Wheee... no, wait, too fast!', 'So... many... cursors...']), 'shake-dizzy', 2800, 3500);
    }
  },
  onMusic(m) { const was = this.music.playing; this.music = m || { playing: false }; this.musicAt = fxNow(); if (this.music.playing || was) this.kick(); },
  onTyping(d) {
    const now = fxNow();
    this.keyTimes = (d.ages || []).map((a) => now - a).sort((a, b) => a - b);
    this.kick();
  },
  onStats(s) {
    // network speed -> eye glow level (fast up, down after 3 s)
    const mb = Math.max(s.net.down, s.net.up) / (1024 * 1024);
    const test = window.__petTest || '';
    let target = mb >= 40 ? 3 : mb >= 20 ? 2 : mb >= 10 ? 1 : 0;
    if (test.startsWith('glow')) target = Math.min(3, Number(test.slice(4)) || 0);
    const now = fxNow();
    if (target >= this.netLevel) { this.netLevel = target; this.netLowSince = 0; }
    else if (!this.netLowSince) this.netLowSince = now;
    else if (now - this.netLowSince > 3) { this.netLevel = target; this.netLowSince = 0; }
    for (let i = 1; i <= 3; i++) this.el.classList.toggle(`glow-${i}`, this.netLevel === i);
  },
  boop() { if (this.on()) { this.hearts.push(fxNow()); this.kick(); } },
  // idle antics now and then, only when nothing else is going on (checked once a second)
  antics() {
    const now = fxNow(), test = window.__petTest || '';
    if (test.startsWith('act:')) {
      const lens = { dizzy: 3.2, angry: 3.4, celebrate: 2.8, squish: 2.5, unsquish: 1.9, look: 2.6, stretch: 2.0, hop: 1.2, yawn: 2.8, wave: 1.8 };
      const k = test.slice(4), name = k === 'look' ? 'lookaround' : k;
      if (this.act === 'none' || now > this.start + (lens[k] || 1.8) + 0.6) this.startAct(name, lens[k] || 1.8);
      return;
    }
    if (this.act !== 'none' || state.mode !== 'collapsed' || !['calm', 'comfy'].includes(pet.mood) || this.typing || this.music.playing || now < this.nextBit) return;
    const bits = [['lookaround', 2.6], ['stretch', 2.0], ['hop', 1.2], ['wave', 1.8]];
    if (state.userIdle > 45) bits.push(['yawn', 2.8], ['yawn', 2.8]);
    const [a, len] = pickOne(bits);
    this.startAct(a, len);
    this.nextBit = now + 22 + Math.random() * 20;
  },
  // ---- once a frame: decide what the pet is doing ----
  update(now) {
    // typing
    if (!this.bestLoaded && state.settings && 'typingMeter' in state.settings) { this.bestLoaded = true; this.best = Number(state.settings.typingBest) || 0; }
    const keysOn = state.settings.typingMeter !== false && state.settings.platform === 'win32' && !!mc.onTyping;
    let celebrate = null;
    if (keysOn) {
      const times = this.keyTimes.filter((t) => now - t <= 15);
      if (times.length) {
        const last = times[times.length - 1];
        if (last > this.lastKey + 0.03) { this.lastKey = last; this.keyAt = now; }
        let start = last;
        for (let i = times.length - 1; i > 0; i--) { if (times[i] - times[i - 1] > 3) break; start = times[i - 1]; }
        const active = now - last < 1.8, end = Math.min(now, last + 0.4);
        const span = Math.max(1.5, Math.min(10, end - start));
        const count = times.filter((t) => t >= end - span).length;
        if (active && count >= 6) {
          if (!this.typing) this.peak = 0;
          this.typing = true;
          this.wpm = count / 5 / (span / 60);
          // a record only counts after some steady typing, not a short burst
          if (last - start >= 6) this.peak = Math.max(this.peak, this.wpm);
        } else if (this.typing && !active) {
          this.typing = false;
          if (this.peak >= 15 && this.peak > this.best + 0.5) celebrate = this.peak;
        }
      } else if (this.typing) this.typing = false;
    } else this.typing = false;
    if (celebrate != null) {
      const had = this.best > 0;
      this.best = celebrate;
      mc.setSetting('typingBest', Math.round(celebrate)).then(applySettings).catch(() => {});
      this.startAct('celebrate', 2.8);
      say(had ? `New typing record: ${Math.round(celebrate)} WPM!` : `First record set: ${Math.round(celebrate)} WPM!`, null, 4200, 0);
    }
    // the "phew" after a squeeze, and activities ending
    if (this.act === 'unsquish' && !this.saidPhew && now - this.start > 1) {
      this.saidPhew = true;
      say(pickOne(['Phew! That was a tight squeeze.', 'Ahh, room to breathe again!', 'Squished... but still cute.', "Pop! I'm back."]), 'phew', 3000, 0);
    }
    if (this.act !== 'none' && this.act !== 'squish' && now > this.start + this.len) this.act = 'none';
    this.hearts = this.hearts.filter((h) => now - h < 1.6);
    // music notes drift up now and then
    if (this.music.playing && state.mode === 'collapsed' && now >= this.nextNote) {
      const slow = ['chill', 'classical', 'sad'].includes(this.music.genre);
      this.notes.push([now, Math.random() < 0.5 ? 1 : -1]);
      this.nextNote = now + (slow ? 1.6 : 0.9) + Math.random() * 0.6;
    }
    this.notes = this.notes.filter(([t]) => now - t < 2.2);
  },
  // ---- the pose for this frame ----
  pose(now) {
    const t = now - this.start;
    let p = { active: false, ox: 0, oy: 0, sx: 1, sy: 1, eyes: 'auto', mouth: null, fins: null, look: null, tint: null, fromTop: false };
    const set = (o) => { p = { ...p, active: true, ...o }; };
    switch (this.act) {
      case 'squish': {
        const k = easeIO(t / 0.35), w = Math.sin(t * 18) * 0.04 * k;
        set({ sx: 1 + 0.42 * k - w, sy: 1 - 0.55 * k + w, eyes: 'squeeze', mouth: ['wavy'], fins: [0.5 * k, -0.5 * k], fromTop: true });
        break;
      }
      case 'unsquish': {
        const k = easeBack(Math.min(1, t / 0.55)), mid = t >= 0.55 && t < 1.35;
        const shake = mid ? 3 * Math.sin(t * 42) * (1 - (t - 0.55) / 0.8) : 0, flap = mid ? 0.6 * Math.sin(t * 30) : 0.3;
        set({ ox: shake, sx: 1.42 - 0.42 * k, sy: 0.45 + 0.55 * k, eyes: t < 0.55 ? 'squeeze' : mid ? 'closed' : 'happy',
          mouth: t < 0.55 ? ['o', 0.8] : mid ? ['flat'] : ['smile', 0.9], fins: [0.3 + flap, -0.3 - flap], fromTop: true });
        break;
      }
      case 'dizzy':
        set({ ox: 2.2 * Math.sin(t * 5.2), oy: 1.2 * Math.sin(t * 10 + 1), eyes: 'dizzy', mouth: ['wavy'], fins: [-0.2 + 0.25 * Math.sin(t * 6), 0.2 + 0.25 * Math.sin(t * 6 + 1.5)] });
        break;
      case 'angry': {
        const puff = 1 + 0.04 * Math.abs(Math.sin(t * 6));
        set({ ox: 1.1 * Math.sin(t * 58), oy: -0.8, sx: puff, sy: puff, eyes: 'angry', mouth: ['grr'], fins: [-0.45 + 0.2 * Math.sin(t * 40), 0.45 - 0.2 * Math.sin(t * 40)], tint: '#ff5555' });
        break;
      }
      case 'celebrate': {
        const ph = t / 0.65, hop = ph < 2 ? Math.sin(Math.PI * (ph % 1)) * (ph < 1 ? 10 : 7) : 0;
        const land = ph < 2.2 ? Math.max(0, 1 - Math.min(1, (ph % 1) * 6)) * 0.12 : 0, wave = 0.9 + 0.5 * Math.sin(t * 22);
        set({ oy: -hop, sx: 1 + land, sy: 1 - land + 0.05 * (hop / 10), eyes: 'star', mouth: ['smile', 1], fins: [wave, -wave] });
        break;
      }
      case 'lookaround':
        p.look = t < 0.7 ? [-3.6, 0.3] : t < 1.5 ? [3.6, 0.3] : t < 2.1 ? [0, -2] : [0, 0];
        break;
      case 'stretch': {
        const k = easeIO(Math.sin(Math.PI * clamp01(t / 2)));
        set({ oy: -1.5 * k, sx: 1 - 0.07 * k, sy: 1 + 0.13 * k, eyes: k > 0.55 ? 'closed' : 'auto', mouth: k > 0.4 ? ['o', 0.5 * k] : null, fins: [0.8 * k, -0.8 * k] });
        break;
      }
      case 'hop': {
        let oy = 0, sx = 1, sy = 1;
        if (t < 0.2) { const k = easeIO(t / 0.2); sx = 1 + 0.1 * k; sy = 1 - 0.1 * k; }
        else if (t < 0.75) { oy = -10 * Math.sin(Math.PI * (t - 0.2) / 0.55); sx = 0.95; sy = 1.06; }
        else if (t < 0.95) { const s = Math.sin(Math.PI * (t - 0.75) / 0.2); sx = 1 + 0.12 * s; sy = 1 - 0.12 * s; }
        set({ oy, sx, sy, eyes: t > 0.2 && t < 0.8 ? 'happy' : 'auto', fins: [0.5, -0.5] });
        break;
      }
      case 'yawn': {
        const k = Math.sin(Math.PI * clamp01(t / 2.6));
        set({ sx: 1 - 0.03 * k, sy: 1 + 0.06 * k, eyes: k > 0.25 ? 'closed' : 'sleepy', mouth: ['o', k], fins: [0.35 * k, -0.35 * k] });
        break;
      }
      case 'wave':
        set({ oy: -0.5, eyes: 'happy', mouth: ['smile', 0.8], fins: [0.2, -0.6 + 0.45 * Math.sin(t * 14)] });
        break;
    }
    // typing (when nothing bigger is going on): eyes on the keys, fins tapping
    if (this.act === 'none' && this.typing) {
      const tap = now - this.keyAt < 0.25, k = now * 18;
      const fins = tap ? [0.2 + 0.35 * Math.max(0, Math.sin(k)), -0.2 - 0.35 * Math.max(0, -Math.sin(k))] : [0.2, -0.2];
      p = { ...p, active: true, oy: 0.6, look: [0, 2.4], fins, mouth: ['flat'] };
    }
    // music (when nothing bigger is going on): a dance styled by genre, on the beat
    if ((this.act === 'none' || this.act === 'lookaround') && !this.typing && this.music.playing) {
      const beat = this.beat(), gap = Math.max(0.25, Math.min(1.2, this.music.beatGap || 0.5)), tt = now;
      const g = this.music.genre;
      const base = { ...p, active: true };
      if (g === 'electronic') p = { ...base, oy: -3.5 * beat, sx: 1 + 0.05 * beat, sy: 1 - 0.07 * beat, eyes: 'auto', mouth: ['smile', 0.6], fins: [0.5 + 0.6 * beat, -0.5 - 0.6 * beat], tint: `hsl(${(now * 70) % 360}, 100%, 64%)` };
      else if (g === 'rock') p = { ...base, oy: 4.5 * beat - 1, sx: 1 + 0.04 * beat, sy: 1 - 0.06 * beat, eyes: beat > 0.45 ? 'squeeze' : 'angry', mouth: ['o', 0.3 + 0.5 * beat], fins: [0.9 * beat, -0.9 * beat], tint: '#ff8a3d' };
      else if (g === 'hiphop') p = { ...base, ox: 1.8 * Math.sin(tt * Math.PI / gap), oy: 2.6 * beat, eyes: 'auto', mouth: ['smile', 0.5], fins: [0.25 + 0.3 * beat, -0.25 - 0.3 * beat] };
      else if (g === 'chill') p = { ...base, ox: 2 * Math.sin(tt * 1.6), oy: 0.8 * Math.sin(tt * 3.2), eyes: 'closed', mouth: ['smile', 0.45], fins: [0.25 + 0.15 * Math.sin(tt * 1.6), -0.25 + 0.15 * Math.sin(tt * 1.6)] };
      else if (g === 'classical') p = { ...base, ox: 1.6 * Math.sin(tt * 1.4), oy: 0.5 * Math.sin(tt * 2.8), eyes: 'closed', mouth: ['smile', 0.35], fins: [0.15, -0.3 - 0.45 * Math.sin(tt * 2.4)] };
      else if (g === 'sad') p = { ...base, ox: 1.2 * Math.sin(tt * 1.1), oy: 1, sx: 1.02, sy: 0.97, eyes: 'sleepy', mouth: ['flat'], fins: [-0.35, 0.35], tint: '#7a9cff' };
      else p = { ...base, ox: 0.8 * Math.sin(tt * Math.PI / gap), oy: -3 * beat, sx: 1 + 0.04 * beat, sy: 1 - 0.05 * beat, eyes: 'happy', mouth: ['smile', 0.7], fins: [0.4 + 0.4 * beat, -0.4 - 0.4 * beat] };
    }
    // smooth the body so switching between activities never jumps
    const dt = Math.max(0, Math.min(0.1, now - this.lastT)), k = 1 - Math.exp(-dt * 22), sm = this.sm;
    this.lastT = now;
    sm.ox += (p.ox - sm.ox) * k; sm.oy += (p.oy - sm.oy) * k; sm.sx += (p.sx - sm.sx) * k; sm.sy += (p.sy - sm.sy) * k;
    if (Math.abs(sm.sx - 1) > 0.002 || Math.abs(sm.sy - 1) > 0.002 || Math.hypot(sm.ox, sm.oy) > 0.05) p.active = true;
    // the squeeze anchor stays at the top until the pet is back to its normal shape
    if (this.act === 'squish' || this.act === 'unsquish' || (Math.hypot(sm.sx - 1, sm.sy - 1) > 0.01 && this.topAnchor)) p.fromTop = true;
    this.topAnchor = p.fromTop;
    return { ...p, ox: sm.ox, oy: sm.oy, sx: sm.sx, sy: sm.sy };
  },
  apply(p) {
    const el = this.el;
    el.classList.toggle('fx-on', p.active);
    if (p.active) {
      this.float.style.transformOrigin = p.fromTop ? '50% 0%' : '50% 100%';
      this.float.style.transform = `translate(${p.ox.toFixed(2)}px, ${p.oy.toFixed(2)}px) scale(${p.sx.toFixed(3)}, ${p.sy.toFixed(3)})`;
    } else { this.float.style.transform = ''; this.float.style.transformOrigin = ''; }
    this.finL.style.transform = p.fins ? `rotate(${p.fins[0].toFixed(3)}rad)` : '';
    this.finR.style.transform = p.fins ? `rotate(${p.fins[1].toFixed(3)}rad)` : '';
    el.classList.toggle('fx-eyes-hide', ['dizzy', 'angry', 'closed', 'squeeze', 'star'].includes(p.eyes));
    el.classList.toggle('fx-happy', p.eyes === 'happy');
    el.classList.toggle('fx-sleepy', p.eyes === 'sleepy');
    if (p.tint) { this.tinted = true; el.style.setProperty('--pc', p.tint); }
    else if (this.tinted) { this.tinted = false; el.style.removeProperty('--pc'); pet.hueStep = null; pet.refresh(); }
    pet.lookOverride = p.look;
    if (p.look) pet.eyes.style.transform = `translate(${p.look[0]}px, ${p.look[1]}px)`;
  },
  // ---- drawing: `face` moves with the body, `outer` floats around the pet (both in pet coordinates) ----
  ctx(c, ox, oy) {
    const dpr = window.devicePixelRatio || 1, w = c.clientWidth || c.width, h = c.clientHeight || c.height;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, ox * dpr, oy * dpr);
    g.clearRect(-ox, -oy, w, h);
    return g;
  },
  draw(now, p) {
    const pc = getComputedStyle(this.el).getPropertyValue('--pc').trim() || '#3ef3ff';
    const collapsed = state.mode === 'collapsed', t = now - this.start;
    const f = this.ctx(this.face, 14, 14), o = this.ctx(this.outer, 57, 30);
    const step = (key, on, rate = 9) => { this.k[key] += ((on ? 1 : 0) - this.k[key]) * (1 - Math.exp(-rate / 60)); return this.k[key]; };
    const line = (g, pts, w, col) => { g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); };
    const glowLine = (g, pts, w, col, blur) => { g.save(); g.shadowColor = col; g.shadowBlur = blur; line(g, pts, w, col); g.restore(); };
    const star = (g, cx, cy, r, rot, col) => { g.fillStyle = col; g.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * TAU / 10 + rot, rr = i % 2 ? r * 0.45 : r; g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); } g.closePath(); g.fill(); };
    const blur = 3 + this.netLevel;
    // special eyes (the regular ones are hidden meanwhile)
    [[17, 20.5, true], [29, 20.5, false]].forEach(([cx, cy, left]) => {
      const w = 6, h = 8, s = left ? 1 : -1;
      if (p.eyes === 'dizzy') {
        const spin = now * 7 * (left ? 1 : -1), pts = [];
        for (let i = 0; i <= 26; i++) { const u = i / 26, a = spin + u * TAU * 1.6, r = 0.6 + u * Math.max(w, h) * 0.55; pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
        glowLine(f, pts, 1.3, pc, blur * 0.6);
      } else if (p.eyes === 'angry') {
        glowLine(f, [[cx - w * 0.6, cy - h * 0.25 * s], [cx + w * 0.6, cy + h * 0.25 * s]], 2.4, pc, blur * 0.6);
        f.fillStyle = pc; f.fillRect(cx - w * 0.4, cy + h * 0.2 - h * 0.175, w * 0.8, h * 0.35);
      } else if (p.eyes === 'closed') {
        const pts = []; for (let i = 0; i <= 12; i++) { const a = Math.PI * (0.15 + 0.7 * i / 12); pts.push([cx + Math.cos(a) * w * 0.55, cy - 1 + Math.sin(a) * w * 0.55]); }
        glowLine(f, pts, 1.8, pc, blur * 0.5);
      } else if (p.eyes === 'squeeze') {
        glowLine(f, [[cx - w * 0.5 * s, cy - h * 0.4], [cx + w * 0.5 * s, cy], [cx - w * 0.5 * s, cy + h * 0.4]], 1.8, pc, blur * 0.5);
      } else if (p.eyes === 'star') star(f, cx, cy, Math.max(w, h) * 0.62, now * 1.2, '#ffe07a');
    });
    // the mouth, between the cheeks under the visor
    const mc_ = 'rgba(26,36,58,0.85)', mx = 23, my = 31;
    if (p.mouth) {
      const [m, k = 0] = p.mouth;
      if (m === 'smile') { const pts = []; const r = 2.4 * (0.6 + 0.4 * k); for (let i = 0; i <= 10; i++) { const a = Math.PI * (0.15 + 0.7 * i / 10); pts.push([mx + Math.cos(a) * r, my - 1.6 + Math.sin(a) * r]); } line(f, pts, 1.1, mc_); }
      else if (m === 'o' && k > 0.05) { f.fillStyle = mc_; f.beginPath(); f.ellipse(mx, my + 0.3, 1.4 + 1.2 * k, 1 + 2 * k, 0, 0, TAU); f.fill(); }
      else if (m === 'wavy') { const pts = []; for (let i = 0; i <= 12; i++) { const u = i / 12; pts.push([mx + (u - 0.5) * 6, my + Math.sin(u * TAU * 1.5) * 0.9]); } line(f, pts, 1, mc_); }
      else if (m === 'grr') { const pts = []; for (let i = 0; i <= 6; i++) pts.push([mx + (i - 3) * 1.1, my + (i % 2 ? 0.8 : -0.8)]); line(f, pts, 1, mc_); }
      else if (m === 'flat') line(f, [[mx - 2, my], [mx + 2, my]], 1.1, mc_);
    }
    // headphones while music plays
    const hk = step('phones', this.music.playing);
    if (hk > 0.01) {
      const beat = this.beat(), lift = (1 - hk) * -10, band = [];
      for (let i = 0; i <= 24; i++) { const a = Math.PI + (i / 24) * Math.PI; band.push([23 + Math.cos(a) * 19, 21 + lift + Math.sin(a) * 19.5]); }
      f.globalAlpha = hk; line(f, band, 3.2, '#2a3652'); f.globalAlpha = 0.55 * hk; line(f, band, 1, pc); f.globalAlpha = 1;
      for (const [x, sg] of [[3, -1], [43, 1]]) {
        f.globalAlpha = hk; f.fillStyle = '#1c263e'; f.beginPath(); f.roundRect(x - 3.25, 21.5 + lift - 5.5, 6.5, 11, 3); f.fill();
        const lh = 6 + 2 * beat; f.save(); f.shadowColor = pc; f.shadowBlur = 5; f.globalAlpha = hk * (0.55 + 0.45 * beat); f.fillStyle = pc;
        f.beginPath(); f.roundRect(x + sg * 1.2 - 1, 21.5 + lift - lh / 2, 2, lh, 1); f.fill(); f.restore(); f.globalAlpha = 1;
      }
    }
    // shades for hip hop
    const sk = step('shades', this.music.playing && this.music.genre === 'hiphop' && !this.typing && this.act === 'none');
    if (sk > 0.01) {
      const dy = (1 - sk) * -8; f.globalAlpha = sk;
      for (const x of [16.5, 29.5]) { f.fillStyle = '#05060a'; f.beginPath(); f.roundRect(x - 5.25, 20 + dy - 3.25, 10.5, 6.5, 2.5); f.fill(); f.fillStyle = 'rgba(255,255,255,0.55)'; f.fillRect(x - 3.75, 20 + dy - 2.05, 3, 1.3); }
      line(f, [[21.7, 19 + dy], [24.3, 19 + dy]], 1.4, '#05060a'); f.globalAlpha = 1;
    }
    // dizzy stars circling the head
    if (this.act === 'dizzy') for (let i = 0; i < 3; i++) { const a = now * 4 + i * TAU / 3; f.globalAlpha = Math.max(0.2, Math.min(1, 0.6 + 0.4 * Math.sin(a))); star(f, 23 + Math.cos(a) * 17, 4 + Math.sin(a) * 3.5, 3.2, a, '#ffe07a'); f.globalAlpha = 1; }
    // cross: steam puffs from both sides and the little anger mark
    if (this.act === 'angry') {
      for (let i = 0; i < 4; i++) { const ph = clamp01((t * 1.6 + i * 0.25) % 1), sd = i % 2 ? 1 : -1; f.fillStyle = `rgba(235,240,255,${0.75 * (1 - ph)})`; f.beginPath(); f.arc(23 + sd * (16 + 7 * ph), 8 - 8 * ph, 1.6 + 3.2 * ph, 0, TAU); f.fill(); }
      for (const a of [0.25, 1, 1.75, 2.5]) { const dx = Math.cos(a * Math.PI), dy = Math.sin(a * Math.PI); line(f, [[37 + dx * 1.2, 5 + dy * 1.2], [37 + dx * 3.4, 5 + dy * 3.4]], 1.4, '#ff4d6d'); }
    }
    // sad music: a tear now and then
    if (this.music.playing && this.music.genre === 'sad' && this.act === 'none') { const ph = (now / 3) % 1; if (ph < 0.6) { const k = ph / 0.6; f.fillStyle = `rgba(158,216,255,${(1 - k) * 0.9})`; f.beginPath(); f.ellipse(31, 26 + 10 * k * k, 1.3, 1.9, 0, 0, TAU); f.fill(); } }
    // music notes drifting up and out
    const noteCols = ['#ff4fd8', '#3ef3ff', '#9b7bff', '#ffe07a'];
    for (const [t0, side] of this.notes) {
      const ph = (now - t0) / 2.2, x = 23 + side * (22 + 10 * ph) + 2.5 * Math.sin(ph * 8), y = 30 - 26 * ph;
      o.globalAlpha = Math.max(0, Math.sin(Math.PI * ph)); o.fillStyle = o.strokeStyle = noteCols[Math.floor(t0 * 7) % 4]; o.lineWidth = 1.2;
      o.beginPath(); o.ellipse(x, y, 3.2, 2.4, 0, 0, TAU); o.fill();
      o.beginPath(); o.moveTo(x + 2.8, y - 0.5); o.lineTo(x + 2.8, y - 9); o.lineTo(x + 5.8, y - 7); o.lineTo(x + 6.8, y - 4); o.stroke(); o.globalAlpha = 1;
    }
    // celebration confetti (falls under the notch when collapsed)
    if (this.act === 'celebrate') {
      const cols = ['#3ef3ff', '#ff4fd8', '#9b7bff', '#44ffa8', '#ffb547', '#ffe07a'], ph = clamp01(t / 2.6);
      for (let i = 0; i < 22; i++) {
        const a = i * 2.399, vx = Math.cos(a) * (14 + (i * 3.7) % 18), vy = -22 - (i * 5.3) % 14;
        const x = 23 + vx * ph * 2.2, y = 20 + vy * ph * 1.6 + 120 * ph * ph;
        if (!collapsed && y > 40) continue;
        const rot = i + t * 6, dx = Math.cos(rot) * 2, dy = Math.sin(rot) * 2;
        o.globalAlpha = 1 - ph * ph; line(o, [[x - dx, y - dy], [x + dx, y + dy]], 1.6, cols[i % cols.length]); o.globalAlpha = 1;
      }
    }
    // boop: hearts floating up
    for (const h0 of this.hearts) {
      const ph = (now - h0) / 1.6;
      [-1, 1].forEach((dx, i) => {
        const cx = 23 + dx * (10 + 10 * ph) + 2 * Math.sin(ph * 9 + i), cy = 14 - 16 * ph, r = 2.6 + 1.2 * ph;
        o.fillStyle = `rgba(255,107,157,${1 - ph})`; o.beginPath(); o.arc(cx - r * 0.5, cy - r * 0.2, r * 0.55, 0, TAU); o.arc(cx + r * 0.5, cy - r * 0.2, r * 0.55, 0, TAU); o.fill();
        o.beginPath(); o.moveTo(cx - r, cy - 0.05 * r); o.lineTo(cx + r, cy - 0.05 * r); o.lineTo(cx, cy + r * 1.05); o.fill();
      });
    }
    // sweat drops flying off while shaking off the squeeze
    if (this.act === 'unsquish' && t >= 0.55 && t < 1.5) {
      const ph = clamp01((t - 0.55) / 0.95);
      for (const [dx, dy] of [[-1, -0.6], [1, -0.8], [1.2, 0.2], [-1.2, 0.1]]) { o.fillStyle = `rgba(127,216,255,${1 - ph})`; o.beginPath(); o.ellipse(23 + dx * (18 + 16 * ph), 14 + dy * 14 * ph + 10 * ph * ph, 1.6, 2.3, 0, 0, TAU); o.fill(); }
    }
    // typing: a tiny keyboard and the live words-per-minute pill (under the collapsed notch)
    const tk = step('typing', this.typing && collapsed, 8);
    if (tk > 0.01) {
      const y0 = 45 + 6 * (1 - tk); o.globalAlpha = Math.min(1, tk);
      o.fillStyle = '#162036'; o.strokeStyle = 'rgba(110,200,255,0.35)'; o.lineWidth = 1; o.beginPath(); o.roundRect(7, y0, 32, 8, 2.5); o.fill(); o.stroke();
      const lit = Math.floor(this.keyAt * 13) % 18, fresh = now - this.keyAt < 0.18;
      for (let i = 0; i < 18; i++) {
        const on = fresh && i === lit; o.save(); if (on) { o.shadowColor = '#3ef3ff'; o.shadowBlur = 4; }
        o.fillStyle = on ? '#3ef3ff' : 'rgba(110,200,255,0.28)'; o.fillRect(7 + 1.6 + (i % 9) * 3.3, y0 + 1.5 + Math.floor(i / 9) * 3, 2.6, 2.1); o.restore();
      }
      this.k.wpm += (this.wpm - this.k.wpm) * 0.15;
      const record = this.best > 0 && this.peak > this.best + 0.5;
      const label = `${Math.round(this.k.wpm)} WPM`, sub = record ? 'NEW BEST' : this.best > 0 ? `best ${Math.round(this.best)}` : 'typing';
      o.font = '600 11px Bahnschrift, sans-serif'; const w1 = o.measureText(label).width;
      o.font = '9px Bahnschrift, sans-serif'; const w2 = o.measureText(sub).width;
      const w = w1 + 8 + w2 + 18, cx = 23, cy = y0 + 19;
      o.save(); if (record) { o.shadowColor = 'rgba(255,224,122,0.6)'; o.shadowBlur = 10; }
      o.fillStyle = '#0a101e'; o.strokeStyle = record ? 'rgba(255,224,122,0.6)' : 'rgba(110,200,255,0.24)';
      o.beginPath(); o.roundRect(cx - w / 2, cy - 9, w, 18, 9); o.fill(); o.stroke(); o.restore();
      o.textBaseline = 'middle'; o.font = '600 11px Bahnschrift, sans-serif'; o.fillStyle = '#dcefff'; o.fillText(label, cx - w / 2 + 9, cy + 0.5);
      o.font = '9px Bahnschrift, sans-serif'; o.fillStyle = record ? '#ffe07a' : '#7d92af'; o.fillText(sub, cx - w / 2 + 9 + w1 + 8, cy + 0.5);
      o.globalAlpha = 1;
    }
  },
};
if (mc.onMusic) mc.onMusic((m) => fx.onMusic(m));
if (mc.onTyping) mc.onTyping((d) => fx.onTyping(d));
if (mc.onShake) mc.onShake(() => fx.onShake());
setInterval(() => { if (!document.hidden) fx.antics(); }, 1000);

// ---------------- AI health checks (shown when the backend provides mc.getHealth) ----------------
// A small model looks at the stats at startup, under strain and after long fullscreen sessions; findings
// pop up under the notch, and "Fix it" hands the job to the top model in a fresh chat.
const HEALTH_COLOR = { critical: 'var(--red)', warn: 'var(--amber)', checking: 'var(--cyan)', ok: 'var(--green)' };
const health = {
  data: null, alert: null, alertUntil: 0, alertShown: false, timer: 0,
  on() { return !!mc.getHealth; },
  watching() { return this.on() && !!state.settings.healthChecks; },
  bad(e) { return !!e && (e.status === 'warn' || e.status === 'critical'); },
  alertBad() { return this.bad(this.alert); },
  visible() { return !!this.alert && state.mode === 'collapsed'; },
  update(d) {
    if (!d) return;
    this.data = d;
    if (d.alert && d.alert.event) {
      // a check in the popup: problems (and running checks) stay until dismissed, the rest for a while
      const same = this.alert && this.alert.id === d.alert.event.id;
      this.alert = d.alert.event;
      if (!same) this.alertShown = false;
      this.alertSecs = d.alert.secs;
      if (same && this.alertShown && d.alert.secs > 0) this.alertUntil = Date.now() + d.alert.secs * 1000;
    } else if (this.alert) {
      // keep the popup's event current (the verdict replaces "checking")
      const e = (d.events || []).find((x) => x.id === this.alert.id);
      if (e) this.alert = e;
    }
    this.render();
  },
  render() {
    const d = this.data;
    if (!d) return;
    // the Overview card
    $('#hc-by').textContent = d.checkedBy ? `CHECKED BY ${d.checkedBy.toUpperCase()}` : '';
    const now = $('#hc-now');
    now.textContent = d.checking ? 'Checking...' : 'Check now';
    now.disabled = !!d.checking || !state.stats;
    const ai = !!state.provider;
    $('#hc-list').innerHTML = d.events.length ? d.events.map((e) => {
      const by = e.status === 'checking' ? 'checking...' : e.by;
      const sub = e.action ? `${e.summary}  →  ${e.action}` : e.summary;
      const fix = ai && this.bad(e) && e.fix ? `<button class="ghost" data-hfix="${e.id}"${state.claudeBusy ? ' disabled' : ''}>Fix</button>` : '<span></span>';
      return `<div class="hc-row${this.bad(e) ? ' bad' : ''}" style="--sc:${HEALTH_COLOR[e.status] || 'var(--green)'}"><i class="dot"></i>
        <div class="t"><b>${esc(e.title)}</b><small>${esc(sub)}</small></div><span class="by">${esc(by)}</span>${fix}<span class="when">${esc(ago(e.at))}</span></div>`;
    }).join('') : `<div class="hc-empty">${d.enabled ? 'No checks yet. The first one runs shortly after startup.' : 'Health checks are off (Settings).'}</div>`;
    const p = d.peaks || {};
    $('#hc-peaks').textContent = `Peaks in the last 24 h: CPU ${Math.round(p.cpu || 0)}% · RAM ${Math.round(p.ram || 0)}%${p.gpuTemp > 0 ? ` · GPU ${Math.round(p.gpuTemp)}°C` : ''} · stats logged hourly`;
    this.renderPopup();
  },
  renderPopup() {
    const el = $('#health-pop'), e = this.alert;
    clearTimeout(this.timer);
    if (e && state.mode === 'collapsed') {
      if (!this.alertShown) { this.alertShown = true; this.alertUntil = this.alertSecs > 0 ? Date.now() + this.alertSecs * 1000 : 0; }
      if (this.alertUntil && Date.now() >= this.alertUntil) { this.alert = null; el.classList.remove('show'); pet.refresh(); return; }
      if (this.alertUntil) this.timer = setTimeout(() => this.renderPopup(), this.alertUntil - Date.now() + 20);
      el.style.setProperty('--sc', HEALTH_COLOR[e.status] || 'var(--green)');
      el.classList.toggle('pulse', e.status === 'checking' || this.bad(e));
      el.querySelector('.hp-title').textContent = e.title;
      el.querySelector('.hp-by').textContent = e.status === 'checking' ? `asking ${e.by}...` : e.by;
      el.querySelector('.hp-sum').textContent = e.summary;
      el.querySelector('.hp-act').textContent = e.action ? `→ ${e.action}` : '';
      const fix = el.querySelector('.hp-fix');
      fix.textContent = (this.data && this.data.fixLabel) || 'Fix it';
      fix.classList.toggle('hide', !(state.provider && this.bad(e) && e.fix));
      el.classList.add('show');
      hideBubble();
    } else el.classList.remove('show');
    pet.refresh();
  },
  dismiss() { this.alert = null; this.renderPopup(); },
  async fix(id) {
    if (!state.provider) { toast('Connect Claude Code or Codex to fix issues'); return; }
    if (state.claudeBusy) { toast('The assistant is busy; try again when it finishes'); return; }
    newChat('');
    let r;
    try { r = await mc.healthFix(id); } catch (err) { toast(err.message); return; }
    this.dismiss();
    await setMode('chat');
    sendChat(r.prompt);
  },
};
function ago(at) {
  const d = new Date(at), today = new Date().toDateString() === d.toDateString();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return today ? hm : `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`;
}
$('#hc-now').addEventListener('click', () => { if (mc.healthCheckNow) mc.healthCheckNow(); });
$('#hc-list').addEventListener('click', (e) => { const b = e.target.closest('[data-hfix]'); if (b) health.fix(Number(b.dataset.hfix)); });
$('#health-pop .hp-x').addEventListener('click', () => health.dismiss());
$('#health-pop .hp-fix').addEventListener('click', () => { if (health.alert) health.fix(health.alert.id); });
$('#health-pop .hp-det').addEventListener('click', async () => {
  health.dismiss();
  await setMode('panel');
  $('.tab[data-tab="overview"]').click();
});
if (mc.onHealth) mc.onHealth((d) => health.update(d));
document.body.classList.toggle('has-health', health.on());

// ---------------- pet ----------------
const pet = {
  el: $('#pet'), eyes: $('#pet .eyes'),
  tx: 0, ty: 0, x: 0, y: 0, raf: 0,
  mood: 'calm',
  normalSince: 0, jollyTimer: 0, jollyEnd: 0, lookOverride: null,
  refresh() {
    const s = state.stats;
    let mood = 'calm';
    const ramPct = s ? (s.mem.used / s.mem.total) * 100 : 0;
    const now = performance.now() / 1000, test = window.__petTest || '';
    // comfy: nothing wrong (easy load and memory, no open health warning, someone at the PC) for 10 min
    const normal = !!s && s.cpu < 60 && ramPct < 85 && !health.alertBad() && !state.speedRunning && state.userIdle <= 180;
    if (!normal) this.normalSince = 0; else if (!this.normalSince) this.normalSince = now;
    const comfy = test === 'comfy' || test.startsWith('jolly') || (this.normalSince && now - this.normalSince >= 600);
    if (state.claudeBusy) mood = 'think';
    else if (state.speedRunning) mood = 'excited';
    else if (state.hover || state.mode !== 'collapsed') mood = 'happy';
    else if (s && (s.cpu > 88 || ramPct > 93)) mood = 'stressed';
    else if (state.userIdle > 180) mood = 'sleep';
    else if (comfy) mood = 'comfy';
    if (mood !== this.mood) {
      this.el.classList.remove(this.mood); this.el.classList.add(mood); this.mood = mood;
      // jolly bits: a hop, a little dance, a tune or a sparkly wink every 18-38 s while comfy
      clearTimeout(this.jollyTimer);
      if (mood === 'comfy') this.jollyTimer = setTimeout(() => this.jolly(), 3000);
    }
    this.el.classList.toggle('collapsed', state.mode === 'collapsed');
    // calm colour drifts cyan -> violet with CPU load
    // Hue in 4 coarse steps so the colour (and its glow transition) only changes on real load shifts
    const step = s && mood === 'calm' ? Math.min(3, Math.floor(s.cpu / 20)) : -1;
    if (step !== this.hueStep) {
      this.hueStep = step;
      if (step >= 0) this.el.style.setProperty('--pc', `hsl(${186 + step * 22}, 100%, ${62 + step * 2}%)`);
      else this.el.style.removeProperty('--pc');
      document.documentElement.style.setProperty('--pc', getComputedStyle(this.el).getPropertyValue('--pc'));
    }
    this.el.classList.toggle('net', !!(s && s.net.down > 2 * 1024 * 1024));
    this.busy = !['calm', 'sleep', 'comfy'].includes(mood) || this.el.classList.contains('net');
    this.el.classList.toggle('alive', this.busy || !!this.fidgeting || this.jollyEnd > performance.now());
  },
  jolly() {
    if (this.mood !== 'comfy' || document.hidden) return;
    const test = window.__petTest || '';
    const k = test.startsWith('jolly') ? Number(test.slice(5)) % 4 : Math.floor(Math.random() * 4);
    for (let i = 0; i < 4; i++) this.el.classList.remove(`jolly-${i}`);
    void this.el.offsetWidth; // restart the CSS animations
    this.el.classList.add(`jolly-${k}`);
    this.jollyEnd = performance.now() + 3200;
    this.refresh();
    setTimeout(() => { this.el.classList.remove(`jolly-${k}`); this.refresh(); }, 3200);
    this.jollyTimer = setTimeout(() => this.jolly(), test.startsWith('jolly') ? 4000 : 18000 + Math.random() * 20000);
  },
  look(p) {
    const r = this.el.getBoundingClientRect();
    const cx = window.screenX + r.left + r.width / 2, cy = window.screenY + r.top + r.height / 2;
    const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, d / 260);
    let tx = (dx / d) * 3.6 * k, ty = (dy / d) * 2.2 * k;
    if (this.mood === 'think') { tx = 2.5; ty = -1.8; }
    if (this.lookOverride) return; // an activity (looking around, typing) is steering the eyes
    // Ignore sub-pixel changes so distant mouse movement does not keep the window repainting
    if (Math.abs(tx - this.tx) < 0.4 && Math.abs(ty - this.ty) < 0.4) return;
    this.tx = tx; this.ty = ty;
    if (!this.raf) this.raf = requestAnimationFrame(() => this.step());
  },
  step() {
    this.x += (this.tx - this.x) * 0.28;
    this.y += (this.ty - this.y) * 0.28;
    const done = Math.abs(this.tx - this.x) < 0.08 && Math.abs(this.ty - this.y) < 0.08;
    if (done) { this.x = this.tx; this.y = this.ty; }
    this.eyes.style.transform = `translate(${this.x.toFixed(1)}px, ${this.y.toFixed(1)}px)`;
    this.raf = done ? 0 : requestAnimationFrame(() => this.step());
  },
  blink() {
    if (this.mood !== 'sleep' && !document.hidden) {
      this.el.classList.add('blink');
      setTimeout(() => this.el.classList.remove('blink'), 130);
      if (Math.random() < 0.25) setTimeout(() => { this.el.classList.add('blink'); setTimeout(() => this.el.classList.remove('blink'), 110); }, 260);
    }
    setTimeout(() => this.blink(), 2400 + Math.random() * 4200);
  },
};
setTimeout(() => pet.blink(), 1500);
// Periodic fidget: one breath/bob cycle every ~15 s so the pet feels alive without animating constantly
(function fidget() {
  if (!document.hidden) {
    pet.fidgeting = true; pet.refresh();
    setTimeout(() => { pet.fidgeting = false; pet.refresh(); }, 3400);
  }
  setTimeout(fidget, 20000 + Math.random() * 15000);
})();
mc.onCursor((p) => pet.look(p));
mc.onUserIdle((s) => { state.userIdle = s; pet.refresh(); });

// ---------------- speech bubble + toast ----------------
const cooldown = {};
let bubbleTimer;
function say(text, key, ms = 4200, cool = 120000) {
  if (state.mode !== 'collapsed' || health.visible()) return;
  const now = Date.now();
  if (key && cooldown[key] && now - cooldown[key] < cool) return;
  if (key) cooldown[key] = now;
  const b = $('#bubble');
  b.textContent = text;
  b.classList.add('show');
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(hideBubble, ms);
}
function hideBubble() { $('#bubble').classList.remove('show'); }
let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.style.top = state.mode === 'collapsed' ? '104px' : `${$('#shell').offsetHeight - 52}px`;
  t.style.bottom = 'auto';
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------------- canvas line charts: smooth neon lines that glide ----------------
// Each line is lightly smoothed and drawn as a monotone cubic (it never overshoots the samples), as a soft
// glow with a hot core, over a gradient fill with scan hatching and a pulsing head. Behind them: a grid
// that scrolls with the data and a slow scan beam. New samples ease in off the right edge at the measured
// sample rate, so nothing snaps. (Ported from the pure Rust edition's chart.)
const smooth01 = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
const hexRgb = (c) => { const n = parseInt(c.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const rgbaOf = (c, a) => { const [r, g, b] = hexRgb(c); return `rgba(${r},${g},${b},${a})`; };
const whiter = (c, k) => { const [r, g, b] = hexRgb(c); const m = (v) => Math.round(v + (255 - v) * k); return `rgb(${m(r)},${m(g)},${m(b)})`; };

class Chart {
  constructor(canvas, series, opts = {}) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.series = series; this.opts = opts; this.max = opts.max || 1;
    this.smooth = opts.smooth ?? 1;
  }
  fit() {
    const dpr = window.devicePixelRatio || 1, w = this.c.clientWidth, h = this.c.clientHeight || this.c.height;
    if (this.c.width !== Math.round(w * dpr)) { this.c.width = Math.round(w * dpr); this.c.height = Math.round(h * dpr); }
    this.w = w; this.h = h; this.dpr = dpr;
  }
  data(s) { return s.data ? s.data() : state.hist[s.key]; }
  // frac: 0..1 progress towards the next sample; count: samples pushed so far (anchors the grid)
  draw(frac, count = 0) {
    if (!this.c.clientWidth) return;
    this.fit();
    const { ctx, w, h } = this;
    const t = performance.now() / 1000;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!this.opts.max) {
      let m = this.opts.floor || 1;
      for (const s of this.series) for (const v of this.data(s)) m = Math.max(m, v);
      const target = Math.max(m * 1.25, this.opts.floor || 0);
      this.max += (target - this.max) * 0.08;
    }
    const step = w / (HIST - 2), lag = Math.max(0, 1 - frac), max = this.max;
    const xOf = (k) => w + (lag - k) * step;
    const yOf = (v) => h - 4 - (Math.min(Math.max(v, 0), max * 1.5) / max) * (h - 10);

    // ---- backdrop: a grid line every 10 samples that scrolls with the data, and a slow scan beam ----
    for (let k = 0; k < HIST + 3; k++) {
      if (count < k || (count - k) % 10 !== 0) continue;
      const x = Math.round(xOf(k)) + 0.5;
      if (x < -1 || x > w + 1) continue;
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(110,200,255,0)'); g.addColorStop(0.5, 'rgba(110,200,255,0.07)'); g.addColorStop(1, 'rgba(110,200,255,0.16)');
      ctx.strokeStyle = g; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.strokeStyle = 'rgba(110,200,255,0.45)';
      ctx.beginPath(); ctx.moveTo(x, h - 3); ctx.lineTo(x, h); ctx.stroke();
    }
    {
      const s = (t / 7) % 1, bw = 90, x = -bw + s * (w + bw * 2), k = smooth01(s * 6) * smooth01((1 - s) * 6);
      const g = ctx.createLinearGradient(x - bw, 0, x + 2, 0);
      g.addColorStop(0, 'rgba(62,243,255,0)'); g.addColorStop(bw / (bw + 2), `rgba(62,243,255,${0.045 * k})`); g.addColorStop(1, 'rgba(62,243,255,0)');
      ctx.fillStyle = g; ctx.fillRect(x - bw, 0, bw + 2, h);
      ctx.fillStyle = `rgba(62,243,255,${0.15 * k})`; ctx.fillRect(Math.round(x), 0, 1, h);
    }

    // ---- series ----
    const heads = [];
    let peak = null;
    this.series.forEach((s, si) => {
      const d = this.data(s), n = d.length;
      if (n < 2) return;
      const v = d.slice();
      // ease the newest samples in from the previous value (a function of each sample's age alone)
      for (let i = n - 1; i >= 1; i--) {
        const age = (n - 1 - i) - lag + 1, m = smooth01((age + 1) / 1.5);
        if (m >= 1) break;
        v[i] = d[i - 1] + (d[i] - d[i - 1]) * m;
      }
      for (let p = 0; p < this.smooth; p++) {
        const c = v.slice();
        for (let i = 0; i < n; i++) v[i] = (c[Math.max(0, i - 1)] + 2 * c[i] + c[Math.min(n - 1, i + 1)]) * 0.25;
      }
      let first = 0;
      while (first < n - 1 && xOf(n - 1 - first) < -step) first++;
      first = Math.max(0, first - 1);
      const pts = [];
      for (let i = first; i < n; i++) pts.push([xOf(n - 1 - i), yOf(v[i])]);
      const np = pts.length;
      if (np < 2) return;
      // monotone cubic (Fritsch-Butland tangents)
      const sec = []; for (let i = 0; i < np - 1; i++) sec.push((pts[i + 1][1] - pts[i][1]) / step);
      const tan = pts.map((_, i) => {
        if (i === 0) return sec[0];
        if (i === np - 1) return sec[np - 2];
        const a = sec[i - 1], b = sec[i];
        return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
      });
      const subs = Math.max(3, Math.ceil(step / 1.5));
      const curve = [pts[0]];
      for (let i = 0; i < np - 1; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[i + 1], m0 = tan[i] * step, m1 = tan[i + 1] * step;
        for (let k = 1; k <= subs; k++) {
          const u = k / subs, u2 = u * u, u3 = u2 * u;
          curve.push([x0 + (x1 - x0) * u, (2 * u3 - 3 * u2 + 1) * y0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * y1 + (u3 - u2) * m1]);
        }
      }
      const path = new Path2D();
      path.moveTo(curve[0][0], curve[0][1]);
      for (let i = 1; i < curve.length; i++) path.lineTo(curve[i][0], curve[i][1]);
      // fill under the line, fading towards the baseline
      const area = new Path2D(path);
      area.lineTo(curve[curve.length - 1][0], h); area.lineTo(curve[0][0], h); area.closePath();
      const fg = ctx.createLinearGradient(0, 0, 0, h);
      fg.addColorStop(0, s.fill); fg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = fg; ctx.fill(area);
      // scan hatching: thin vertical strokes riding the data, brightest just under the line
      const hatch = new Path2D();
      for (let i = 0; i < curve.length; i += Math.max(1, Math.floor(subs / 3))) {
        const [x, y] = curve[i];
        if (x < 0 || x > w || h - y < 3) continue;
        hatch.moveTo(Math.round(x) + 0.5, y + 1.5); hatch.lineTo(Math.round(x) + 0.5, y + 1.5 + (h - y - 1.5) * 0.7);
      }
      const hg = ctx.createLinearGradient(0, 0, 0, h);
      hg.addColorStop(0, rgbaOf(s.color, 0.13)); hg.addColorStop(1, rgbaOf(s.color, 0));
      ctx.strokeStyle = hg; ctx.lineWidth = 1; ctx.stroke(hatch);
      // glow, then a crisp core with a near-white centre (neon tube)
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      for (const [lw, a] of [[16, 0.04], [9, 0.08], [5, 0.14], [3, 0.24]]) { ctx.strokeStyle = rgbaOf(s.color, a); ctx.lineWidth = lw; ctx.stroke(path); }
      ctx.strokeStyle = s.color; ctx.lineWidth = 1.9; ctx.stroke(path);
      ctx.strokeStyle = whiter(s.color, 0.45); ctx.lineWidth = 0.8; ctx.stroke(path);
      // head: where the line meets the right edge
      const hx = w - 5;
      for (let j = 0; j < curve.length - 1; j++) {
        const [ax, ay] = curve[j], [bx, by] = curve[j + 1];
        if (ax <= hx && bx >= hx) { const u = bx > ax ? (hx - ax) / (bx - ax) : 0; heads.push([hx, ay + (by - ay) * u, s.color, si]); break; }
      }
      // the highest point on screen, for the peak marker (only on a line that actually moves)
      const on = curve.filter(([x]) => x > 24 && x < w - 24);
      if (on.length) {
        let hi = on[0], lo = -Infinity;
        for (const q of on) { if (q[1] < hi[1]) hi = q; lo = Math.max(lo, q[1]); }
        if (h - hi[1] > 14 && lo - hi[1] > h * 0.2 && (!peak || hi[1] < peak[1])) peak = [hi[0], hi[1], s.color];
      }
    });
    // fade everything in over the left 42 px, where old samples leave
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    const ef = ctx.createLinearGradient(0, 0, 42, 0);
    ef.addColorStop(0, 'rgba(0,0,0,1)'); ef.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = ef; ctx.fillRect(0, 0, 42, h);
    ctx.restore();
    // horizontal grid with ticks at the right edge
    for (let i = 1; i < 4; i++) {
      const y = Math.round((h * i) / 4) + 0.5;
      ctx.strokeStyle = 'rgba(110,200,255,0.07)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      ctx.strokeStyle = 'rgba(110,200,255,0.3)'; ctx.beginPath(); ctx.moveTo(w - 4, y); ctx.lineTo(w, y); ctx.stroke();
    }
    // peak marker: a small chevron above the highest point and a dashed drop line
    if (peak) {
      const [x, y, c] = peak;
      ctx.strokeStyle = rgbaOf(c, 0.28); ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, y + 4); ctx.lineTo(Math.round(x) + 0.5, h - 2); ctx.stroke();
      ctx.setLineDash([]);
      const cy = Math.max(y - 6, 4);
      ctx.strokeStyle = rgbaOf(c, 0.85); ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.moveTo(x - 3.5, cy - 3); ctx.lineTo(x, cy); ctx.lineTo(x + 3.5, cy - 3); ctx.stroke();
    }
    // heads: soft halo, an expanding ring and a bright dot
    for (const [x, y, c, si] of heads) {
      const ph = (t / 1.8 + si * 0.31) % 1;
      const rg = ctx.createRadialGradient(x, y, 0, x, y, 10);
      rg.addColorStop(0, rgbaOf(c, 0.35)); rg.addColorStop(1, rgbaOf(c, 0));
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, 10, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = rgbaOf(c, 0.55 * (1 - ph) * (1 - ph)); ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(x, y, 2.5 + ph * 9, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.fill();
    }
    if (this.opts.label) {
      ctx.fillStyle = 'rgba(125,146,175,0.8)'; ctx.font = '10px Bahnschrift, sans-serif';
      ctx.fillText(this.opts.label(this.max), 6, 12);
    }
  }
}
const loadChart = new Chart($('#ch-load'), [
  { key: 'cpu', color: '#3ef3ff', fill: 'rgba(62,243,255,0.16)' },
  { key: 'ram', color: '#9b7bff', fill: 'rgba(155,123,255,0.10)' },
  { key: 'gpu', color: '#44ffa8', fill: 'rgba(68,255,168,0.08)' },
], { max: 100 });
const netChart = new Chart($('#ch-net'), [
  { key: 'down', color: '#3ef3ff', fill: 'rgba(62,243,255,0.2)' },
  { key: 'up', color: '#ff4fd8', fill: 'rgba(255,79,216,0.12)' },
], { label: (m) => `peak scale ${fmtRate(m)}` });
const powerChart = new Chart($('#ch-power'), [
  { data: () => power.hist, color: '#ffb547', fill: 'rgba(255,181,71,0.16)' },
], { label: (m) => `scale ${Math.round(m)} W`, floor: 25 });

// New samples glide in at the rate they actually arrive (about once a second)
const glide = (last, every) => Math.min(1, (performance.now() - last) / Math.max(250, every || 1000));
const loop = {
  running: false,
  kick() { if (!this.running) { this.running = true; requestAnimationFrame((t) => this.frame(t)); } },
  frame() {
    const visible = state.mode === 'panel' && ['overview', 'network', 'power'].includes(state.tab) && !document.hidden;
    if (!visible) { this.running = false; return; }
    if (state.tab === 'power') powerChart.draw(glide(power.lastPush, power.every), power.count);
    else (state.tab === 'overview' ? loadChart : netChart).draw(glide(state.lastPush, state.pushEvery), state.pushCount);
    requestAnimationFrame((t) => this.frame(t));
  },
};

// ---------------- stats ----------------
function setGauge(id, pct, label) {
  const g = $(id);
  const p = Math.max(0, Math.min(100, pct || 0));
  g.querySelector('.arc').style.strokeDashoffset = String(251.3 * (1 - p / 100));
  tweenNum(g.querySelector('.gv b'), p, (v) => `${Math.round(v)}%`);
  g.classList.toggle('warn', p >= 75 && p < 90);
  g.classList.toggle('crit', p >= 90);
  if (label !== undefined) g.querySelector('.gsub').textContent = label;
}
function setChip(id, pct) {
  const c = $(id);
  c.querySelector('.v').textContent = pct == null ? '--' : `${Math.round(pct)}%`;
  const k = Math.round(Math.max(0, Math.min(100, pct || 0))) / 100;
  const m = c.querySelector('.meter b');
  if (m._k !== k) { m._k = k; m.style.transform = `scaleX(${k})`; } // skip no-op updates: no repaint
  c.classList.toggle('warn', pct >= 75 && pct < 90);
  c.classList.toggle('crit', pct >= 90);
}

let coresBuilt = false, hotSince = 0;
mc.onStats((s) => {
  state.stats = s;
  const ramPct = (s.mem.used / s.mem.total) * 100;
  const gpu = s.gpu;
  const push = (k, v) => { const a = state.hist[k]; a.push(v); if (a.length > HIST) a.shift(); };
  push('cpu', s.cpu); push('ram', ramPct); push('gpu', gpu?.util ?? 0); push('down', s.net.down); push('up', s.net.up);
  const nowT = performance.now();
  state.pushEvery = state.pushEvery ? state.pushEvery * 0.8 + Math.min(3000, nowT - state.lastPush) * 0.2 : 1000;
  state.lastPush = nowT;
  state.pushCount = (state.pushCount || 0) + 1;

  // notch
  setChip('#c-cpu', s.cpu);
  setChip('#c-ram', ramPct);
  setChip('#c-gpu', gpu?.util ?? null);
  $('#c-net .dn span').textContent = fmtRate(s.net.down);
  $('#c-net .up span').textContent = fmtRate(s.net.up);

  // pet reactions
  fx.onStats(s);
  const watch = health.watching();
  if (s.cpu > 90 && !watch) { if (!hotSince) hotSince = Date.now(); if (Date.now() - hotSince > 8000) say(`CPU is maxed out (${Math.round(s.cpu)}%). Check the Apps tab?`, 'cpu'); } else hotSince = 0;
  if (ramPct > 92 && !watch) say(`RAM is almost full: ${fmtBytes(s.mem.used)} of ${fmtBytes(s.mem.total)}`, 'ram');
  const lowDisk = s.disks.find((d) => d.free / d.total < 0.06);
  if (lowDisk && !watch) say(`${lowDisk.drive} is almost full (${fmtBytes(lowDisk.free)} left). Try the Cleaner.`, 'disk', 5000, 30 * 60000);
  pet.refresh();

  if (state.mode !== 'panel' || document.hidden) return;

  // overview
  setGauge('#g-cpu', s.cpu, `${state.static.cores || s.cores.length} threads`);
  setGauge('#g-ram', ramPct, `${(s.mem.used / GB).toFixed(1)} / ${(s.mem.total / GB).toFixed(1)} GB`);
  if (gpu) {
    setGauge('#g-gpu', gpu.util ?? 0, `${gpu.temp ?? '--'}°C${gpu.power != null ? ` · ${Math.round(gpu.power)} W` : ''}`);
    setGauge('#g-vram', gpu.vramTotal ? (gpu.vramUsed / gpu.vramTotal) * 100 : 0, gpu.unified ? 'Unified memory · see RAM' : gpu.vramTotal ? `${(gpu.vramUsed / 1024).toFixed(1)} / ${(gpu.vramTotal / 1024).toFixed(0)} GB` : 'Unavailable');
    if (gpu.temp == null && gpu.util != null) $('#g-gpu .gsub').textContent = gpu.name;
    if (gpu.unified) $('#g-vram .gv b').textContent = 'Shared';
    if (gpu.util == null) $('#g-gpu .gsub').textContent = `${gpu.name} · load unavailable`;
  } else { setGauge('#g-gpu', 0, 'No NVIDIA data'); setGauge('#g-vram', 0, '--'); }
  if (!coresBuilt) { $('#cores').innerHTML = s.cores.map(() => '<i><b></b></i>').join(''); coresBuilt = true; }
  $$('#cores b').forEach((b, i) => { b.style.height = `${s.cores[i] || 0}%`; });
  $('#cpu-mhz').textContent = `${(s.cpuMhz / 1000).toFixed(2)} GHz base`;
  renderDisks(s.disks);
  $('#ov-down').textContent = fmtRate(s.net.down);
  $('#ov-up').textContent = fmtRate(s.net.up);
  renderSys(s);

  // network
  $('#nw-down').textContent = `↓ ${fmtRate(s.net.down)}`;
  $('#nw-up').textContent = `↑ ${fmtRate(s.net.up)}`;
  const a = s.net.adapter;
  if (a) $('#adapter').textContent = `${a.wifi ? 'Wi-Fi' : 'Wired'} · ${a.name} · link ${a.linkBps >= 1e9 ? `${(a.linkBps / 1e9).toFixed(1)} Gbps` : `${a.linkBps ? Math.round(a.linkBps / 1e6) + ' Mbps' : a.name}`}`;
});

function renderDisks(disks) {
  const box = $('#disks');
  if (box.childElementCount !== disks.length) {
    box.innerHTML = disks.map((d) => `<div class="disk" data-d="${esc(d.drive)}"><b title="${esc(d.drive)}">${esc(d.drive === '/' ? 'System' : d.drive.split('/').pop() || d.drive)}</b><div class="bar"><i></i></div><span></span></div>`).join('');
  }
  let tot = 0, free = 0;
  for (const d of disks) {
    const row = box.querySelector(`[data-d="${CSS.escape(d.drive)}"]`);
    if (!row) continue;
    const used = 1 - d.free / d.total;
    row.querySelector('i').style.width = `${(used * 100).toFixed(1)}%`;
    row.querySelector('span').textContent = `${fmtBytes(d.free)} free of ${fmtBytes(d.total, 0)}`;
    row.classList.toggle('low', d.free / d.total < 0.1);
    tot += d.total; free += d.free;
  }
  $('#disk-total').textContent = `${fmtBytes(free)} free total`;
}

function renderSys(s) {
  const st = state.static;
  const rows = [
    ['Uptime', fmtUptime(s.uptime)],
    ['CPU', st.cpuModel || ''],
    ['GPU', s.gpu?.name || '--'],
    ['Host', `${st.host || ''} · ${st.os || ''}`],
  ];
  $('#sysinfo').innerHTML = rows.map(([k, v]) => `<span>${k}</span><span title="${esc(v)}">${esc(v)}</span>`).join('');
}

// ---------------- latency ----------------
let wasOffline = false;
mc.onLatency((l) => {
  state.latency = l;
  state.latHist.push(l.last); if (state.latHist.length > 40) state.latHist.shift();
  const label = { online: 'ONLINE', unstable: 'UNSTABLE', offline: 'OFFLINE' }[l.status];
  for (const id of ['#ov-status', '#nw-status']) { const p = $(id); p.textContent = label; p.className = `status-pill ${l.status}`; }
  const ping = l.last == null ? 'lost' : `${Math.round(l.last)} ms`;
  $('#ov-ping').textContent = ping;
  $('#ov-loss').textContent = `${l.loss.toFixed(1)}%`;
  $('#lt-ping').textContent = l.avg == null ? '--' : `${Math.round(l.avg)} ms`;
  $('#lt-jit').textContent = `${l.jitter.toFixed(1)} ms`;
  $('#lt-loss').textContent = `${l.loss.toFixed(1)}%`;
  const bars = $('#lat-bars');
  if (bars.childElementCount !== 40) bars.innerHTML = '<i></i>'.repeat(40);
  const max = Math.max(30, ...state.latHist.filter((x) => x != null));
  const pad = 40 - state.latHist.length;
  [...bars.children].forEach((b, i) => {
    const v = state.latHist[i - pad];
    b.className = v === null ? 'lost' : v > 100 ? 'slow' : '';
    b.style.height = v == null ? '2px' : `${Math.max(4, (v / max) * 100)}%`;
    b.style.visibility = i < pad ? 'hidden' : 'visible';
  });
  if (l.status === 'offline' && !wasOffline) { wasOffline = true; say('Internet connection lost. I will keep checking.', 'off', 5000, 60000); }
  if (l.status === 'online' && wasOffline) { wasOffline = false; say(`Back online · ${ping}`, 'on', 3500, 30000); }
});

// ---------------- speed test ----------------
function setDial(mbps) {
  const frac = Math.min(1, Math.sqrt(Math.max(0, mbps) / 1000));
  $('#dial-arc').style.strokeDashoffset = String(251.3 * (1 - frac));
  tweenNum($('#dial-num'), mbps, (v) => fmtMbps(v));
}
function renderHistory() {
  const h = state.settings.speedHistory || [];
  $('#sp-hist').innerHTML = h.length ? h.map((r) => {
    const d = new Date(r.t);
    return `<div><span>${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span>↓ <b>${fmtMbps(r.down)}</b></span><span>↑ <b>${fmtMbps(r.up)}</b></span><span><b>${Math.round(r.ping ?? 0)}</b> ms</span></div>`;
  }).join('') : '<div><span>No tests yet</span></div>';
}
function showResult(r) {
  $('#sp-down').textContent = `${fmtMbps(r.down)} Mbps`;
  $('#sp-up').textContent = `${fmtMbps(r.up)} Mbps`;
  $('#sp-ping').textContent = r.ping == null ? '--' : `${Math.round(r.ping)} ms`;
  $('#sp-jit').textContent = `${(r.jitter ?? 0).toFixed(1)} ms`;
  $('#sp-loss').textContent = `${(r.loss ?? 0).toFixed(1)}%`;
  $('#sp-isp').textContent = r.isp || '--';
  $('#sp-server').textContent = r.server || 'Cloudflare';
}
$('#sp-run').addEventListener('click', async () => {
  if (state.speedRunning) return;
  state.speedRunning = true; pet.refresh();
  const btn = $('#sp-run');
  btn.disabled = true; btn.textContent = 'Testing...';
  for (const id of ['#sp-down', '#sp-up', '#sp-ping', '#sp-jit', '#sp-loss']) $(id).textContent = '--';
  try {
    const r = await mc.runSpeedTest();
    state.settings.speedHistory = [r, ...(state.settings.speedHistory || [])].slice(0, 8);
    renderHistory();
    setDial(r.down);
    $('#dial-phase').textContent = 'Download result';
    say(`Speed test: ↓ ${fmtMbps(r.down)} / ↑ ${fmtMbps(r.up)} Mbps · ${Math.round(r.ping ?? 0)} ms`, null, 6000);
  } catch (e) {
    $('#dial-phase').textContent = 'Failed';
    toast(`Speed test failed: ${e.message || e}`);
  } finally {
    state.speedRunning = false; pet.refresh();
    btn.disabled = false; btn.textContent = 'Run again';
  }
});
mc.onSpeed((p) => {
  if (p.phase === 'ping') {
    $('#dial-phase').textContent = 'Measuring ping';
    $('#dial-unit').textContent = 'ms';
    if (p.value != null) tweenNum($('#dial-num'), p.value, (v) => Math.round(v));
    $('#dial-arc').style.strokeDashoffset = String(251.3 * (1 - p.pct * 0.15));
  } else if (p.phase === 'download' || p.phase === 'upload') {
    $('#dial-phase').textContent = p.phase === 'download' ? '↓ Download' : '↑ Upload';
    $('#dial-unit').textContent = 'Mbps';
    setDial(p.mbps || 0);
  } else if (p.phase === 'done') {
    showResult(p.result);
  }
});

// ---------------- apps ----------------
let appsTimer = null, appsData = null;
const killArm = new Map();
function startAppsPolling() { if (appsTimer) return; loadApps(); appsTimer = setInterval(loadApps, 3000); }
function stopAppsPolling() { clearInterval(appsTimer); appsTimer = null; }
async function loadApps() {
  if (killArm.size) return; // do not re-render while a kill is being confirmed
  appsData = await mc.listProcs();
  renderApps();
}
$('#app-filter').addEventListener('input', renderApps);
function renderApps() {
  if (!appsData || !state.stats) return;
  const f = $('#app-filter').value.trim().toLowerCase();
  const total = state.stats.mem.total;
  const match = (g) => !f || g.name.toLowerCase().includes(f) || (g.title || '').toLowerCase().includes(f);
  const apps = appsData.apps.filter(match), bg = appsData.background.filter(match);
  const maxMem = Math.max(1, ...appsData.apps.map((g) => g.mem), ...appsData.background.map((g) => g.mem));
  const row = (g) => {
    const label = g.name.replace(/\.exe$/i, '');
    return `<div class="proc" data-name="${esc(g.name)}">
      <div class="ic" style="--h:${hueOf(g.name)}">${esc(label[0]?.toUpperCase() || '?')}</div>
      <div class="nm"><b>${esc(label)}</b><small>${esc(g.title || (g.count > 1 ? `${g.count} processes` : `PID ${g.pids[0]}`))}${g.title && g.count > 1 ? ` · ${g.count} processes` : ''}</small></div>
      <div class="bar"><i style="width:${((g.mem / maxMem) * 100).toFixed(1)}%"></i></div>
      <div class="mem">${fmtBytes(g.mem)}</div>
      <button class="kill" ${g.protected ? 'disabled title="Protected system process"' : 'title="End task"'} data-kill="${esc(g.name)}">✕</button>
    </div>`;
  };
  $('#app-list').innerHTML =
    `<div class="sec">Apps · ${apps.length}</div>${apps.map(row).join('')}` +
    `<div class="sec">Background · ${bg.length}</div>${bg.map(row).join('')}`;
  // memory summary bar: top 5 apps + rest
  const top = [...appsData.apps, ...appsData.background].sort((a, b) => b.mem - a.mem).slice(0, 5);
  const used = state.stats.mem.used;
  const colors = ['#3ef3ff', '#9b7bff', '#ff4fd8', '#44ffa8', '#ffb547'];
  let rest = used;
  let html = top.map((g, i) => { rest -= g.mem; return `<i title="${esc(g.name)} ${fmtBytes(g.mem)}" style="width:${(g.mem / total) * 100}%;background:${colors[i]}"></i>`; }).join('');
  html += `<i style="width:${(Math.max(0, rest) / total) * 100}%;background:rgba(255,255,255,.18)"></i>`;
  $('#mem-bar').innerHTML = html;
  $('#mem-text').textContent = `${fmtBytes(used)} / ${fmtBytes(total)} · ${appsData.total} processes`;
}
$('#app-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-kill]');
  if (!b || b.disabled) return;
  const name = b.dataset.kill;
  if (!b.classList.contains('confirm')) {
    b.classList.add('confirm'); b.textContent = 'END?';
    killArm.set(name, setTimeout(() => { killArm.delete(name); b.classList.remove('confirm'); b.textContent = '✕'; }, 3000));
    return;
  }
  clearTimeout(killArm.get(name)); killArm.delete(name);
  const g = [...appsData.apps, ...appsData.background].find((x) => x.name === name);
  if (!g) return;
  // a refusal or failure must still reach the user (it used to vanish silently)
  let r;
  try { r = await mc.killProcs(g.pids); } catch (e) { r = { ok: false, message: e.message || String(e) }; }
  toast(r.ok ? `Ended ${name.replace(/\.exe$/i, '')}` : `Could not end ${name}: ${r.message.split('\n')[0]}`);
  loadApps();
});

// ---------------- cleaner ----------------
const cleanerState = { items: [], selected: new Set(), busy: false, scanned: false, freed: {} };
const DEFAULT_ON = new Set(['usertemp', 'chrome', 'edge', 'brave', 'firefox', 'shader', 'inet', 'crash', 'thumbs']);
async function scanCache() {
  cleanerState.busy = true;
  $('#cl-scan').disabled = true; $('#cl-clean').disabled = true;
  $('#cl-list').innerHTML = '<div class="scanning">SCANNING<b id="cl-now">...</b></div>';
  try {
    cleanerState.items = await mc.scanCache();
    cleanerState.scanned = true;
    if (!cleanerState.selected.size) for (const i of cleanerState.items) if (DEFAULT_ON.has(i.id) && i.size > 0) cleanerState.selected.add(i.id);
    renderCleaner();
  } finally {
    cleanerState.busy = false;
    $('#cl-scan').disabled = false; $('#cl-scan').textContent = 'Rescan';
    updateCleanTotals();
  }
}
mc.onCleaner((p) => { const n = $('#cl-now'); if (n) n.textContent = p.name; $$('.citem').forEach((c) => c.classList.toggle('busy', c.dataset.id === p.id && cleanerState.busy)); });
function renderCleaner() {
  const max = Math.max(1, ...cleanerState.items.map((i) => i.size));
  $('#cl-list').innerHTML = cleanerState.items.map((i) => `
    <div class="citem ${cleanerState.selected.has(i.id) ? 'on' : ''}" data-id="${i.id}">
      <i class="ck"></i>
      <div><b>${esc(i.name)}</b>${i.admin ? '<span class="tag">ADMIN</span>' : ''}${i.running ? '<span class="tag">BROWSER OPEN</span>' : ''}<small>${esc(i.desc)} · ${i.files.toLocaleString()} ${i.id === 'recycle' ? 'items' : 'files'}</small></div>
      <div class="bar"><i data-w="${((i.size / max) * 100).toFixed(1)}"></i></div>
      <div class="sz ${cleanerState.freed[i.id] ? 'freed' : ''}">${cleanerState.freed[i.id] ? `-${fmtBytes(cleanerState.freed[i.id])}` : fmtBytes(i.size)}</div>
    </div>`).join('');
  requestAnimationFrame(() => $$('#cl-list .bar i').forEach((b) => { b.style.width = `${b.dataset.w}%`; }));
  updateCleanTotals();
}
function selectedBytes() { return cleanerState.items.filter((i) => cleanerState.selected.has(i.id)).reduce((a, i) => a + i.size, 0); }
function updateCleanTotals() {
  if (!cleanerState.scanned) return;
  const all = cleanerState.items.reduce((a, i) => a + i.size, 0);
  $('#cl-total').textContent = `${fmtBytes(all)} reclaimable`;
  $('#cl-sub').textContent = `${fmtBytes(selectedBytes())} selected in ${cleanerState.selected.size} locations · in-use files are skipped`;
  $('#cl-clean').disabled = cleanerState.busy || !cleanerState.selected.size;
}
$('#cl-list').addEventListener('click', (e) => {
  const it = e.target.closest('.citem');
  if (!it || cleanerState.busy) return;
  const id = it.dataset.id;
  if (cleanerState.selected.has(id)) cleanerState.selected.delete(id); else cleanerState.selected.add(id);
  it.classList.toggle('on');
  updateCleanTotals();
});
$('#cl-scan').addEventListener('click', () => { cleanerState.freed = {}; scanCache(); });
$('#cl-clean').addEventListener('click', () => {
  const sel = cleanerState.items.filter((i) => cleanerState.selected.has(i.id));
  $('#cf-title').textContent = `Delete ${fmtBytes(selectedBytes())}?`;
  $('#cf-text').innerHTML = `This permanently deletes files from: <br><b style="color:var(--text);font-size:12px">${sel.map((i) => esc(i.name)).join(', ')}</b>.<br>They do not go to the Recycle Bin and cannot be restored. Caches rebuild themselves; open browsers keep their in-use files.`;
  $('#cl-confirm').classList.add('show');
  setInteractive(true);
});
function closeConfirm() { $('#cl-confirm').classList.remove('show'); }
$('#cf-cancel').addEventListener('click', closeConfirm);
$('#cf-ok').addEventListener('click', async () => {
  closeConfirm();
  const ids = [...cleanerState.selected];
  cleanerState.busy = true; updateCleanTotals();
  $('#cl-scan').disabled = true; $('#cl-clean').textContent = 'Cleaning...';
  try {
    const res = await mc.cleanCache(ids);
    let freed = 0;
    for (const r of res) { cleanerState.freed[r.id] = r.freed; freed += r.freed; const it = cleanerState.items.find((i) => i.id === r.id); if (it) it.size = r.left; }
    cleanerState.selected.clear();
    renderCleaner();
    toast(`Freed ${fmtBytes(freed)}`);
    say(`Cleaned up ${fmtBytes(freed)}. Nice and tidy.`, null, 4000);
  } catch (e) {
    toast(`Cleaning failed: ${e.message || e}`);
  } finally {
    cleanerState.busy = false;
    $('#cl-scan').disabled = false; $('#cl-clean').textContent = 'Clean selected';
    $$('.citem').forEach((c) => c.classList.remove('busy'));
    updateCleanTotals();
  }
});

// ---------------- Extreme mode glow line (Windows) ----------------
// A 5 px window on the taskbar's top edge, opened from this page so it shares this renderer process.
// It only animates on events: growing in when enabled, a light sweep when the pointer reaches the
// taskbar, and shrinking away when disabled. While idle it draws nothing.
const EDGE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; }
#e { position: absolute; left: 0; right: 0; top: 1px; height: 2px; border-radius: 2px;
  background: linear-gradient(90deg, transparent, rgba(62,243,255,.9) 22%, rgba(155,123,255,.9) 50%, rgba(62,243,255,.9) 78%, transparent);
  box-shadow: 0 0 6px rgba(62,243,255,.55); opacity: .5; transform: scaleX(0);
  transition: transform .9s cubic-bezier(.2,1.12,.32,1), opacity .45s ease; }
#e.in { transform: scaleX(1); }
#e.hot { opacity: 1; }
#e::after { content: ''; position: absolute; top: -1px; bottom: -1px; left: -220px; width: 200px; opacity: 0;
  background: linear-gradient(90deg, transparent, rgba(255,255,255,.95), transparent); }
#e.hot::after { animation: sweep 1.15s cubic-bezier(.45,0,.2,1) 1; }
@keyframes sweep { 0% { transform: translateX(0); opacity: 1; } 100% { transform: translateX(calc(100vw + 440px)); opacity: 0; } }
</style></head><body><i id="e"></i></body></html>`;
const edge = {
  w: null,
  el() { try { return this.w && !this.w.closed ? this.w.document.getElementById('e') : null; } catch { return null; } },
  sync(on) {
    if (on && !this.el()) {
      this.w = window.open('about:blank', 'mc-edge');
      if (!this.w) return;
      this.w.document.open(); this.w.document.write(EDGE_HTML); this.w.document.close();
      setTimeout(() => this.el()?.classList.add('in'), 120);
    } else if (!on && this.w) {
      const w = this.w; this.w = null;
      try { w.document.getElementById('e').classList.remove('in'); } catch {}
      setTimeout(() => { try { w.close(); } catch {} }, 700);
    }
  },
  hot(v) { this.el()?.classList.toggle('hot', !!v); },
};
mc.onEdgeHot((v) => edge.hot(v));

// ---------------- settings ----------------
function applySettings(s) {
  state.settings = s;
  document.body.classList.toggle('pet-only', !!s.hideSidesUntilHover);
  document.body.classList.toggle('is-win', s.platform === 'win32');
  edge.sync(s.platform === 'win32' && !!s.extremeMode);
  $$('[data-set]').forEach((el) => { if (el.type === 'checkbox') el.checked = !!s[el.dataset.set]; else el.value = s[el.dataset.set]; });
  $('#chat-mode').value = s.chatMode || 'auto';
  applyAi();
  renderLimits();
  renderHistory();
  if (s.speedHistory?.[0]) showResult(s.speedHistory[0]);
  if (typeof power !== 'undefined') power.fill();
  document.body.classList.toggle('has-typing', s.platform === 'win32' && !!mc.onTyping);
  $('#set-health-desc').textContent = state.provider
    ? "At startup and when the PC is under strain (CPU pinned, RAM full, hot GPU, disk full), a small model (Haiku, or Codex's smallest) takes a quick look and suggests a fix. Fix it hands the job to the top model (Opus / Codex at high effort) in your permission mode."
    : 'At startup and when the PC is under strain (CPU pinned, RAM full, hot GPU, disk full), pop up a warning and log it. Connect Claude Code or Codex for AI checks and one-click fixes.';
  if (typeof health !== 'undefined') health.render();
}
$$('[data-set]').forEach((el) => el.addEventListener('change', async () => {
  const v = el.type === 'checkbox' ? el.checked : el.value;
  applySettings(await mc.setSetting(el.dataset.set, v));
}));
$('#chat-mode').addEventListener('change', async (e) => applySettings(await mc.setSetting('chatMode', e.target.value)));
$('#btn-quit').addEventListener('click', () => mc.quit());
mc.onSettings(applySettings);

// ---------------- Claude chat ----------------
const chat = { cur: null, seg: null, segText: '', tools: new Map(), streamed: false, renderPending: false };
function md(text) {
  const parts = text.split(/```(?:[\w+-]*)\n?/);
  return parts.map((p, i) => {
    if (i % 2) return `<pre><code>${esc(p.replace(/\n$/, ''))}</code></pre>`;
    let h = esc(p)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    h = h.split(/\n{2,}/).map((block) => {
      const lines = block.split('\n');
      if (lines.every((l) => /^\s*([-*]|\d+\.)\s+/.test(l) || !l.trim())) return `<ul>${lines.filter((l) => l.trim()).map((l) => `<li>${l.replace(/^\s*([-*]|\d+\.)\s+/, '')}</li>`).join('')}</ul>`;
      return `<p>${lines.join('<br>')}</p>`;
    }).join('');
    return h;
  }).join('');
}
function scrollChat() { const m = $('#msgs'); m.scrollTop = m.scrollHeight; }
function addMsg(cls, html) {
  $('#chat-empty')?.remove();
  const d = document.createElement('div');
  d.className = `msg ${cls}`;
  d.innerHTML = html;
  $('#msgs').appendChild(d);
  scrollChat();
  return d;
}
function newSeg() {
  if (chat.seg && !chat.segText.trim()) return;
  chat.seg = document.createElement('div');
  chat.seg.className = 'seg';
  chat.segText = '';
  chat.cur.appendChild(chat.seg);
}
function renderSeg() {
  chat.renderPending = false;
  if (chat.seg) chat.seg.innerHTML = md(chat.segText);
  scrollChat();
}
function setBusy(b) {
  state.claudeBusy = b;
  $('#chat-send').classList.toggle('stop', b);
  $('#chat-send').title = b ? 'Stop' : 'Send (Enter)';
  pet.refresh();
}
function sendChat(text) {
  text = text.trim();
  if (!text || state.claudeBusy) return;
  addMsg('user', esc(text));
  $('#chat-in').value = ''; autosize();
  chat.cur = addMsg('bot', '<div class="typing"><i></i><i></i><i></i></div>');
  chat.seg = null; chat.segText = ''; chat.streamed = false; chat.tools.clear();
  setBusy(true);
  mc.aiSend(state.provider, text, $('#chat-mode').value);
}
mc.onAi((e) => {
  const cur = chat.cur;
  if (e.kind === 'init') { $('#chat-model').textContent = e.model || 'PC control'; return; }
  if (!cur && e.kind !== 'end') return;
  const typing = cur?.querySelector('.typing');
  if (e.kind === 'segment') { if (chat.seg) newSeg(); }
  else if (e.kind === 'delta') {
    typing?.remove();
    if (!chat.seg) newSeg();
    chat.segText += e.text; chat.streamed = true;
    if (!chat.renderPending) { chat.renderPending = true; requestAnimationFrame(renderSeg); }
  } else if (e.kind === 'tool') {
    typing?.remove();
    const t = document.createElement('div');
    t.className = 'tool';
    t.innerHTML = `<i></i><b>${esc(e.name)}</b><span>${esc(e.detail)}</span>`;
    t.title = e.detail;
    cur.appendChild(t);
    chat.tools.set(e.id, t);
    chat.seg = null;
    scrollChat();
  } else if (e.kind === 'tool_result') {
    const t = chat.tools.get(e.id);
    if (t) t.classList.add(e.error ? 'fail' : 'done');
  } else if (e.kind === 'result') {
    typing?.remove();
    if (!chat.streamed && e.text) { newSeg(); chat.segText = e.text; renderSeg(); }
    if (e.denied?.length) {
      const d = document.createElement('div');
      d.className = 'denied';
      d.innerHTML = `Blocked by the "${esc($('#chat-mode').value)}" permission mode:<br>${e.denied.map(esc).join('<br>')}`;
      cur.appendChild(d);
    }
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = [e.ms ? `${(e.ms / 1000).toFixed(1)}s` : '', e.cost ? `$${e.cost.toFixed(3)}` : ''].filter(Boolean).join(' · ');
    cur.appendChild(meta);
    $$('.tool:not(.done):not(.fail)', cur).forEach((t) => t.classList.add('done'));
    if (state.mode !== 'chat') say(`${e.provider === 'codex' ? 'Codex' : 'Claude'}: ${(e.text || 'done').replace(/\s+/g, ' ').slice(0, 90)}${(e.text || '').length > 90 ? '...' : ''}`, null, 6000);
    scrollChat();
  } else if (e.kind === 'error') {
    typing?.remove();
    addMsg('err', esc(e.text));
  } else if (e.kind === 'end') {
    cur?.querySelector('.typing')?.remove();
    chat.cur = null;
    setBusy(false);
  }
});
function autosize() { const t = $('#chat-in'); t.style.height = 'auto'; t.style.height = `${Math.min(110, t.scrollHeight)}px`; }
$('#chat-in').addEventListener('input', autosize);
$('#chat-in').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat($('#chat-in').value); }
});
$('#chat-send').addEventListener('click', () => { if (state.claudeBusy) mc.aiStop(); else sendChat($('#chat-in').value); });
function newChat(text = 'New conversation. What should I do?') {
  mc.aiNew();
  $('#msgs').innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'empty'; empty.id = 'chat-empty';
  empty.innerHTML = `<p>${esc(text)}</p>`;
  $('#msgs').appendChild(empty);
  setBusy(false);
}
$('#chat-new').addEventListener('click', () => newChat());
// Switch between Claude Code and Codex (only shown when both are installed)
$('#chat-prov').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-prov]');
  if (!b || b.dataset.prov === state.provider) return;
  if (state.claudeBusy) { toast('Wait for the current reply to finish'); return; }
  applySettings(await mc.setSetting('chatProvider', b.dataset.prov));
  newChat(`Now chatting with ${b.dataset.prov === 'codex' ? 'Codex' : 'Claude Code'}. What should I do?`);
});

// Which AI CLIs exist decides what the widget shows: chat, provider switch, usage chip
function applyAi() {
  if (state.settings.platform === 'darwin') {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) if (node.parentElement.tagName !== 'SCRIPT') node.textContent = node.textContent.replace(/Windows settings/g,'System Settings').replace(/sign in to Windows/g,'sign in to your Mac').replace(/Switch Windows/g,'Switch macOS').replace(/PC control/g,'Mac control');
  }
  const ai = state.settings.ai || {};
  const list = ['claude', 'codex'].filter((p) => ai[p]);
  document.body.classList.toggle('no-ai', !list.length);
  document.body.classList.toggle('has-claude', !!ai.claude);
  document.body.classList.toggle('has-codex', !!ai.codex);
  // Offer the editor-bundled Codex only where one exists and no real CLI was found
  $('#set-codex-editor').style.display = state.settings.codexEditorAvailable && (!ai.codex || state.settings.codexFromEditor) ? '' : 'none';
  const pref = state.settings.chatProvider;
  const prev = state.provider;
  state.provider = list.includes(pref) ? pref : list[0] || null;
  $('#chat-prov').style.display = list.length > 1 ? '' : 'none';
  $$('#chat-prov button').forEach((b) => b.classList.toggle('on', b.dataset.prov === state.provider));
  const short = state.provider === 'codex' ? 'Codex' : 'Claude';
  $('#chat-name').textContent = state.provider === 'codex' ? 'Codex' : 'Claude Code';
  $('#q-ask').textContent = `Ask ${short}`;
  $$('.ai-name').forEach((n) => { n.textContent = short; });
  $('#chat').classList.toggle('codex', state.provider === 'codex');
  if (prev !== state.provider) $('#chat-model').textContent = 'PC control';
  if (!list.length && state.mode === 'chat') setMode('collapsed');
}
$('.sugs').addEventListener('click', (e) => { if (e.target.tagName === 'BUTTON') sendChat(e.target.textContent); });

// ---------------- system controls (Controls tab) ----------------
const ICONS = {
  speaker: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  headphones: '<svg viewBox="0 0 24 24"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3.5" y="14" width="4" height="6.5" rx="1.5"/><rect x="16.5" y="14" width="4" height="6.5" rx="1.5"/></svg>',
  phone: '<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',
  keyboard: '<svg viewBox="0 0 24 24"><rect x="2.5" y="6.5" width="19" height="11" rx="2"/><path d="M6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M7.5 14h9"/></svg>',
  bt: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10-5 4.5V2.5L17 7 7 17"/></svg>',
  wifi: '<svg viewBox="0 0 24 24"><path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.6 16a5 5 0 0 1 6.8 0M12 19.2h.01"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>',
};
const shortName = (n) => (n || '').replace(/\s*\(.*\)\s*$/, '') || n || 'Device';
const SETTINGS_FOR = { wifi: 'wifi', bt: 'bluetooth', out: 'sound', in: 'sound' };

const controls = {
  active: false, timers: [], st: null, bt: null, wifi: null, mons: [], plans: [],
  inflight: false, dragging: null, drawer: null, drawerSig: '', hold: 0,

  start() {
    if (this.active) return;
    this.active = true;
    this.refresh(); this.refreshBt(); this.refreshWifi(); this.refreshBrightness(); this.refreshPlans();
    this.timers = [
      setInterval(() => this.refresh(), 1500),
      setInterval(() => this.refreshBt(), 8000),
      setInterval(() => this.refreshWifi(), 10000),
      setInterval(() => this.refreshBrightness(), 30000),
    ];
    requestAnimationFrame(() => this.measure());
  },
  stop() { this.active = false; this.timers.forEach(clearInterval); this.timers = []; },

  async refresh() {
    if (this.inflight || Date.now() < this.hold) return;
    this.inflight = true;
    try { this.st = await mc.sys('state'); this.render(); } catch (e) { this.fail(e); } finally { this.inflight = false; }
  },
  async refreshBt() { try { this.bt = (await mc.sys('bt')).devices || []; this.render(); } catch {} },
  async refreshWifi() { try { this.wifi = await mc.wifi(); this.render(); } catch {} },
  async refreshBrightness() { try { this.mons = (await mc.sys('brightness')).monitors || []; this.renderBrightness(); } catch { this.mons = []; this.renderBrightness(); } },
  async refreshPlans() { try { this.plans = await mc.powerPlans(); this.renderPlans(); } catch {} },
  fail(e) { const s = $('#t-sound small'); if (s && !this.st) s.textContent = 'Unavailable'; console.warn(e); },

  out() { const l = this.st?.audio?.out || []; return l.find((d) => d.isDefault) || l[0]; },
  inp() { const l = this.st?.audio?.in || []; return l.find((d) => d.isDefault) || l[0]; },
  radio(kind) { return (this.st?.radios || []).find((r) => r.kind === kind); },

  tile(id, on, sub, extra = {}) {
    const t = $(id);
    t.classList.toggle('on', !!on);
    for (const [k, v] of Object.entries(extra)) t.classList.toggle(k, !!v);
    t.querySelector('small').textContent = sub;
  },

  render() {
    const st = this.st;
    if (!st) return;
    // Sound + volume
    const o = this.out();
    if (o) {
      this.tile('#t-sound', !o.muted, o.muted ? 'Muted' : `${o.volume}% · ${shortName(o.name)}`, { muted: o.muted });
      this.setRange('vol', o.volume / 100, o.muted);
      $('#sl-vol .sl-name span').textContent = shortName(o.name);
      $('#sl-vol .sl-v').textContent = o.muted ? 'Muted' : `${o.volume}%`;
    } else this.tile('#t-sound', false, 'No output device');
    // Mic
    const i = this.inp();
    if (i) {
      this.tile('#t-mic', !i.muted, i.muted ? 'Muted' : `On · ${i.volume}%`, { muted: i.muted });
      this.setRange('mic', i.volume / 100, i.muted);
      $('#sl-mic .sl-name span').textContent = shortName(i.name);
      $('#sl-mic .sl-v').textContent = i.muted ? 'Muted' : `${i.volume}%`;
    } else this.tile('#t-mic', false, 'No microphone');
    // Radios
    const wifi = this.radio('WiFi'), bt = this.radio('Bluetooth');
    const wifiOn = wifi?.state === 'On';
    const ssid = this.wifi?.current?.state === 'connected' ? this.wifi.current.ssid : null;
    this.tile('#t-wifi', wifiOn, !wifi ? 'No adapter' : wifiOn ? (ssid || 'Not connected') : 'Off');
    const btOn = bt?.state === 'On';
    const conn = (this.bt || []).filter((d) => d.connected).length;
    this.tile('#t-bt', btOn, !bt ? 'No adapter' : btOn ? (conn ? `${conn} connected` : 'On') : 'Off');
    // Theme
    this.tile('#t-dark', st.dark, st.dark ? 'On' : 'Off');
    // Wired network
    const a = state.stats?.net?.adapter;
    const online = state.latency?.status === 'online';
    if (a && !a.wifi) this.tile('#t-net', online, `${a.linkBps >= 1e9 ? `${(a.linkBps / 1e9).toFixed(0)} Gbps` : `${a.linkBps ? Math.round(a.linkBps / 1e6) + ' Mbps' : a.name}`} · ${online ? 'Online' : state.latency?.status || '--'}`);
    else this.tile('#t-net', false, 'Not connected');
    // Media
    const m = st.media, card = $('#media');
    card.classList.toggle('none', !m);
    card.classList.toggle('playing', m?.status === 'Playing');
    $('#m-title').textContent = m?.title || (m ? 'Unknown title' : 'Nothing playing');
    const appName = m ? (m.app || '').replace(/\.exe$/i, '').split('!')[0].split('.').pop() : '';
    $('#m-artist').textContent = m ? (m.artist || appName || 'Unknown artist') : 'Play something in any app';
    $('#m-app').textContent = appName;
    if (this.drawer) this.renderDrawer();
  },

  // ---- sliders ----
  measure() { $$('.page[data-page="controls"] .range').forEach((r) => r.style.setProperty('--w', `${r.clientWidth}px`)); },
  setRange(key, v, off) {
    if (this.dragging === key) return;
    const r = $(`.range[data-range="${key}"]`);
    if (!r) return;
    r.style.setProperty('--v', Math.max(0, Math.min(1, v)).toFixed(3));
    r.classList.toggle('off', !!off);
  },
  sendRange: (() => {
    let timer = null, last = 0;
    return function (key, v, final) {
      const go = () => { last = Date.now(); controls.applyRange(key, v); };
      clearTimeout(timer);
      if (final || Date.now() - last > (key.startsWith('b') ? 250 : 60)) go(); else timer = setTimeout(go, 80);
    };
  })(),
  async applyRange(key, v) {
    this.hold = Date.now() + 600; // don't let a poll snap the slider back mid-drag
    const pct = Math.round(v * 100);
    try {
      if (key === 'vol' && this.out()) { await mc.sys('setVolume', { id: this.out().id, value: pct }); this.out().volume = pct; this.out().muted = false; }
      else if (key === 'mic' && this.inp()) { await mc.sys('setVolume', { id: this.inp().id, value: pct }); this.inp().volume = pct; this.inp().muted = false; }
      else if (key.startsWith('b')) {
        const m = this.mons.find((x) => `b${x.index}` === key);
        if (m) { const val = Math.round(m.min + v * (m.max - m.min)); await mc.sys('setBrightness', { index: m.index, value: val }); m.cur = val; }
      }
    } catch (e) { toast(`Could not change it: ${e.message}`); }
    if (!key.startsWith('b')) this.render();
  },

  renderBrightness() {
    const box = $('#sl-bright');
    if (!this.mons.length) { box.innerHTML = '<div class="sl"><div class="sl-h"><span class="sl-name"><em>Brightness</em></span></div><div class="sl-empty">This display does not expose brightness control. Use its buttons or Display settings.</div></div>'; return; }
    box.innerHTML = this.mons.map((m, n) => {
      const pct = m.max > m.min ? (m.cur - m.min) / (m.max - m.min) : 0;
      return `<div class="sl"><div class="sl-h"><span class="sl-name"><em>Brightness</em><span>${esc(this.mons.length > 1 ? `Display ${n + 1}` : shortName(m.name))}</span></span><b class="sl-v">${Math.round(pct * 100)}%</b></div>
        <div class="range bright" data-range="b${m.index}" style="--v:${pct.toFixed(3)}"><i class="fill"></i><i class="knob"></i></div></div>`;
    }).join('');
    this.measure();
  },

  renderPlans() {
    const seg = $('#plans');
    if (!this.plans.length) { seg.innerHTML = '<button disabled>No power plans found</button>'; return; }
    seg.innerHTML = `<i class="seg-ink"></i>${this.plans.map((p) => `<button data-plan="${p.guid}" class="${p.active ? 'on' : ''}" title="${esc(p.name)}">${esc(p.name)}</button>`).join('')}`;
    $('#plan-name').textContent = this.plans.find((p) => p.active)?.name || '--';
    requestAnimationFrame(() => {
      const on = seg.querySelector('button.on'), ink = seg.querySelector('.seg-ink');
      if (on && ink) { ink.style.width = `${on.offsetWidth}px`; ink.style.transform = `translateX(${on.offsetLeft - 3}px)`; }
    });
  },

  // ---- drawer (device / network pickers) ----
  openDrawer(kind) {
    this.drawer = kind; this.drawerSig = '';
    $('#dr-title').textContent = { wifi: 'Wi-Fi networks', bt: 'Bluetooth devices', out: 'Output device', in: 'Input device' }[kind];
    this.renderDrawer();
    $('#drawer').classList.add('open');
    if (kind === 'bt') this.refreshBt();
    if (kind === 'wifi') this.refreshWifi();
  },
  closeDrawer() { this.drawer = null; $('#drawer').classList.remove('open'); },
  renderDrawer() {
    const k = this.drawer;
    let html = '';
    if (k === 'out' || k === 'in') {
      const list = (k === 'out' ? this.st?.audio?.out : this.st?.audio?.in) || [];
      html = list.map((d, n) => `<div class="dev ${d.isDefault ? 'sel' : ''}" data-dev="${esc(d.id)}" style="animation-delay:${n * 40}ms">
          <i class="d-ico">${k === 'out' ? (/head|ear|bud|pods/i.test(d.name) ? ICONS.headphones : ICONS.speaker) : ICONS.mic}</i>
          <div class="d-txt"><b>${esc(shortName(d.name))}</b><small>${esc((d.name.match(/\((.*)\)$/) || [])[1] || '')}${d.muted ? ' · muted' : ` · ${d.volume}%`}</small></div><i class="radio"></i></div>`).join('') || '<div class="dr-empty">No devices found</div>';
    } else if (k === 'bt') {
      const r = this.radio('Bluetooth');
      if (r && r.state !== 'On') html += '<div class="dr-note">Bluetooth is off.<button data-act="bt-on">Turn on</button></div>';
      html += (this.bt || []).map((d, n) => `<div class="dev ${d.connected ? 'conn' : ''}" style="animation-delay:${n * 40}ms">
          <i class="d-ico">${d.kind === 'AudioVideo' ? ICONS.headphones : d.kind === 'Phone' ? ICONS.phone : d.kind === 'Peripheral' ? ICONS.keyboard : ICONS.bt}</i>
          <div class="d-txt"><b>${esc(d.name)}</b><small>${d.connected ? 'Connected' : 'Paired'}</small></div></div>`).join('');
      if (this.bt && !this.bt.length) html += '<div class="dr-empty">No paired devices</div>';
      if (!this.bt) html += '<div class="dr-empty">Looking for devices...</div>';
      html += '<div class="dr-note" style="color:var(--dim);background:none;border-color:var(--line)">Use system settings to connect or pair Bluetooth devices.<button data-act="bt-settings">Connect or add a device</button></div>';
    } else if (k === 'wifi') {
      const w = this.wifi, r = this.radio('WiFi');
      if (!w || !w.available) html = '<div class="dr-empty">No Wi-Fi adapter found</div>';
      else if (r && r.state !== 'On') html = '<div class="dr-note">Wi-Fi is off.<button data-act="wifi-on">Turn on</button></div>';
      else {
        if (w.current?.state === 'connected') html += `<div class="dev conn"><i class="d-ico">${ICONS.wifi}</i><div class="d-txt"><b>${esc(w.current.ssid)}</b><small>Connected · ${w.current.signal}%</small></div><button class="d-act" data-act="wifi-off">Disconnect</button></div>`;
        if (w.needsLocation) html += `<div class="dr-note">Location permission is required to list Wi-Fi networks.${state.settings.platform === 'darwin' ? '<button data-act="location-request">Grant Wi-Fi access</button>' : ''}<button data-act="location">Open location settings</button></div>`;
        html += (w.networks || []).filter((n) => n.ssid !== w.current?.ssid).map((n, i) => {
          const bars = Math.ceil(n.signal / 25);
          return `<div class="dev" style="animation-delay:${i * 40}ms"><i class="d-ico">${ICONS.wifi}</i><div class="d-txt"><b>${esc(n.ssid)}</b><small>${n.secure ? 'Secured' : 'Open'}${n.known ? ' · Saved' : ''}</small></div>
            <span class="bars">${[1, 2, 3, 4].map((b) => `<i class="${b <= bars ? 'on' : ''}"></i>`).join('')}</span>
            <button class="d-act" data-act="${n.known ? 'wifi-connect' : 'wifi-settings'}" data-ssid="${esc(n.ssid)}">${n.known ? 'Connect' : 'Set up'}</button></div>`;
        }).join('');
        if (!w.needsLocation && !(w.networks || []).length) html += '<div class="dr-empty">No networks in range</div>';
      }
    }
    if (html === this.drawerSig) return; // unchanged: keep DOM (and its animations) as is
    this.drawerSig = html;
    $('#dr-body').innerHTML = html;
  },

  // ---- actions ----
  async toggle(kind) {
    const t = $(`[data-toggle="${kind}"]`);
    t.classList.add('busy');
    this.hold = Date.now() + 800;
    try {
      if (kind === 'wifi') { const r = this.radio('WiFi'); if (!r) throw new Error('No Wi-Fi adapter'); const on = r.state !== 'On'; await mc.sys('setRadio', { kind: 'WiFi', on }); r.state = on ? 'On' : 'Off'; }
      if (kind === 'bt') { const r = this.radio('Bluetooth'); if (!r) throw new Error('No Bluetooth adapter'); const on = r.state !== 'On'; await mc.sys('setRadio', { kind: 'Bluetooth', on }); r.state = on ? 'On' : 'Off'; }
      if (kind === 'sound') { const o = this.out(); await mc.sys('setMute', { id: o.id, muted: !o.muted }); o.muted = !o.muted; }
      if (kind === 'mic') { const i = this.inp(); await mc.sys('setMute', { id: i.id, muted: !i.muted }); i.muted = !i.muted; }
      if (kind === 'dark') { await mc.sys('setDark', { dark: !this.st.dark }); this.st.dark = !this.st.dark; }
      this.render();
    } catch (e) { toast(e.message); }
    t.classList.remove('busy');
  },
};

// Media visualiser bars, each with its own rhythm
$('#viz').innerHTML = Array.from({ length: 30 }, (_, i) => {
  const hi = (0.35 + Math.abs(Math.sin(i * 1.7)) * 0.6).toFixed(2);
  return `<i style="--d:${(0.45 + ((i * 37) % 50) / 100).toFixed(2)}s;--dl:-${((i * 13) % 10) / 10}s;--hi:${hi};--lo:${(0.06 + ((i * 7) % 5) / 40).toFixed(2)}"></i>`;
}).join('');
document.addEventListener('click', (e) => { const b = e.target.closest('[data-settings]'); if (b) mc.openSettings(b.dataset.settings); });

// Tiles: click toggles, chevron opens the picker
$('.tiles').addEventListener('click', (e) => {
  const chev = e.target.closest('[data-drawer]');
  if (chev) { e.stopPropagation(); controls.openDrawer(chev.dataset.drawer); return; }
  const t = e.target.closest('.tile');
  if (!t) return;
  if (t.dataset.openSettings) mc.openSettings(t.dataset.openSettings);
  else if (t.dataset.toggle && controls.st) controls.toggle(t.dataset.toggle);
});
$('.sliders').addEventListener('click', (e) => { const n = e.target.closest('.sl-name[data-drawer]'); if (n) controls.openDrawer(n.dataset.drawer); });
$('#dr-back').addEventListener('click', () => controls.closeDrawer());
$('#dr-settings').addEventListener('click', () => mc.openSettings(SETTINGS_FOR[controls.drawer] || 'devices'));
$('#dr-body').addEventListener('click', async (e) => {
  const dev = e.target.closest('[data-dev]');
  if (dev && !e.target.closest('button')) {
    const list = controls.drawer === 'out' ? controls.st.audio.out : controls.st.audio.in;
    list.forEach((d) => { d.isDefault = d.id === dev.dataset.dev; });
    controls.renderDrawer(); controls.render();
    try { await mc.sys('setDefault', { id: dev.dataset.dev }); toast(`Switched to ${shortName(list.find((d) => d.isDefault).name)}`); } catch (err) { toast(err.message); }
    controls.refresh();
    return;
  }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'bt-on') controls.toggle('bt');
  if (act === 'wifi-on') controls.toggle('wifi');
  if (act === 'bt-settings') mc.openSettings('bluetooth');
  if (act === 'wifi-settings') mc.openSettings('wifi');
  if (act === 'location-request') { try { const r = await mc.sys('requestLocation'); toast(r.ok ? 'Wi-Fi access granted' : 'Allow Mission Control Helper in Location settings'); controls.refreshWifi(); } catch (e) { toast(e.message); } }
  if (act === 'location') mc.openSettings('location');
  if (act === 'wifi-off') { await mc.wifiDisconnect(); toast('Disconnected'); controls.refreshWifi(); }
  if (act === 'wifi-connect') {
    b.textContent = 'Connecting...';
    const r = await mc.wifiConnect(b.dataset.ssid);
    toast(r.ok ? `Connecting to ${b.dataset.ssid}` : `Could not connect: ${r.message}`);
    setTimeout(() => controls.refreshWifi(), 3000);
  }
});

// Sliders: drag, click or scroll
document.addEventListener('pointerdown', (e) => {
  const r = e.target.closest('.page[data-page="controls"] .range');
  if (!r) return;
  r.setPointerCapture(e.pointerId);
  const key = r.dataset.range;
  controls.dragging = key;
  r.classList.add('drag');
  const set = (ev, final) => {
    const rect = r.getBoundingClientRect();
    const v = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    r.style.setProperty('--v', v.toFixed(3));
    const lbl = r.parentElement.querySelector('.sl-v');
    if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
    controls.sendRange(key, v, final);
  };
  set(e, false);
  const move = (ev) => set(ev, false);
  const up = (ev) => {
    set(ev, true);
    r.classList.remove('drag');
    controls.dragging = null;
    r.removeEventListener('pointermove', move);
    r.removeEventListener('pointerup', up);
  };
  r.addEventListener('pointermove', move);
  r.addEventListener('pointerup', up);
});
document.addEventListener('wheel', (e) => {
  const r = e.target.closest('.page[data-page="controls"] .range');
  if (!r) return;
  e.preventDefault();
  const v = Math.max(0, Math.min(1, parseFloat(r.style.getPropertyValue('--v') || '0') + (e.deltaY < 0 ? 0.02 : -0.02)));
  r.style.setProperty('--v', v.toFixed(3));
  const lbl = r.parentElement.querySelector('.sl-v');
  if (lbl) lbl.textContent = `${Math.round(v * 100)}%`;
  controls.sendRange(r.dataset.range, v, false);
}, { passive: false });

// Media
$('.m-ctl').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-media]');
  if (!b) return;
  try { await mc.sys('media', { action: b.dataset.media }); } catch (err) { toast(err.message); }
  setTimeout(() => controls.refresh(), 300);
});

// Power plans + actions
$('#plans').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-plan]');
  if (!b) return;
  if (b.classList.contains('on')) return;
  controls.plans.forEach((p) => { p.active = p.guid === b.dataset.plan; });
  controls.renderPlans();
  try { await mc.setPowerPlan(b.dataset.plan); } catch (e) { toast(e.message); }
  controls.refreshPlans();
});
const armTimers = {};
$('.pw-actions').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-power]');
  if (!b) return;
  const kind = b.dataset.power;
  if (kind === 'lock') { mc.sys('lock'); return; }
  // Sleep, restart and shut down need a second click within 3 s
  if (!b.classList.contains('arm')) {
    b.classList.add('arm');
    b.querySelector('span').textContent = 'Confirm?';
    armTimers[kind] = setTimeout(() => { b.classList.remove('arm'); b.querySelector('span').textContent = { sleep: 'Sleep', restart: 'Restart', shutdown: 'Shut down' }[kind]; }, 3000);
    return;
  }
  clearTimeout(armTimers[kind]);
  b.classList.remove('arm');
  b.querySelector('span').textContent = { sleep: 'Sleep', restart: 'Restart', shutdown: 'Shut down' }[kind];
  if (kind === 'sleep') mc.sys('sleep');
  else mc.session(kind);
});
window.addEventListener('resize', () => controls.measure());

// Scroll on the pet to change the volume, from anywhere
let wheelAcc = 0, wheelBusy = false;
$('#pet').addEventListener('wheel', async (e) => {
  e.preventDefault();
  wheelAcc += e.deltaY < 0 ? 2 : -2;
  if (wheelBusy) return;
  wheelBusy = true;
  try {
    while (wheelAcc) {
      const d = wheelAcc; wheelAcc = 0;
      const v = await mc.sys('stepVolume', { delta: d });
      toast(`Volume ${v}%`);
    }
  } catch (err) { toast(err.message); }
  wheelBusy = false;
}, { passive: false });

// ---------------- AI plan limits (Claude Code + Codex) ----------------
// limits = { claude: { windows: [{ label, pct, resetsAt }], at }, codex: { windows, plan, at } }
let limits = null, limShown = null;
const PROV_NAME = { claude: 'Claude Code', codex: 'Codex' };
const provList = () => ['claude', 'codex'].filter((p) => state.settings.ai?.[p]);
function fmtReset(ms) {
  const d = new Date(ms), now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `today ${time}`;
  if (ms - now > 6 * 86400000) return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}
function renderLimits() {
  const now = Date.now(), lines = [], provs = provList();
  for (const p of ['claude', 'codex']) {
    const row = $(`#c-lim .lim-row[data-p="${p}"]`);
    row.style.display = provs.includes(p) ? '' : 'none';
    const L = limits?.[p];
    const wins = (L?.windows?.length ? L.windows : [{ label: '5h' }, { label: '7d' }]).slice(0, 2);
    row.querySelector('.wins').innerHTML = wins.map((w) => {
      // A window whose reset time has passed is back to 0%
      const pct = w.pct == null ? null : w.resetsAt && w.resetsAt < now ? 0 : w.pct;
      const cls = pct >= 90 ? 'crit' : pct >= 75 ? 'warn' : '';
      return `<span class="w ${cls}"><small>${esc(w.label)}</small><b>${pct == null ? '--' : `${Math.round(pct)}%`}</b></span>`;
    }).join('');
    if (!provs.includes(p) || !L?.windows) continue;
    lines.push(`${PROV_NAME[p]}${L.plan ? ` (${L.plan} plan)` : ''}`);
    for (const w of L.windows) {
      const pct = w.resetsAt && w.resetsAt < now ? 0 : w.pct;
      lines.push(`   ${w.label}: ${Math.round(pct)}% used${w.resetsAt > now ? ` · resets ${fmtReset(w.resetsAt)}` : ''}`);
      if (pct >= 90 && w.resetsAt > now) say(`${PROV_NAME[p]} ${w.label} limit at ${Math.round(pct)}%. Resets ${fmtReset(w.resetsAt)}.`, `lim-${p}-${w.label}`, 6000, 30 * 60000);
    }
  }
  $('#c-lim').title = `AI usage\n${lines.join('\n') || 'No data yet'}\nClick to refresh`;
  if (!provs.includes(limShown)) showLimRow(provs[0], false);
}
function showLimRow(p, animate = true) {
  if (!p) return;
  const prev = limShown && $(`#c-lim .lim-row[data-p="${limShown}"]`);
  const next = $(`#c-lim .lim-row[data-p="${p}"]`);
  limShown = p;
  if (prev && prev !== next) {
    prev.classList.remove('show');
    if (animate) { prev.classList.add('out'); setTimeout(() => prev.classList.remove('out'), 600); }
  }
  next.classList.remove('out');
  next.classList.add('show');
}
// With both installed, the chip alternates between Claude and Codex every 6 s
setInterval(() => {
  const provs = provList();
  if (provs.length < 2 || document.hidden) return;
  showLimRow(provs[(provs.indexOf(limShown) + 1) % provs.length]);
}, 6000);
mc.onLimits((l) => { $('#c-lim').classList.remove('loading'); if (l) limits = l; renderLimits(); });
$('#c-lim').addEventListener('click', () => { $('#c-lim').classList.add('loading'); mc.refreshLimits(); setTimeout(() => $('#c-lim').classList.remove('loading'), 25000); });
setInterval(renderLimits, 60000);

// ---------------- power (shown when the backend provides mc.getPower) ----------------
// Live power draw and electricity cost: each part of the PC is measured where the hardware reports it and
// estimated otherwise, and wall energy is logged per day for actual and projected costs.
const thousands = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
function money(cur, v) {
  if (v >= 10000) return `${cur}${thousands(v)}`;
  if (v >= 100) return `${cur}${v.toFixed(0)}`;
  if (v >= 0.1 || v === 0) return `${cur}${v.toFixed(2)}`;
  return `${cur}${v.toFixed(3)}`;
}
function energy(wh) {
  if (wh >= 1e6) return `${(wh / 1e6).toFixed(2)} MWh`;
  if (wh >= 1000) return `${(wh / 1000).toFixed(2)} kWh`;
  return `${wh.toFixed(0)} Wh`;
}
const PW_SRC = { measured: ['MEASURED', 'var(--green)'], estimated: ['ESTIMATED', 'var(--amber)'], set: ['YOUR VALUE', 'var(--violet)'], included: ['IN CPU', 'var(--dim)'] };
const PW_KIND = { cpu: 'var(--cyan)', gpu: 'var(--green)', igpu: 'var(--dim)', ram: 'var(--violet)', charge: 'var(--green)', rest: '#6f8cff', psu: '#ff8a4d', monitor: 'var(--pink)' };
const power = {
  snap: null, hist: [], count: 0, lastPush: performance.now(), every: 1000, timer: null,
  start() {
    if (this.timer || !mc.getPower) return;
    const poll = async () => {
      try { this.show(await mc.getPower()); } catch {}
    };
    poll();
    this.timer = setInterval(poll, 1000);
  },
  stop() { clearInterval(this.timer); this.timer = null; },
  price() { const v = state.settings.powerPrice; return typeof v === 'number' && v >= 0 ? v : null; },
  currency(s) { const c = String(state.settings.powerCurrency ?? '').trim(); return c || (s && s.currency) || '$'; },
  show(s) {
    if (!s) return;
    this.snap = s;
    if (s.count !== this.count) {
      const now = performance.now();
      if (this.count) this.every = this.every * 0.8 + Math.min(3000, now - this.lastPush) * 0.2;
      this.lastPush = now; this.count = s.count; this.hist = s.hist || [];
    }
    if (!s.ready) return;
    const price = this.price(), cur = this.currency(s);
    // live
    const pct = Math.round(s.measured * 100);
    const meas = $('#pw-meas');
    meas.style.setProperty('--mc', pct >= 70 ? 'var(--green)' : pct >= 40 ? 'var(--amber)' : '#ff8a4d');
    const mac = s.platform === 'darwin';
    meas.querySelector('b').textContent = s.dcMeasured && mac ? 'DC measured · wall estimated' : `${pct}% measured`;
    const main = s.onBattery ? (s.batteryW ?? s.dcW) : s.wallW;
    tweenNum($('#pw-main'), main);
    $('#pw-from').textContent = s.onBattery ? 'From the battery' : mac ? 'Estimated wall power' : 'From the wall';
    const loss = (s.parts.find((p) => p.kind === 'psu') || {}).watts || 0;
    const lines = [];
    if (s.onBattery) lines.push(['', 'Paid for when it recharges']);
    else if (price != null) {
      const perH = (s.wallW / 1000) * price;
      lines.push(['amber', `${money(cur, perH)} per hour`], ['', `${money(cur, perH * 24)} for 24 h at this rate`]);
    } else lines.push(['amber', 'Set your electricity price below'], ['', 'to see costs']);
    lines.push(['', `System ${Math.round(s.dcW)} W · loss ${Math.round(loss)} W`]);
    if (s.sourceNote) lines.push(['note', s.sourceNote]);
    $('#pw-lines').innerHTML = lines.map(([c, t]) => `<span class="${c}">${esc(t)}</span>`).join('');
    $('#pw-mbar').style.width = `${Math.max(0, Math.min(100, s.measured * 100))}%`;
    // costs: today actual, then week / month / year projected
    const sm = s.summary;
    const periods = [
      ['Today', sm.today.wh, Math.max(sm.dailyWh, sm.today.wh), 'so far'],
      ['Week', sm.last7, sm.dailyWh * 7, 'last 7 days'],
      ['Month', sm.last30, sm.dailyWh * 30.44, 'last 30 days'],
      ['Year', sm.last365, sm.dailyWh * 365, 'last 365 days'],
    ];
    const show = (wh) => (price != null ? money(cur, (wh / 1000) * price) : energy(wh));
    $('#pw-costs').innerHTML = periods.map(([name, actual, projected, span], i) => {
      const big = i === 0 ? actual : projected;
      const l1 = price != null ? energy(big) : 'set a price for cost';
      const l2 = i === 0 ? `about ${show(projected)} for the day` : `tracked ${show(actual)} · ${span}`;
      return `<div class="card"><div class="card-h"><span>${name}</span>${i ? '<span style="color:var(--dim-2)">projected</span>' : ''}</div>
        <b class="${i ? 'proj' : 'today'}">${esc(show(big))}</b><small>${esc(l1)}</small><small>${esc(l2)}</small></div>`;
    }).join('');
    $('#pw-basis').textContent = sm.basis ? `Projections: ${sm.basis} · ${sm.daysTracked} day${sm.daysTracked === 1 ? '' : 's'} tracked so far` : '';
    // breakdown
    const total = Math.max(1, s.parts.reduce((a, p) => a + p.watts, 0));
    $('#pw-det').textContent = `${s.parts.filter((p) => ['cpu', 'gpu', 'igpu'].includes(p.kind)).length} detected`;
    const list = $('#pw-parts');
    if (list.children.length !== s.parts.length) {
      list.innerHTML = s.parts.map(() => '<div class="pw-part"><i class="dot"></i><div class="nm"><b></b><small></small></div><div class="bar"><i></i></div><span class="w"></span><span class="src"></span></div>').join('');
    }
    s.parts.forEach((p, i) => {
      const row = list.children[i];
      const [label, sc] = PW_SRC[p.src] || PW_SRC.estimated;
      row.className = `pw-part ${p.src}`;
      row.style.setProperty('--k', PW_KIND[p.kind] || 'var(--dim)');
      row.style.setProperty('--sc', sc);
      row.querySelector('.nm b').textContent = p.load != null ? `${p.name}  ·  ${Math.round(p.load)}%` : p.name;
      row.querySelector('.nm small').textContent = p.how;
      row.querySelector('.bar i').style.width = `${Math.max(p.watts > 0 ? 1 : 0, Math.min(100, (p.watts / total) * 100))}%`;
      row.querySelector('.w').textContent = p.src === 'included' ? '--' : `${p.watts.toFixed(1)} W`;
      row.querySelector('.src').textContent = label;
    });
    // hints on the automatic values
    $('[data-pw="powerRestW"]').placeholder = `auto ${Math.round(s.restAutoW)}`;
    $('[data-pw="powerPsuEff"]').placeholder = `auto ${Math.round(s.effAuto * 100)}`;
    $('[data-pw="powerCurrency"]').placeholder = s.currency || '$';
    $('[data-pw="powerHours"]').placeholder = sm.hours != null && typeof state.settings.powerHours !== 'number' ? `learned ${sm.hours.toFixed(1)}` : 'auto';
    $('#pw-cal').disabled = s.onBattery;
  },
  // the inputs show the saved value unless you're typing in them
  fill() {
    $$('[data-pw]').forEach((el) => {
      if (document.activeElement === el) return;
      const v = state.settings[el.dataset.pw];
      el.value = v == null ? '' : String(v);
    });
  },
  async save(el) {
    const key = el.dataset.pw, raw = el.value.trim();
    let v;
    if (!raw) v = null;
    else if (el.dataset.text) v = raw.slice(0, 6);
    else {
      v = Number(raw.replace(',', '.'));
      if (!Number.isFinite(v) || v < 0) { toast('Enter a number, or leave it empty for automatic'); this.fill(); return; }
    }
    if (v === (state.settings[key] ?? null)) return;
    applySettings(await mc.setSetting(key, v));
    if (this.snap) this.show(this.snap);
  },
  // Set "rest of the system" so the estimated wall power matches a plug-in meter's reading
  async calibrate() {
    const s = this.snap;
    const wall = Number($('#pw-wall').value.trim().replace(',', '.'));
    if (!(wall > 0 && wall < 5000)) { toast('Enter the watts your meter shows first'); return; }
    if (!s || !s.ready || s.onBattery) return;
    const monitor = Number(state.settings.powerMonitorW) || 0;
    if (s.dcMeasured && s.platform === 'darwin') {
      // a Mac measures its own DC input: calibrate the charger's efficiency instead
      const eff = s.dcW / (wall - monitor);
      if (!Number.isFinite(eff) || eff < 0.5 || eff > 1) { toast("The wall reading must exceed the Mac's measured DC input; check the meter and monitor value"); return; }
      applySettings(await mc.setSetting('powerPsuEff', Math.round(eff * 1000) / 10));
      $('#pw-wall').value = '';
      toast(`Calibrated charger efficiency to ${Math.round(eff * 100)}%`);
      return;
    }
    const eff = s.wallW - monitor > 1 ? Math.max(0.5, Math.min(1, s.dcW / (s.wallW - monitor))) : s.effAuto;
    const rest = (s.parts.find((p) => p.kind === 'rest') || {}).watts ?? s.restAutoW;
    const newRest = Math.round((rest + (wall - monitor) * eff - s.dcW) * 10) / 10;
    if (newRest < 0) { toast(`The meter reads less than the measured parts alone (${Math.round(s.wallW - rest / eff)} W). Check the monitor and efficiency settings.`); return; }
    applySettings(await mc.setSetting('powerRestW', newRest));
    $('#pw-wall').value = '';
    toast(`Calibrated: rest of the system is now ${Math.round(newRest)} W`);
  },
};
$$('[data-pw]').forEach((el) => {
  el.addEventListener('blur', () => power.save(el));
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
});
$('#pw-cal').addEventListener('click', () => power.calibrate());
$('#pw-wall').addEventListener('keydown', (e) => { if (e.key === 'Enter') power.calibrate(); });

// ---------------- credits (shown when the backend provides mc.getCredits) ----------------
const credits = {
  loaded: false, busy: false, repo: 'Shadhin-f/mission-control-widget',
  async load(force) {
    if (!mc.getCredits || this.busy || (this.loaded && !force)) return;
    this.busy = true;
    try {
      const r = await mc.getCredits(!!force);
      this.loaded = true;
      this.repo = r.repo || this.repo;
      this.render(r);
    } catch (e) {
      $('#cr-sub').textContent = `Offline (${e.message})`;
    } finally { this.busy = false; }
  },
  render(r) {
    const people = r.people || [];
    $('#cr-sub').textContent = r.error ? (people.length ? 'Offline · saved list' : `Offline (${r.error})`) : `${people.length} ${people.length === 1 ? 'person' : 'people'} · from GitHub`;
    const owner = this.repo.split('/')[0].toLowerCase();
    $('#cr-grid').innerHTML = people.map((p) => {
      const role = p.commits ? `${p.commits} commit${p.commits === 1 ? '' : 's'}` : 'Contributor';
      const sub = p.login.toLowerCase() === owner ? `${role} · maintainer` : role;
      // avatars arrive as cached data: URLs; without one the coloured initial shows
      const img = p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : '';
      return `<button class="cr-person" data-url="${esc(p.url)}" title="Open ${esc(p.login)} on GitHub">
        <span class="cr-av" style="--h:${hueOf(p.login)}">${esc(p.login.slice(0, 1).toUpperCase())}${img}</span>
        <span><b>${esc(p.login)}</b><small>${esc(sub)}</small></span></button>`;
    }).join('');
  },
};
$('#cr-grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-url]');
  if (b && mc.openUrl) mc.openUrl(b.dataset.url).catch(() => {});
});
$('#cr-repo').addEventListener('click', () => { if (mc.openUrl) mc.openUrl(`https://github.com/${credits.repo}`).catch(() => {}); });
// The extra tabs appear only where the backend provides them (the Rust editions)
document.body.classList.toggle('has-power', !!mc.getPower);
document.body.classList.toggle('has-credits', !!mc.getCredits);
document.body.classList.toggle('many-tabs', !!(mc.getPower || mc.getCredits));

// ---------------- clock ----------------
function tickClock() {
  const d = new Date();
  $('#clock').textContent = `${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}`;
}
setInterval(tickClock, 10000); tickClock();

// ---------------- idle (fullscreen) ----------------
mc.onIdle((idle) => {
  if (idle) { setMode('collapsed'); hideBubble(); }
  if (fx.on()) fx.startAct(idle ? 'squish' : 'unsquish', idle ? 10 : 1.9);
});

// ---------------- boot ----------------
(async () => {
  state.static = await mc.getStatic();
  applySettings(await mc.getSettings());
  if (mc.getHealth) health.update(await mc.getHealth());
  limits = await mc.getLimits();
  renderLimits();
  pet.refresh();
  const greet = state.provider ? `Hi! Click me for Mission Control, right-click to ask ${state.provider === 'codex' ? 'Codex' : 'Claude'}.` : 'Hi! Click me for Mission Control. Scroll on me to change the volume.';
  setTimeout(() => say(greet, 'hello', 5000, 1e12), 900);
})();
