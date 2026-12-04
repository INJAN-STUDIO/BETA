'use strict';
/* B.E.T.A. - phone client. Plain JavaScript, no build step, no libraries. */

const $ = (id) => document.getElementById(id);

// The release number comes from this script's own address (?v=2.0, filled in by the server from APP_VERSION in app.py),
// so there is nothing to keep in step by hand. If the server reports a different one, this copy of the app is out of
// date and refreshes itself (see waitForServer).
const CLIENT_VERSION = (() => {
  try { return new URL(document.currentScript.src).searchParams.get('v') || '0'; } catch (e) { return '0'; }
})();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Sound effects (v5.1): tiny soft sounds made by the phone itself (Web Audio), so there are no sound files to download.
// They stay silent while B.E.T.A. is reading a reply aloud, while the app is in the background, and when switched off.
// ---------------------------------------------------------------------------
const sfx = (() => {
  const LEVELS = [0.35, 0.6, 0.9], LEVEL_NAMES = ['Low', 'Medium', 'High'];
  const get = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (e) { return d; } };
  const put = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } };
  let ctx = null, master = null, last = 0, warpNoise = null;
  let on = get('beta_sfx', '1') === '1';
  let level = parseInt(get('beta_sfx_vol', '1'), 10); if (!(level >= 0 && level <= 2)) level = 1;
  const PRIORITY = { error: 1, reply: 1, mail: 1, warp: 1 };                  // these are never skipped just because another sound just played

  function audio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); master = ctx.createGain(); master.connect(ctx.destination); } catch (e) { ctx = null; return null; }
    }
    master.gain.value = Math.pow(LEVELS[level], 2) * 0.9;
    if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* needs a tap first */ } }
    return ctx;
  }
  const voiceBusy = () => {
    try { return (typeof ttsAudio !== 'undefined' && !ttsAudio.paused) || (window.speechSynthesis && speechSynthesis.speaking); } catch (e) { return false; }
  };
  // One tone: the pitch glides from f1 to f2 with a quick attack and a smooth fade.
  function tone(c, o) {
    const t0 = c.currentTime + (o.at || 0), end = t0 + o.dur, osc = c.createOscillator(), g = c.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(o.f1, t0);
    if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, end);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(o.gain || 0.2, t0 + Math.min(0.012, o.dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(g); g.connect(master);
    if (o.echo) { const d = c.createDelay(0.5); d.delayTime.value = 0.13; const fb = c.createGain(); fb.gain.value = 0.3; g.connect(d); d.connect(fb); fb.connect(d); d.connect(master); }
    osc.start(t0); osc.stop(end + (o.echo ? 0.8 : 0.05));
  }
  const SOUNDS = {
    tap:   (c) => tone(c, { f1: 520, f2: 470, dur: 0.07, gain: 0.22 }),
    send:  (c) => tone(c, { f1: 420, f2: 700, dur: 0.16, gain: 0.26 }),
    reply: (c) => { tone(c, { f1: 660, dur: 0.18, gain: 0.22 }); tone(c, { f1: 880, dur: 0.3, gain: 0.2, at: 0.1 }); },
    error: (c) => { tone(c, { f1: 240, f2: 190, dur: 0.22, type: 'triangle', gain: 0.3 }); tone(c, { f1: 200, f2: 160, dur: 0.28, type: 'triangle', gain: 0.28, at: 0.15 }); },
    on:    (c) => tone(c, { f1: 520, f2: 760, dur: 0.1, gain: 0.22 }),
    off:   (c) => tone(c, { f1: 560, f2: 380, dur: 0.1, gain: 0.22 }),
    // More soft sounds (v5.1)
    open:  (c) => tone(c, { f1: 430, f2: 560, dur: 0.09, gain: 0.14 }),
    close: (c) => tone(c, { f1: 520, f2: 390, dur: 0.08, gain: 0.12 }),
    copy:  (c) => { tone(c, { f1: 700, dur: 0.04, gain: 0.14 }); tone(c, { f1: 930, dur: 0.06, gain: 0.14, at: 0.05 }); },
    micOn: (c) => tone(c, { f1: 480, f2: 720, dur: 0.11, gain: 0.2 }),
    micOff:(c) => tone(c, { f1: 700, f2: 470, dur: 0.11, gain: 0.18 }),
    mail:  (c) => { tone(c, { f1: 784, dur: 0.14, gain: 0.2, echo: true }); tone(c, { f1: 1047, dur: 0.26, gain: 0.18, at: 0.12, echo: true }); },
    theme: (c) => { tone(c, { f1: 400, f2: 800, dur: 0.18, gain: 0.16 }); tone(c, { f1: 600, f2: 900, dur: 0.14, gain: 0.08, at: 0.06 }); },
    pop:   (c) => tone(c, { f1: 350, f2: 520, dur: 0.07, type: 'triangle', gain: 0.2 }),
    // Soft "warp jump" for unlocking (8.3): a slow rising shimmer, a deep soft swell when the chat arrives, then gentle sparkles.
    warp:  (c) => {
      const T = (x) => c.currentTime + x;
      const env = (g, at, dur, peak, swell, attack) => {
        g.gain.setValueAtTime(0.0001, T(at));
        if (swell) { g.gain.exponentialRampToValueAtTime(peak, T(at + dur * 0.95)); g.gain.linearRampToValueAtTime(0, T(at + dur)); }
        else { g.gain.exponentialRampToValueAtTime(peak, T(at + (attack || 0.06))); g.gain.exponentialRampToValueAtTime(0.0001, T(at + dur)); }
      };
      if (!warpNoise) {
        warpNoise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
        const d = warpNoise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      const hush = (type, f0, f1, q, at, dur, peak, swell) => {
        const s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
        s.buffer = warpNoise; s.loop = true; f.type = type; f.Q.value = q;
        f.frequency.setValueAtTime(f0, T(at)); f.frequency.exponentialRampToValueAtTime(f1, T(at + dur));
        env(g, at, dur, peak, swell); s.connect(f); f.connect(g); g.connect(master); s.start(T(at)); s.stop(T(at + dur + 0.05));
      };
      const sine = (type, f0, f1, at, dur, peak, swell, lp0, lp1) => {
        const o = c.createOscillator(), g = c.createGain(); let node = o;
        o.type = type; o.frequency.setValueAtTime(f0, T(at)); o.frequency.exponentialRampToValueAtTime(f1, T(at + dur));
        if (lp0) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(lp0, T(at)); f.frequency.exponentialRampToValueAtTime(lp1, T(at + dur)); o.connect(f); node = f; }
        env(g, at, dur, peak, swell); node.connect(g); g.connect(master); o.start(T(at)); o.stop(T(at + dur + 0.05));
      };
      hush('highpass', 120, 3900, 0.7, 0, 1.8, 0.117, true);        // rising air
      sine('triangle', 55, 240, 0, 1.8, 0.084, true, 150, 1320);    // low hum rising
      sine('sine', 80, 28, 1.8, 1.2, 0.6);                          // soft deep swell as the chat arrives
      hush('lowpass', 1800, 120, 0.7, 1.8, 1.05, 0.126);            // whoosh fading away
      [1200, 1800, 2400, 3200].forEach((f, i) => sine('sine', f, f, 1.95 + i * 0.105, 0.75, 0.054));   // sparkles
    },
  };
  function play(name, force) {
    if (!on && !force) return;
    if (!force && (document.hidden || voiceBusy())) return;
    const f = SOUNDS[name]; if (!f) return;
    const now = Date.now();
    if (!force && !PRIORITY[name] && now - last < 110) return;     // one tap should not set off a pile of sounds
    const c = audio(); if (!c) return;
    last = now;
    try { f(c); } catch (e) { /* a sound must never break the app */ }
  }
  return {
    play,
    get enabled() { return on; },
    setEnabled(v) { on = !!v; put('beta_sfx', on ? '1' : '0'); },
    get levelName() { return LEVEL_NAMES[level]; },
    cycleLevel() { level = (level + 1) % 3; put('beta_sfx_vol', String(level)); play('tap', true); },
  };
})();
// One soft tap for any button, unless that button makes its own sound. Runs before the button's own handler (capture), so
// "busy" still describes the moment you pressed.
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button, .sheet-item, [role="button"], .k10-item');
  if (!b || b.disabled) return;
  if (b.classList.contains('copy-btn')) { sfx.play('copy'); return; }
  if (b.classList.contains('listen-btn') || b.classList.contains('thm-row')) return;
  if (b.id === 'send-btn') { if (busy) sfx.play('tap'); return; }               // sending plays its own sound
  if (b.id === 'mic-btn' || b.id === 'm-voice' || b.id === 'm-sound' || b.id === 'm-soundvol') return;      // these play their own sounds
  sfx.play('tap');
}, true);

// ---------------------------------------------------------------------------
// Icons (inline SVG - no emoji fonts, no downloads)
// ---------------------------------------------------------------------------
const ICONS = {
  menu: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  clip: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"/>',
  wave: '<path d="M3 10v4M7.5 7v10M12 4v16M16.5 8v8M21 11v2"/>',
  mic: '<path d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z"/><path d="M19 10v2a7 7 0 01-14 0v-2M12 19v4M8 23h8"/>',
  send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  speaker: '<path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"/>',
  'speaker-off': '<path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M22 9l-6 6M16 9l6 6"/>',
  bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
  logout: '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>',
  users: '<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L21 2M16 7l3 3"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>',
  'eye-off': '<path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><path d="M1 1l22 22"/>',
  external: '<path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6M15 3h6v6M10 14L21 3"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
  text: '<path d="M4 7V5h16v2M9 19h6M12 5v14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/>',
  palette: '<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2a10 10 0 100 20c1.1 0 2-.9 2-2 0-.5-.2-1-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1.1.9-2 2-2h2.4A4.7 4.7 0 0022 10.7C22 5.9 17.5 2 12 2z"/>',
  loader: '<path d="M21 12a9 9 0 11-6.2-8.56"/>',
  'play-fill': '<path d="M8 5v14l11-7z" fill="currentColor" stroke="none"/>',
  'arrow-down': '<path d="M12 5v14M19 12l-7 7-7-7"/>',
  clipboard: '<path d="M16 4h2a2 2 0 012 2v14a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 015.8 1c0 2-3 3-3 3M12 17h.01"/>',
  video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>',
  camera: '<path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z"/><circle cx="12" cy="13" r="4"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>',
  unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 019.9-1"/>',
  mail: '<path d="M4 4h16a2 2 0 012 2v12a2 2 0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2z"/><polyline points="22,6 12,13 2,6"/>',
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  file: '<path d="M13 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V9z"/><polyline points="13 2 13 9 20 9"/>',
  bell: '<path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 01-3.46 0"/>',
  'bell-off': '<path d="M13.73 21a2 2 0 01-3.46 0M18.63 13A17.9 17.9 0 0118 8M6.26 6.26A5.86 5.86 0 006 8c0 7-3 9-3 9h14M18 8a6 6 0 00-9.33-5M1 1l22 22"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="M21 15l-5-5L5 21"/>',
};
const iconSvg = (name) =>
  `<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
const setIcon = (el, name) => { el.innerHTML = iconSvg(name); };
document.querySelectorAll('[data-icon]').forEach((el) => setIcon(el, el.dataset.icon));

// ---------------------------------------------------------------------------
// Small helpers: API, toast, clipboard
// ---------------------------------------------------------------------------
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'beta' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* non-JSON error page */ }
  if (res.status === 401 && path !== '/api/login') showLogin();
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;                                   // e.g. {errors: {code: '...'}} from /api/join
    throw err;
  }
  return data;
}

let toastTimer = null;
function toast(msg, failed, ms) {
  if (failed) sfx.play('error');
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('failed', !!failed);
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms || 1500);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    try {                                   // fallback for pages without clipboard permission
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e2) { return false; }
  }
}

// Every button reacts when pressed: a ripple spreads from the touch point and the phone gives a
// tiny buzz. (CSS also squashes the button a little while it's held down.)
const reducedMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
document.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest && e.target.closest('button');
  if (!btn || btn.disabled) return;
  if (navigator.vibrate) { try { navigator.vibrate(8); } catch (err) { /* not allowed */ } }
  if (reducedMotion()) return;
  const r = btn.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2;
  const s = document.createElement('span');
  s.className = 'ripple';
  s.style.width = s.style.height = d + 'px';
  s.style.left = (e.clientX - r.left - d / 2) + 'px';
  s.style.top = (e.clientY - r.top - d / 2) + 'px';
  btn.appendChild(s);
  s.addEventListener('animationend', () => s.remove());
}, true);

// tap inline code / URLs / link labels to copy
document.addEventListener('click', async (e) => {
  const el = e.target.closest('.md-copy');
  if (!el || !el.dataset.copy) return;
  if (String(window.getSelection()).length > 0) return;
  toast((await copyText(el.dataset.copy)) ? 'Copied' : "Couldn't copy", false);
});

// ---------------------------------------------------------------------------
// Markdown -> DOM (headings, bold/italic, lists, tables, code, links). Built from
// DOM nodes only - never innerHTML - so model output can't inject markup.
// ---------------------------------------------------------------------------
const INLINE_RE = new RegExp(
  '(\\*\\*\\*[^*\\n]+?\\*\\*\\*' +
  '|\\*\\*(?:[^*\\n]|\\*(?!\\*))+?\\*\\*' +
  '|`[^`\\n]+`' +
  '|\\[[^\\]\\n]+\\]\\([^)\\n]*\\)' +
  '|https?:\\/\\/[^\\s<>"\'`]+' +
  '|\\*[^*\\s][^*\\n]*?\\*)', 'g');

function appendInline(parent, text) {
  text = text.replace(/<br\s*\/?>/gi, '\n');
  const re = new RegExp(INLINE_RE.source, 'g');
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith('***')) {
      const s = document.createElement('strong'), em = document.createElement('em');
      em.textContent = tok.slice(3, -3); s.appendChild(em); parent.appendChild(s);
    } else if (tok.startsWith('**')) {
      const s = document.createElement('strong'); appendInline(s, tok.slice(2, -2)); parent.appendChild(s);
    } else if (tok.startsWith('`')) {
      const c = document.createElement('code');
      c.className = 'md-copy'; c.textContent = tok.slice(1, -1); c.dataset.copy = tok.slice(1, -1);
      parent.appendChild(c);
    } else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\(([^)]*)\)$/.exec(tok);
      const span = document.createElement('span');
      span.className = 'md-link';
      if (lm[2]) { span.classList.add('md-copy'); span.dataset.copy = lm[2]; }
      appendInline(span, lm[1]); parent.appendChild(span);
    } else if (tok.startsWith('http')) {
      const url = tok.replace(/[.,;:!?)\]]+$/, '');
      re.lastIndex = m.index + url.length;
      const span = document.createElement('span');
      span.className = 'md-url md-copy'; span.textContent = url; span.dataset.copy = url;
      parent.appendChild(span);
      last = re.lastIndex;
      continue;
    } else {
      const em = document.createElement('em'); appendInline(em, tok.slice(1, -1)); parent.appendChild(em);
    }
    last = re.lastIndex;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

const MD = {
  heading: /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
  hr: /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/,
  ul: /^(\s*)[*+-]\s+(.*)$/,
  ol: /^(\s*)(\d+)[.)]\s+(.*)$/,
  quote: /^\s{0,3}>\s?(.*)$/,
};

function renderProse(text) {
  const root = document.createElement('div');
  root.className = 'md';
  const lines = text.split('\n');
  let para = [], lists = [];
  const flush = () => {
    if (!para.length) return;
    const p = document.createElement('p'); appendInline(p, para.join('\n')); root.appendChild(p); para = [];
  };
  const isList = (l) => MD.ul.test(l) || MD.ol.test(l);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      flush();
      if (lists.length) {
        let j = i + 1;
        while (j < lines.length && lines[j].trim() === '') j++;
        if (!(j < lines.length && isList(lines[j]))) lists = [];
      }
      i++; continue;
    }
    let m = MD.heading.exec(line);
    if (m) { flush(); lists = []; const h = document.createElement('h' + m[1].length); appendInline(h, m[2]); root.appendChild(h); i++; continue; }
    if (MD.hr.test(line)) { flush(); lists = []; root.appendChild(document.createElement('hr')); i++; continue; }
    if ((m = MD.quote.exec(line))) {
      flush(); lists = [];
      const q = [];
      while (i < lines.length && (m = MD.quote.exec(lines[i]))) { q.push(m[1]); i++; }
      const bq = document.createElement('blockquote'); appendInline(bq, q.join('\n')); root.appendChild(bq);
      continue;
    }
    let li = MD.ul.exec(line), type = 'ul', indent, content, start = 1;
    if (li) { indent = li[1].replace(/\t/g, '    ').length; content = li[2]; }
    else if ((li = MD.ol.exec(line))) { type = 'ol'; indent = li[1].replace(/\t/g, '    ').length; content = li[3]; start = parseInt(li[2], 10); }
    if (li) {
      flush();
      while (lists.length && indent < lists[lists.length - 1].indent) lists.pop();
      let top = lists[lists.length - 1];
      const make = () => {
        const el = document.createElement(type);
        if (type === 'ol' && start !== 1) el.start = start;
        const parent = lists.length && lists[lists.length - 1].lastLi ? lists[lists.length - 1].lastLi : root;
        parent.appendChild(el);
        return { indent, type, el, lastLi: null };
      };
      if (!top || indent > top.indent) { top = make(); lists.push(top); }
      else if (top.type !== type) { lists.pop(); top = make(); lists.push(top); }
      const liEl = document.createElement('li'); appendInline(liEl, content); top.el.appendChild(liEl); top.lastLi = liEl;
      i++; continue;
    }
    if (lists.length && /^\s+\S/.test(line) && !para.length) { appendInline(lists[lists.length - 1].lastLi, '\n' + line.trim()); i++; continue; }
    lists = []; para.push(line); i++;
  }
  flush();
  return root;
}

function splitCells(line) {
  const s = line.trim(), cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') { cur += '|'; i++; }
    else if (ch === '|') { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  if (s.startsWith('|')) cells.shift();
  if (s.endsWith('|') && !s.endsWith('\\|')) cells.pop();
  return cells.map((c) => c.trim());
}
const isSeparator = (l) => l.includes('|') && splitCells(l).every((c) => /^:?-+:?$/.test(c));

// text -> [{type:'text'|'code'|'table', ...}]
function parseSegments(text) {
  const segs = [];
  const fence = /```(?:([^\s`]+)[ \t]*\n|\n?)([\s\S]*?)```/g;
  let last = 0, m;
  while ((m = fence.exec(text)) !== null) {
    if (m.index > last) segs.push({ type: 'text', content: text.slice(last, m.index) });
    segs.push({ type: 'code', lang: m[1] || '', content: m[2].replace(/\n$/, '') });
    last = fence.lastIndex;
  }
  if (last < text.length) segs.push({ type: 'text', content: text.slice(last) });
  return segs.flatMap((s) => (s.type === 'text' ? splitTables(s.content) : [s]));
}

function splitTables(text) {
  const lines = text.split('\n'), out = [];
  let buf = [], found = false;
  const flush = () => { if (buf.length) { out.push({ type: 'text', content: buf.join('\n') }); buf = []; } };
  let i = 0;
  while (i < lines.length) {
    if (lines[i].includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      const header = splitCells(lines[i]), sep = splitCells(lines[i + 1]);
      if (header.length === sep.length) {
        const align = sep.map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : 'left'));
        const rows = [];
        let j = i + 2;
        while (j < lines.length && lines[j].trim() !== '' && lines[j].includes('|')) { rows.push(splitCells(lines[j])); j++; }
        flush(); out.push({ type: 'table', header, align, rows }); found = true; i = j; continue;
      }
    }
    buf.push(lines[i]); i++;
  }
  flush();
  if (!found) return [{ type: 'text', content: text }];
  return out
    .map((s, k) => {
      if (s.type !== 'text') return s;
      let c = s.content;
      if (out[k + 1] && out[k + 1].type === 'table') c = c.replace(/\n+$/, '');
      if (out[k - 1] && out[k - 1].type === 'table') c = c.replace(/^\n+/, '');
      return { type: 'text', content: c };
    })
    .filter((s) => s.type !== 'text' || s.content.trim() !== '');
}

function copyButton(getText) {
  const btn = document.createElement('button');
  btn.className = 'copy-btn';
  const show = (state) => {
    btn.innerHTML = iconSvg(state === 'done' ? 'check' : 'copy') + (state === 'done' ? 'Copied' : 'Copy');
    btn.classList.toggle('done', state === 'done');
  };
  show('copy');
  btn.addEventListener('click', async () => {
    const ok = await copyText(getText());
    if (ok) { show('done'); setTimeout(() => show('copy'), 1500); } else toast("Couldn't copy", true);
  });
  return btn;
}

function blockShell(label, copyFn) {
  const wrap = document.createElement('div'); wrap.className = 'block';
  const head = document.createElement('div'); head.className = 'block-head';
  const l = document.createElement('span'); l.textContent = label; head.appendChild(l);
  head.appendChild(copyButton(copyFn));
  wrap.appendChild(head);
  return wrap;
}

function buildCode(seg) {
  const wrap = blockShell(seg.lang || 'code', () => seg.content);
  const pre = document.createElement('pre'); pre.textContent = seg.content;
  wrap.appendChild(pre);
  return wrap;
}

function buildTable(seg) {
  const cols = seg.header.length;
  const tsv = () => [seg.header, ...seg.rows.map((r) => Array.from({ length: cols }, (_, k) => r[k] || ''))]
    .map((r) => r.map((c) => c.replace(/\s+/g, ' ')).join('\t')).join('\n');
  const wrap = blockShell('table', tsv);
  const scroll = document.createElement('div'); scroll.className = 'table-scroll';
  const table = document.createElement('table');
  const thead = document.createElement('thead'), hr = document.createElement('tr');
  seg.header.forEach((t, k) => { const th = document.createElement('th'); th.style.textAlign = seg.align[k]; appendInline(th, t); hr.appendChild(th); });
  thead.appendChild(hr); table.appendChild(thead);
  // Four or more columns cannot share a phone screen without words being chopped in half, so each row becomes a small
  // card (label: value lines) instead. Tables with up to three columns stay tables. The card's title is the first
  // column - unless that is just a row number / ID, then it is the second.
  const asCards = cols >= 4;
  const labels = Array.from(hr.children).map((th) => th.textContent.replace(/\s+/g, ' ').trim());
  const idLike = /^(id|#|no\.?|s\/?n|sn|num(ber)?|index)$/i.test(labels[0] || '');
  const numbered = seg.rows.length > 0 && seg.rows.every((r) => /^\s*\d+[.)]?\s*$/.test(r[0] || ''));
  const titleIdx = asCards && cols > 1 && (idLike || numbered) ? 1 : 0;
  const tbody = document.createElement('tbody');
  seg.rows.forEach((row) => {
    const tr = document.createElement('tr');
    for (let k = 0; k < cols; k++) {
      const td = document.createElement('td'); td.style.textAlign = seg.align[k]; appendInline(td, row[k] || '');
      if (asCards) { td.setAttribute('data-label', labels[k] || ''); if (k === titleIdx) td.className = 'card-title'; }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });
  if (asCards) table.className = 'tbl-cards';
  table.appendChild(tbody); scroll.appendChild(table); wrap.appendChild(scroll);
  return wrap;
}

function renderRich(text) {
  const box = document.createElement('div');
  parseSegments(text).forEach((seg) => {
    if (seg.type === 'code') box.appendChild(buildCode(seg));
    else if (seg.type === 'table') box.appendChild(buildTable(seg));
    else box.appendChild(renderProse(seg.content));
  });
  return box;
}

// ---------------------------------------------------------------------------
// Chat view + scroll rules
// ---------------------------------------------------------------------------
const chat = $('chat');
let stick = true, lastTop = 0;

function scrollDown(force) {
  if (force) stick = true;
  if (stick) chat.scrollTop = chat.scrollHeight;
}
// Any upward scroll stops auto-follow; it resumes at the very bottom or via "Latest".
chat.addEventListener('scroll', () => {
  const dist = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
  if (chat.scrollTop < lastTop - 1) stick = false;
  else if (dist <= 2) stick = true;
  lastTop = chat.scrollTop;
  $('jump').classList.toggle('hidden', stick);
});
$('jump').addEventListener('click', () => { scrollDown(true); $('jump').classList.add('hidden'); });

function addEl(el) {
  chat.appendChild(el);
  while (chat.children.length > 80) chat.removeChild(chat.firstChild);   // keep the page light
  scrollDown();
}

// Replies "stream" in word by word, like ALPHA. Paragraphs, list items and headings stay
// hidden until the typing reaches them; code blocks and tables pop in whole. The pace
// adapts so even a long answer finishes in about 6 seconds. Tap a reply to show it all
// at once (sending a new message does the same).
const typers = new Set();
const TYPE_BLOCKS = new Set(['P', 'LI', 'UL', 'OL', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'HR']);

function collectTyping(node, queue) {
  Array.from(node.childNodes).forEach((ch) => {
    if (ch.nodeType === 3) {
      const chunks = ch.nodeValue.match(/\S+\s*|\s+/g) || [];
      ch.nodeValue = '';
      chunks.forEach((chunk) => queue.push({ node: ch, chunk }));
    } else if (ch.nodeType === 1) {
      if (ch.classList.contains('block')) { ch.style.display = 'none'; queue.push({ reveal: ch }); }
      else {
        if (TYPE_BLOCKS.has(ch.tagName)) { ch.style.display = 'none'; queue.push({ reveal: ch }); }
        collectTyping(ch, queue);
      }
    }
  });
}

function finishTyping(t) {
  if (!typers.has(t)) return;
  clearTimeout(t.timer);
  for (; t.i < t.queue.length; t.i++) {
    const item = t.queue[t.i];
    if (item.reveal) item.reveal.style.display = '';
    else item.node.nodeValue += item.chunk;
  }
  typers.delete(t);
  if (t.onDone) t.onDone();
  scrollDown();
}
function finishAllTyping() { Array.from(typers).forEach(finishTyping); }

function startTyping(el, root, onDone) {
  const queue = [];
  collectTyping(root, queue);
  const words = queue.filter((q) => q.chunk && /\S/.test(q.chunk)).length;
  const perTick = Math.max(1, Math.ceil(words / 220));
  const t = { queue, i: 0, timer: null, onDone };
  typers.add(t);
  el.addEventListener('click', () => finishTyping(t));
  const tick = () => {
    let typed = 0;
    while (t.i < queue.length && typed < perTick) {
      const item = queue[t.i++];
      if (item.reveal) item.reveal.style.display = '';
      else { item.node.nodeValue += item.chunk; if (/\S/.test(item.chunk)) typed++; }
    }
    scrollDown();
    if (t.i < queue.length) t.timer = setTimeout(tick, 28); else { typers.delete(t); if (t.onDone) t.onDone(); }
  };
  return { t, tick };
}

function addMessage(role, text, animate) {
  if (role === 'error') sfx.play('error');
  const el = document.createElement('div');
  el.className = 'msg ' + (role === 'user' ? 'user' : role === 'error' ? 'ai error' : 'ai');
  let typing = null;
  if (role === 'user') {
    el.textContent = text;
    const row = document.createElement('div'); row.className = 'user-actions';
    const cp = document.createElement('button'); cp.className = 'user-copy';
    cp.setAttribute('aria-label', 'Copy your message'); cp.innerHTML = iconSvg('clipboard');
    cp.addEventListener('click', async () => {
      const ok = await copyText(text);
      cp.innerHTML = iconSvg(ok ? 'check' : 'clipboard');
      setTimeout(() => { cp.innerHTML = iconSvg('clipboard'); }, 1600);
      if (!ok) toast("Couldn't copy - your browser blocked it", true);
    });
    row.appendChild(cp); el.appendChild(row);
  }
  else if (role === 'error') el.textContent = text;
  else {
    const rich = renderRich(text);
    el.appendChild(rich);
    const bar = document.createElement('div');       // "Copy" at the left end, "Listen" (reads the reply aloud, Edge voice Brian) at the right
    bar.className = 'msg-actions';
    const cb = document.createElement('button');
    cb.className = 'listen-btn copy-btn';
    cb.setAttribute('aria-label', 'Copy this whole reply');
    cb.innerHTML = iconSvg('copy') + 'Copy';
    cb.addEventListener('click', async () => {
      const ok = await copyText(text);
      cb.innerHTML = iconSvg(ok ? 'check' : 'copy') + (ok ? 'Copied' : 'Copy failed');
      setTimeout(() => { cb.innerHTML = iconSvg('copy') + 'Copy'; }, 1600);
    });
    bar.appendChild(cb);
    const lb = document.createElement('button');
    lb.className = 'listen-btn';
    lb.setAttribute('aria-label', 'Read this reply aloud');
    setListenState(lb, 'idle');
    lb.addEventListener('click', () => {
      if (lb.classList.contains('loading') || lb.classList.contains('playing')) stopSpeaking();
      else speak(text, lb);
    });
    bar.appendChild(lb);
    const pz = document.createElement('button');
    pz.className = 'listen-btn pause-btn'; pz.style.display = 'none'; pz.textContent = 'Pause';
    pz.setAttribute('aria-label', 'Pause or resume the voice');
    pz.addEventListener('click', () => toggleSpeechPause(pz));
    bar.appendChild(pz);
    el.appendChild(bar);
    if (animate) {
      bar.style.display = 'none';                    // shows up once the reply has finished typing
      typing = startTyping(el, rich, () => { bar.style.display = ''; });
    }
  }
  if (role === 'user') { stick = true; }
  addEl(el);
  if (typing) typing.tick();
  return el;
}

// "B.E.T.A. is thinking" bubble - shown from the moment you send until the first sign of progress
let thinkingEl = null;
function showThinking() {
  if (thinkingEl) return;
  thinkingEl = document.createElement('div');
  thinkingEl.className = 'msg ai thinking';
  thinkingEl.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
  addEl(thinkingEl);
}
function hideThinking() {
  if (thinkingEl) { thinkingEl.remove(); thinkingEl = null; }
}

function addNotice(text) {
  const el = document.createElement('div');
  el.className = 'msg notice';
  el.textContent = text;
  addEl(el);
}

// ---------------------------------------------------------------------------
// Photo galleries (blurred, with a reason, when the search looks sensitive)
// ---------------------------------------------------------------------------
function openGeneratedInLightbox(tile) {
  const img = $('lb-img'), status = $('lb-status'), lb = $('lightbox');
  img.src = tile.thumb;
  $('lb-title').textContent = tile.title || 'Generated image';
  $('lb-source').textContent = (tile.source || 'Generated image') + (tile.width && tile.height ? ` · ${tile.width}×${tile.height}` : '');
  $('lb-open').style.display = 'none';
  $('lb-save').style.display = '';
  $('lb-save').onclick = () => { window.location.href = '/api/generated/' + tile.gen_id + '?download=1'; };   // downloads as a file
  status.textContent = 'Loading full size…'; status.style.display = '';
  lb.classList.remove('hidden'); lb.dataset.cur = 'gen' + tile.gen_id;
  const full = new Image();
  full.onload = () => { if (lb.dataset.cur === 'gen' + tile.gen_id) { img.src = full.src; status.style.display = 'none'; } };
  full.onerror = () => { if (lb.dataset.cur === 'gen' + tile.gen_id) status.textContent = "Showing the preview - the full image isn't available any more."; };
  full.src = '/api/generated/' + tile.gen_id;
}

function openLightbox(tile) {
  if (tile.gen_id) return openGeneratedInLightbox(tile);
  $('lb-save').style.display = 'none';
  const img = $('lb-img'), status = $('lb-status');
  img.src = tile.thumb;
  $('lb-title').textContent = tile.title || 'Untitled image';
  $('lb-source').textContent = (tile.source || 'Unknown source') + (tile.width && tile.height ? ` · ${tile.width}×${tile.height}` : '');
  $('lb-open').style.display = tile.page_url ? '' : 'none';
  $('lb-open').onclick = () => { if (/^https?:\/\//.test(tile.page_url)) window.open(tile.page_url, '_blank', 'noopener,noreferrer'); };
  status.textContent = 'Loading full size…';
  status.style.display = '';
  $('lightbox').classList.remove('hidden');
  const token = tile.full_url;
  $('lightbox').dataset.cur = token;
  api('/api/full_image', { method: 'POST', body: { url: tile.full_url } })
    .then((r) => {
      if ($('lightbox').dataset.cur !== token) return;
      if (r && r.data) { img.src = r.data; status.style.display = 'none'; }
      else status.textContent = "Showing the preview - full size couldn't load.";
    })
    .catch(() => { if ($('lightbox').dataset.cur === token) status.textContent = "Showing the preview - full size couldn't load."; });
}
$('lb-close').addEventListener('click', () => $('lightbox').classList.add('hidden'));

function addGallery(p) {
  if (!p || !p.images || !p.images.length) return;
  const blurred = !!p.blurred, reason = p.reason || 'may contain disturbing content';
  const card = document.createElement('div');
  card.className = 'msg ai gallery';

  const head = document.createElement('div'); head.className = 'gallery-head';
  const title = document.createElement('span'); title.textContent = `Photos · "${p.query || ''}"`; head.appendChild(title);
  card.appendChild(head);

  let banner = null;
  const grid = document.createElement('div'); grid.className = 'grid';
  if (blurred) {
    const all = document.createElement('button'); all.className = 'reveal-all'; all.textContent = 'Reveal all';
    all.addEventListener('click', () => { grid.querySelectorAll('.tile.blurred').forEach((t) => t.classList.remove('blurred')); all.remove(); if (banner) banner.remove(); });
    head.appendChild(all);
    banner = document.createElement('div'); banner.className = 'banner';
    banner.innerHTML = iconSvg('eye-off');
    const bt = document.createElement('span'); bt.textContent = `Blurred - ${reason}. You choose whether to look.`; banner.appendChild(bt);
    card.appendChild(banner);
  }

  p.images.forEach((t) => {
    const tile = document.createElement('button');
    tile.className = 'tile' + (blurred ? ' blurred' : '');
    const img = document.createElement('img'); img.src = t.thumb; img.alt = t.title || ''; img.draggable = false;
    tile.appendChild(img);
    if (blurred) {
      const veil = document.createElement('div'); veil.className = 'veil';
      veil.innerHTML = iconSvg('eye-off');
      const r = document.createElement('div'); r.className = 'veil-reason'; r.textContent = reason; veil.appendChild(r);
      const h = document.createElement('div'); h.className = 'veil-hint'; h.textContent = 'Tap to reveal'; veil.appendChild(h);
      tile.appendChild(veil);
    }
    const cap = document.createElement('div'); cap.className = 'caption'; cap.textContent = t.source || ''; tile.appendChild(cap);
    tile.addEventListener('click', () => {
      if (tile.classList.contains('blurred')) tile.classList.remove('blurred');   // first tap reveals,
      else openLightbox(t);                                                       // second tap opens
    });
    grid.appendChild(tile);
  });
  card.appendChild(grid);
  const note = document.createElement('div'); note.className = 'gallery-note';
  note.textContent = 'Photos from web results - check each source. A photo may be from a different date or event.';
  card.appendChild(note);
  addEl(card);
}

// ---------------------------------------------------------------------------
// Usage meter
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// YouTube videos that play INSIDE the chat, and generated images.
// A video card shows a thumbnail the server already fetched, so nothing is loaded from YouTube until you
// tap Play - then the player comes from youtube-nocookie.com (YouTube's privacy-friendly embed).
// Videos that could be upsetting arrive blurred with a reason, exactly like photos.
// ---------------------------------------------------------------------------
const YT_ID = /^[A-Za-z0-9_-]{11}$/;

// A separate function so it is easy to swap out (the preview page replaces it with a mock player).
function createVideoPlayer(id) {
  const f = document.createElement('iframe');
  f.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&playsinline=1&rel=0&modestbranding=1';
  f.title = 'YouTube video player';
  f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
  f.setAttribute('allowfullscreen', '');
  f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');   // YouTube refuses to play without a referrer (Error 153)
  return f;
}

function stopAllVideos() {
  document.querySelectorAll('.video-stage.playing').forEach((stage) => {
    const f = stage.querySelector('iframe, .mock-player');
    if (f) f.remove();
    stage.classList.remove('playing');
  });
}

function playVideo(stage, v) {
  if (!YT_ID.test(v.video_id)) return;
  stopSpeaking();                              // don't talk over the video
  stopAllVideos();                             // one at a time
  stage.classList.add('playing');
  stage.appendChild(createVideoPlayer(v.video_id));
}

function addVideos(p) {
  if (!p || !p.videos || !p.videos.length) return;
  const blurred = !!p.blurred, reason = p.reason || 'may contain disturbing content';
  const card = document.createElement('div');
  card.className = 'msg ai gallery video-card';
  const head = document.createElement('div'); head.className = 'gallery-head';
  const title = document.createElement('span'); title.textContent = `Videos · "${p.query || ''}"`; head.appendChild(title);
  card.appendChild(head);
  let banner = null;
  const list = document.createElement('div');
  if (blurred) {
    const all = document.createElement('button'); all.className = 'reveal-all'; all.textContent = 'Reveal all';
    all.addEventListener('click', () => { list.querySelectorAll('.video.blurred').forEach((x) => x.classList.remove('blurred')); all.remove(); if (banner) banner.remove(); });
    head.appendChild(all);
    banner = document.createElement('div'); banner.className = 'banner'; banner.innerHTML = iconSvg('eye-off');
    const bt = document.createElement('span'); bt.textContent = `Blurred - ${reason}. You choose whether to look.`; banner.appendChild(bt);
    card.appendChild(banner);
  }
  p.videos.forEach((v) => {
    if (!YT_ID.test(v.video_id || '')) return;
    const box = document.createElement('div'); box.className = 'video' + (blurred ? ' blurred' : '');
    const stage = document.createElement('div'); stage.className = 'video-stage';
    if (v.thumb) { const img = document.createElement('img'); img.src = v.thumb; img.alt = v.title || ''; img.draggable = false; stage.appendChild(img); }
    const play = document.createElement('button'); play.className = 'video-play'; play.setAttribute('aria-label', 'Play ' + (v.title || 'video')); setIcon(play, 'play-fill');
    stage.appendChild(play);
    if (v.duration) { const d = document.createElement('span'); d.className = 'video-dur'; d.textContent = v.duration; stage.appendChild(d); }
    if (blurred) {
      const veil = document.createElement('div'); veil.className = 'video-veil'; veil.innerHTML = iconSvg('eye-off');
      const r = document.createElement('div'); r.className = 'veil-reason'; r.textContent = reason; veil.appendChild(r);
      const h = document.createElement('div'); h.className = 'veil-hint'; h.textContent = 'Tap to reveal'; veil.appendChild(h);
      stage.appendChild(veil);
    }
    stage.addEventListener('click', (e) => {
      if (stage.classList.contains('playing')) return;
      if (box.classList.contains('blurred')) { box.classList.remove('blurred'); return; }   // first tap reveals, second plays
      playVideo(stage, v);
    });
    box.appendChild(stage);
    const meta = document.createElement('div'); meta.className = 'video-meta';
    const t = document.createElement('div'); t.className = 'video-title'; t.textContent = v.title || 'YouTube video'; meta.appendChild(t);
    const sub = document.createElement('div'); sub.className = 'video-sub'; sub.textContent = v.channel || ''; meta.appendChild(sub);
    const open = document.createElement('button'); open.className = 'video-link'; open.innerHTML = iconSvg('external') + 'Open on YouTube';
    open.addEventListener('click', () => { if (/^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(v.url || '')) window.open(v.url, '_blank', 'noopener,noreferrer'); });
    meta.appendChild(open);
    box.appendChild(meta);
    list.appendChild(box);
  });
  card.appendChild(list);
  addEl(card);
}

function addGenerated(p) {
  if (!p || !p.images || !p.images.length) return;
  const card = document.createElement('div');
  card.className = 'msg ai gallery gen-card';
  const head = document.createElement('div'); head.className = 'gallery-head';
  const title = document.createElement('span'); title.textContent = 'Created image'; head.appendChild(title);
  card.appendChild(head);
  p.images.forEach((t) => {
    const tile = document.createElement('button'); tile.className = 'gen-tile'; tile.setAttribute('aria-label', 'Open the image');
    const img = document.createElement('img'); img.src = t.thumb; img.alt = t.title || 'Generated image'; img.draggable = false;
    tile.appendChild(img);
    tile.addEventListener('click', () => openLightbox(t));
    card.appendChild(tile);
    const actions = document.createElement('div'); actions.className = 'gen-actions';
    const open = document.createElement('button'); open.className = 'reveal-all'; open.textContent = 'Open'; open.addEventListener('click', () => openLightbox(t));
    const save = document.createElement('button'); save.className = 'reveal-all'; save.textContent = 'Save';
    save.addEventListener('click', () => { window.location.href = '/api/generated/' + t.gen_id + '?download=1'; });
    actions.appendChild(open); actions.appendChild(save); card.appendChild(actions);
  });
  const note = document.createElement('div'); note.className = 'gallery-note';
  note.textContent = 'Made by an AI image model from your description. Only the most recent images are kept on the server, so save the ones you like.';
  card.appendChild(note);
  addEl(card);
}

function updateUsage(s) {
  if (!s) return;
  if (!s.models || !s.models.length) {
    if (!s.allowance) return;
    s = Object.assign({}, s, { models: [{ model: '', limit: null, used: 0 }] });
  }
  const e = s.models.find((m) => m.model === s.active) || s.models[0];
  const name = shortModel(e.model);
  $('usage-label').textContent = e.limit == null ? `${name} · ${e.used} used` : `${name} · ${e.remaining}/${e.limit} left`;
  const pct = e.limit ? Math.max(0, Math.min(100, (e.remaining / e.limit) * 100)) : 100;
  $('usage-fill').style.width = pct + '%';
  $('usage-fill').classList.toggle('low', pct <= 20);
  const secs = s.resets_in || 0, h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60);
  $('usage-reset').textContent = secs ? `resets ${h ? h + 'h ' : ''}${m}m` : '';
  if (s.allowance) {                                  // friends see their own daily allowance instead of the model quota
    const a = s.allowance, apct = a.own_key ? 100 : (a.limit ? Math.max(0, Math.min(100, (a.left / a.limit) * 100)) : 0);
    $('usage-label').textContent = a.own_key ? 'Using your own key · no daily limit' : `Daily allowance · ${a.left}/${a.limit} left`;
    $('usage-fill').style.width = apct + '%';
    $('usage-fill').classList.toggle('low', !a.own_key && apct <= 20);
    $('usage-reset').textContent = '';
  }
}

// ---------------------------------------------------------------------------
// Voice (the phone's own speech recognition + speech synthesis)
// ---------------------------------------------------------------------------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
};
let voiceOn = store.get('beta_voice') === '1';

// One menu row = a label on the left and, where there is a state, a small value chip on the right ("off", "Brian",
// "connected"). tone: 'good' (green), 'bad' (red), 'accent' (highlight) or '' (plain).
function menuRow(id, label, value, tone) {
  const el = $(id); el.textContent = '';
  const l = document.createElement('span'); l.className = 'mi-label'; l.textContent = label; el.appendChild(l);
  if (value != null && value !== '') {
    const v = document.createElement('span'); v.className = 'mi-val' + (tone ? ' ' + tone : ''); v.textContent = value; el.appendChild(v);
  }
}

// What B.E.T.A. SAYS is not what it WRITES. A person talking would not read out a code block, a table, a web address,
// "pound pound heading", or an emoji, so this turns the written reply into what a person would actually say:
//   * code blocks and tables are skipped, and one short sentence says they are on screen instead
//   * links keep their words but lose the address; markdown marks, emojis, footnote numbers, "Sources:" lists go
//   * headings and bullet points become short sentences, so the voice pauses where a person would
// The server runs the same rules (speech_text.py) before it makes the voice, so both ways sound the same.
const CODE_MARK = '\u0001CODE\u0001', TABLE_MARK = '\u0001TABLE\u0001';
function speakable(text, keepBreaks) {
  let t = String(text || '').replace(/\r\n?/g, '\n');
  t = t.replace(/(```|~~~)[\s\S]*?(\1|$)/g, '\n' + CODE_MARK + '\n');
  t = t.replace(/(?:^[ \t]*\|.*\|[ \t]*\n?)+/gm, '\n' + TABLE_MARK + '\n');
  t = t.replace(/^[ \t]*(?:\*\*|__)?(?:sources?|references?|further reading)(?:\*\*|__)?[ \t]*:?[ \t]*(?:\*\*|__)?[ \t]*$[\s\S]*/gmi, '');
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
       .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
       .replace(/<[^>\n]{1,200}>/g, ' ')
       .replace(/\bhttps?:\/\/\S+/g, ' the link ')
       .replace(/\bwww\.\S+/g, ' the link ')
       .replace(/\[\^?\d{1,3}\]/g, '')
       .replace(/`([^`\n]+)`/g, (m, code) => {
         code = code.trim();
         const symbols = (code.match(/[\/\\{}\[\]()<>=;|$]/g) || []).length;
         return (code.length > 28 || symbols >= 3) ? ' ' : ' ' + code + ' ';      // a long path or command: nobody reads that aloud
       })
       .replace(/`/g, '');
  t = t.replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, '')
       .replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t#]*$/gm, '$1.')
       .replace(/^[ \t]*>+[ \t]?/gm, '')
       .replace(/^[ \t]*(?:[-*•+]|\d{1,3}[.)])[ \t]+/gm, '');
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2')
       .replace(/~~(.+?)~~/g, '$1')
       .replace(/\*([^*\n]+)\*/g, '$1')
       .replace(/(^|[\s(])_+([^_\n]+?)_+(?=$|[\s).,!?:;])/gm, '$1$2');
  t = t.replace(/→/g, ' to ').replace(/->/g, ' to ').replace(/=>/g, ' to ')
       .replace(/[←-⇿⌀-⏿─-➿⬀-⯿️‍]|[\uD83C-\uD83E][\uDC00-\uDFFF]/g, ' ')
       .replace(/\s*[—–]\s*/g, ', ')
       .replace(/(\d)\s*%/g, '$1 percent')
       .replace(/(\d)\s*[x×]\s*(\d)/g, '$1 by $2')
       .replace(/&/g, ' and ')
       .replace(/~\s*(?=\d)/g, 'about ');
  const out = []; let saidCode = false, saidTable = false; const paraAfter = new Set();
  t.split('\n').forEach((raw) => {
    let line = raw.trim();
    if (!line) { if (out.length) paraAfter.add(out.length - 1); return; }
    if (line.indexOf(CODE_MARK) >= 0 || line.indexOf(TABLE_MARK) >= 0) {
      if (line.indexOf(CODE_MARK) >= 0) saidCode = true;
      if (line.indexOf(TABLE_MARK) >= 0) saidTable = true;
      line = line.split(CODE_MARK).join(' ').split(TABLE_MARK).join(' ').trim();
      if (!line) return;
    }
    line = line.replace(/[\[\]|^#*_~]+/g, ' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[ ,-]+|[ ,-]+$/g, '');
    if (!line) return;
    if (!/[.!?:;,…]['"”’)\]]*$/.test(line)) line += '.';
    out.push(line);
  });
  if (saidCode) { if (out.length) paraAfter.add(out.length - 1); out.push("I've put the code on screen."); }
  if (saidTable) { if (out.length) paraAfter.add(out.length - 1); out.push("I've put a table on screen."); }
  if (keepBreaks) {                          // keep line / paragraph breaks so the voice can pause there
    let r = '';
    out.forEach((l, i) => { r += l; if (i < out.length - 1) r += paraAfter.has(i) ? '\n\n' : '\n'; });
    return r.replace(/[ \t]+([.,!?;:])/g, '$1').replace(/([.!?])([ \t]*\.)+/g, '$1').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim();
  }
  return out.join(' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/([.!?])(\s*\.)+/g, '$1')
    .replace(/\s+/g, ' ').trim();
}
const cleanForSpeech = speakable;                         // (older name, still used below)

// Cut the reply into pieces of whole sentences (about 450 characters each), so a long reply is read to the end and a
// piece never stops mid-sentence. The next piece is fetched while the current one plays, so there is no gap.
function speechChunks(text, max = 450) {
  const clean = speakable(text, true);
  if (!clean) return [];
  const sentences = clean.match(/.+?[.!?…]+(?=\s|$)["')\]]*\s*|.+(?:\n+|$)/g) || [clean];
  const out = []; let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.replace(/^\s+/, '').replace(/[ \t]+$/, '')); cur = ''; };      // a trailing line break stays: it is the pause before the next piece
  for (let s of sentences) {
    while (s.length > max) {                              // one very long sentence: cut at a comma or space
      let cut = s.lastIndexOf(', ', max);
      if (cut < max * 0.4) cut = s.lastIndexOf(' ', max);
      if (cut < 1) cut = max;
      if ((cur + s.slice(0, cut + 1)).length > max) push();
      cur += s.slice(0, cut + 1); push(); s = s.slice(cut + 1);
    }
    if ((cur + s).length > max) push();
    cur += s;
  }
  push();
  return out;
}
// ---------------------------------------------------------------------------
// Read aloud: the SERVER makes the speech with Microsoft Edge's neural voice (Brian) - the same engine
// ALPHA uses - after cleaning the text (no web addresses, code, tables or symbols). It arrives as an MP3
// and plays through one <audio> element. The phone's own speech engine is only a last resort if the
// server's voice can't be reached.
// ---------------------------------------------------------------------------
const ttsAudio = new Audio();
// A real (quarter-second) silent clip. The old one had no audio data at all, so playing it failed, and the failure made
// the page re-run the "unlock" on every touch - including the touch that starts a scroll - which swapped the voice for
// silence while the button still said "playing".
const SILENT_WAV = 'data:audio/wav;base64,UklGRvQHAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YdAHAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';
let ttsToken = 0, ttsAbort = null, ttsUrl = null, ttsBtn = null, audioPrimed = false;
let ttsPrimeTries = 0, ttsIntentionalPause = false, ttsResumeTries = 0, ttsPaused = false;

// Browsers only allow sound after you've touched the page. The first tap "unlocks" the audio element
// (with a silent clip), so a reply can be read aloud later without another tap.
function primeAudio() {
  if (audioPrimed || ttsPrimeTries >= 3) return;
  if (ttsBtn || !ttsAudio.paused) return;            // never touch the audio element while a reply is loading or playing
  ttsPrimeTries++;
  audioPrimed = true;
  try {
    ttsAudio.src = SILENT_WAV;
    const p = ttsAudio.play();
    if (p && p.catch) p.catch(() => { audioPrimed = false; });
  } catch (e) { audioPrimed = false; }
}
document.addEventListener('pointerdown', primeAudio, true);

// If the browser or Android pauses the voice by itself, carry on (twice at most); if that fails, say so honestly.
ttsAudio.addEventListener('pause', () => {
  if (ttsIntentionalPause) { ttsIntentionalPause = false; return; }
  if (ttsAudio.ended || !ttsBtn || !ttsBtn.classList.contains('playing')) return;
  if (ttsResumeTries++ < 2) {
    ttsAudio.play().catch(() => { if (ttsBtn) { setListenState(ttsBtn, 'idle'); ttsBtn = null; } });
  } else if (ttsBtn) { setListenState(ttsBtn, 'idle'); ttsBtn = null; }
});

function setListenState(btn, state) {
  if (!btn) return;
  btn.classList.toggle('loading', state === 'loading');
  btn.classList.toggle('playing', state === 'playing');
  const icon = state === 'loading' ? 'loader' : state === 'playing' ? 'stop' : 'speaker';
  const label = state === 'loading' ? 'Loading…' : state === 'playing' ? 'Stop' : 'Listen';
  btn.innerHTML = iconSvg(icon) + label;
  const pb = btn.parentNode && btn.parentNode.querySelector('.pause-btn');       // Pause / Resume sits next to Listen / Stop
  if (pb) { pb.style.display = state === 'playing' ? '' : 'none'; pb.textContent = ttsPaused ? 'Resume' : 'Pause'; }
}
function toggleSpeechPause(btn) {
  if (!ttsBtn || !ttsBtn.classList.contains('playing')) return;
  if (!ttsPaused) { ttsPaused = true; ttsIntentionalPause = true; try { ttsAudio.pause(); } catch (e) { /* ignore */ } }
  else { ttsPaused = false; ttsAudio.play().catch(() => { /* the next tap tries again */ }); }
  btn.textContent = ttsPaused ? 'Resume' : 'Pause';
}

function stopSpeaking() {
  ttsToken++;
  ttsPaused = false;
  if (ttsAbort) { try { ttsAbort.abort(); } catch (e) { /* already done */ } ttsAbort = null; }
  if (!ttsAudio.paused) ttsIntentionalPause = true;
  try { ttsAudio.pause(); } catch (e) { /* nothing playing */ }
  if (window.speechSynthesis) { try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
  if (ttsBtn) { setListenState(ttsBtn, 'idle'); ttsBtn = null; }
}

async function speak(text, btn) {
  ttsResumeTries = 0;
  stopSpeaking();
  const mine = ++ttsToken;
  ttsBtn = btn || null;
  setListenState(btn, 'loading');
  const ctrl = new AbortController();
  ttsAbort = ctrl;
  const chunks = speechChunks(text);
  if (!chunks.length) { setListenState(btn, 'idle'); ttsBtn = null; return; }
  const fetchChunk = async (t) => {
    const res = await fetch('/api/tts', {
      method: 'POST', credentials: 'same-origin', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'beta' },
      body: JSON.stringify({ text: t }),
    });
    if (!res.ok) {
      let msg = "The voice isn't available right now.";
      try { msg = (await res.json()).error || msg; } catch (e) { /* not JSON */ }
      const err = new Error(msg); err.fromServer = true; throw err;
    }
    return res.blob();
  };
  let started = false;
  let next = fetchChunk(chunks[0]);
  try {
    for (let i = 0; i < chunks.length; i++) {
      const blob = await next;
      if (mine !== ttsToken) return;
      next = i + 1 < chunks.length ? fetchChunk(chunks[i + 1]) : null;     // load the next piece while this one plays
      if (next) next.catch(() => {});                                      // (an error is handled when it is awaited)
      if (ttsUrl) URL.revokeObjectURL(ttsUrl);
      ttsUrl = URL.createObjectURL(blob);
      const ended = new Promise((resolve) => { ttsAudio.onended = resolve; ttsAudio.onerror = resolve; });
      ttsAudio.src = ttsUrl;
      await ttsAudio.play();
      started = true;
      if (mine === ttsToken) setListenState(btn, 'playing');
      await ended;
      if (mine !== ttsToken) return;
      const tail = ((chunks[i].match(/\n+$/) || [''])[0]).length;            // paragraph / line break at the end of this piece
      if (tail && i + 1 < chunks.length) await sleep(tail > 1 ? 650 : 380);
      while (ttsPaused && mine === ttsToken) await sleep(150);                // paused by the person: wait here
      if (mine !== ttsToken) return;
    }
    if (mine === ttsToken) { setListenState(btn, 'idle'); ttsBtn = null; }
  } catch (e) {
    if (e.name === 'AbortError' || mine !== ttsToken) return;
    setListenState(btn, 'idle'); ttsBtn = null;
    if (started) { toast('The voice stopped early - the connection dropped.', true); return; }
    const fallback = window.speechSynthesis ? cleanForSpeech(text) : '';
    if (fallback) {                                       // last resort: the phone's own voice (the whole reply)
      try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(fallback)); toast("Using the phone's own voice"); return; } catch (err) { /* fall through */ }
    }
    toast(e.fromServer ? e.message : "Couldn't play the voice - check your connection", true);
  }
}

let voiceInfo = null;                       // {voice, default, voices:[{id,name,gender,accent}]} - the choice is saved on the account
const voiceName = () => {
  const v = voiceInfo && voiceInfo.voices.find((x) => x.id === voiceInfo.voice);
  return v ? v.name : 'Brian';
};
async function loadVoice() {
  try { voiceInfo = await api('/api/voice'); } catch (e) { /* keep showing Brian */ }
  refreshVoiceMenu();
}
function refreshVoiceMenu() {
  setIcon($('m-voice-icon'), voiceOn ? 'speaker' : 'speaker-off');
  menuRow('m-voice-text', 'Read replies aloud', voiceOn ? 'on' : 'off', voiceOn ? 'good' : '');
  menuRow('m-voicepick-text', 'Voice', voiceName());
}

// Plays a short sample of a voice (the server makes it, same as a real reply).
async function previewVoice(v, btn) {
  stopSpeaking();
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '…';
  try {
    const res = await fetch('/api/tts', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'beta' },
      body: JSON.stringify({ text: "Hello, I'm " + v.name + ". This is how your replies will sound. If you like me, pick me and I'll read everything to you.", voice: v.id, preview: true }),
    });
    if (!res.ok) {
      let msg = "That voice isn't available right now.";
      try { msg = (await res.json()).error || msg; } catch (e) { /* not JSON */ }
      throw new Error(msg);
    }
    const blob = await res.blob();
    if (ttsUrl) URL.revokeObjectURL(ttsUrl);
    ttsUrl = URL.createObjectURL(blob);
    ttsAudio.onended = ttsAudio.onerror = null;
    ttsAudio.src = ttsUrl;
    await ttsAudio.play();
  } catch (e) { toast(e.message || "Couldn't play the sample", true); }
  btn.textContent = old; btn.disabled = false;
}

function openVoices() {
  const body = $('voices-body'); body.textContent = '';
  const cur = voiceInfo ? voiceInfo.voice : null;
  const voices = voiceInfo ? voiceInfo.voices : [];
  if (!voices.length) { body.textContent = "The voice list couldn't be loaded. Check your connection and try again."; show('voices'); return; }
  [['male', 'Male voices'], ['female', 'Female voices']].forEach(([gender, title]) => {
    body.appendChild(cardLabel(title));
    voices.filter((v) => v.gender === gender).forEach((v) => {
      const row = document.createElement('div'); row.className = 'sheet-item thm-row' + (v.id === cur ? ' on' : '');
      row.style.cursor = 'pointer';
      const n = document.createElement('span'); n.className = 'thm-name';
      n.textContent = v.name + ' · ' + v.accent + (v.id === cur ? '  ✓' : '') + (v.id === voiceInfo.default ? '  (default)' : '');
      row.appendChild(n);
      const pv = document.createElement('button'); pv.className = 'listen-btn'; pv.textContent = 'Preview';
      pv.addEventListener('click', (ev) => { ev.stopPropagation(); previewVoice(v, pv); });
      row.appendChild(pv);
      row.addEventListener('click', async () => {
        try {
          voiceInfo = await api('/api/voice', { method: 'POST', body: { voice: v.id } });
          refreshVoiceMenu(); toast('Voice: ' + v.name); openVoices();
        } catch (e) { toast(e.message || "Couldn't save the voice", true); }
      });
      body.appendChild(row);
    });
  });
  show('voices');
}
$('m-voicepick').addEventListener('click', () => { hide('menu'); openVoices(); });
$('voices-close').addEventListener('click', () => { stopSpeaking(); hide('voices'); });

// Inside the Android app (Capacitor) the phone's own clipboard and speech-recognition services are used, because the
// browser versions of both are blocked in an Android WebView. In a normal browser nothing here changes.
const NATIVE = !!(window.Capacitor && (
  (typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) ||
  (typeof window.Capacitor.getPlatform === 'function' && window.Capacitor.getPlatform() !== 'web')));
const nativePlugin = (name) => {
  if (!NATIVE || !window.Capacitor.Plugins) return null;
  if (typeof window.Capacitor.isPluginAvailable === 'function' && !window.Capacitor.isPluginAvailable(name)) return null;
  return window.Capacitor.Plugins[name] || null;
};

const nativeInfo = () => {                                   // shown in error messages so a failure says what the app can see
  if (!window.Capacitor) return 'no Capacitor bridge';
  let names = [];
  try { names = Object.keys(window.Capacitor.Plugins || {}); } catch (e) { /* ignore */ }
  const has = (n) => (typeof window.Capacitor.isPluginAvailable === 'function' ? window.Capacitor.isPluginAvailable(n) : names.indexOf(n) >= 0);
  return 'clipboard plugin: ' + (has('Clipboard') ? 'yes' : 'no') + ', voice plugin: ' + (has('SpeechRecognition') ? 'yes' : 'no');
};
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null, listening = false;
const nativeSpeech = nativePlugin('SpeechRecognition');
if (nativeSpeech) {
  $('mic-btn').classList.remove('hidden');
  $('mic-btn').addEventListener('click', async () => {
    if (listening) { try { await nativeSpeech.stop(); } catch (e) { /* already stopped */ } return; }
    try {
      const av = await nativeSpeech.available();
      if (!av || !av.available) { toast("Voice input isn't available on this phone. Use the microphone on your keyboard instead.", true); return; }
      let perm = await nativeSpeech.checkPermissions();
      if (!perm || perm.speechRecognition !== 'granted') perm = await nativeSpeech.requestPermissions();
      if (!perm || perm.speechRecognition !== 'granted') { toast('Microphone permission was not given. You can allow it in the phone settings for B.E.T.A.', true); return; }
      sfx.play('micOn'); listening = true; $('mic-btn').classList.add('active');
      const r = await nativeSpeech.start({ language: navigator.language || 'en-US', maxResults: 1, partialResults: false, popup: false });
      const text = r && r.matches && r.matches[0];
      if (text) { $('input').value = text; autosize(); send(); }
      else toast("Didn't catch that. Tap the microphone and try again.");
    } catch (e) {
      toast("Voice input didn't work: " + ((e && e.message) || 'unknown problem') + '. You can use the microphone on your keyboard instead.', true);
    } finally { sfx.play('micOff'); listening = false; $('mic-btn').classList.remove('active'); }
  });
} else if (NATIVE) {
  $('mic-btn').classList.remove('hidden');
  $('mic-btn').addEventListener('click', () => toast('Voice input is missing from this version of the app (' + nativeInfo() + '). Install the newest APK, or use the microphone on your keyboard.', true));
} else if (Recognition) {
  $('mic-btn').classList.remove('hidden');
  $('mic-btn').addEventListener('click', () => {
    if (listening) { recog.stop(); return; }
    recog = new Recognition();
    recog.lang = navigator.language || 'en-US';
    recog.interimResults = true;
    recog.onstart = () => { sfx.play('micOn'); listening = true; $('mic-btn').classList.add('active'); };
    recog.onend = () => { sfx.play('micOff'); listening = false; $('mic-btn').classList.remove('active'); };
    recog.onerror = () => { sfx.play('micOff'); listening = false; $('mic-btn').classList.remove('active'); };
    recog.onresult = (ev) => {
      let text = '', final = false;
      for (let i = 0; i < ev.results.length; i++) { text += ev.results[i][0].transcript; if (ev.results[i].isFinal) final = true; }
      $('input').value = text; autosize();
      if (final) send();
    };
    try { recog.start(); } catch (e) { /* already started */ }
  });
}

// ---------------------------------------------------------------------------
// Composer: text, attachments, send / stop
// ---------------------------------------------------------------------------
let attachments = [];   // {name, data(base64)}
let busy = false, currentJob = null, stoppedJob = null;

function autosize() {
  const t = $('input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 120) + 'px';
}
$('input').addEventListener('input', autosize);
// Enter makes a new line (it no longer sends). Messages are sent with the send button only.

let pendingVideos = [];     // {name, size, id, pct, xhr}
function renderChips() {
  const row = $('attach-row');
  row.innerHTML = '';
  row.classList.toggle('hidden', attachments.length === 0 && pendingVideos.length === 0);
  attachments.forEach((a, i) => {
    const chip = document.createElement('span'); chip.className = 'chip';
    const n = document.createElement('span'); n.className = 'name'; n.textContent = a.name;
    if (a.pasted) {
      n.textContent = '📋 Pasted text · ' + a.pasted.length.toLocaleString() + ' characters' +
        (attachCharLimit && a.pasted.length > attachCharLimit ? ' · first ' + attachCharLimit.toLocaleString() + ' will be read' : '');
      n.style.cursor = 'pointer'; n.addEventListener('click', () => openPasteView(a));
    }
    chip.appendChild(n);
    const x = document.createElement('button'); x.textContent = '×'; x.setAttribute('aria-label', 'Remove');
    x.addEventListener('click', () => { attachments.splice(i, 1); renderChips(); });
    chip.appendChild(x); row.appendChild(chip);
  });
  pendingVideos.forEach((v) => {
    const chip = document.createElement('span'); chip.className = 'chip vid';
    const n = document.createElement('span'); n.className = 'name';
    n.textContent = v.name + (v.id ? ' - ready' : ' - uploading ' + v.pct + '%'); chip.appendChild(n);
    const x = document.createElement('button'); x.textContent = '×'; x.setAttribute('aria-label', 'Remove video');
    x.addEventListener('click', () => { if (v.xhr && !v.id) { try { v.xhr.abort(); } catch (e) { /* ignore */ } } pendingVideos = pendingVideos.filter((q) => q !== v); renderChips(); });
    chip.appendChild(x); row.appendChild(chip);
  });
}

// A clip is sent to the server as it is (not shrunk), so it uses mobile data about equal to its size.
let videoMaxBytes = null;
async function loadVideoLimit() {
  if (videoMaxBytes) return videoMaxBytes;
  try { videoMaxBytes = ((await api('/api/capabilities')).video_max_mb || 25) * 1048576; } catch (e) { videoMaxBytes = 25 * 1048576; }
  return videoMaxBytes;
}
const isVideoFile = (f) => (f.type || '').startsWith('video/') || /\.(mp4|mov|webm|3gp|mkv|avi|mpe?g)$/i.test(f.name || '');
async function uploadVideo(file) {
  if (pendingVideos.length >= 1) { toast('One video at a time', true); return; }
  const max = await loadVideoLimit();
  if (file.size > max) { toast(file.name + ' is over ' + Math.round(max / 1048576) + ' MB - trim it to a shorter clip', true); return; }
  if (file.size > 20 * 1048576) {                          // a big clip uses that much mobile data, so ask first
    const ok = await askConfirm('Upload this video?', 'It is ' + (file.size / 1048576).toFixed(0) + ' MB, which uses about that much mobile data and may take a while.', 'Upload');
    if (!ok) return;
  }
  if (pendingVideos.length >= 1) return;
  const v = { name: file.name, size: file.size, id: null, pct: 0, xhr: null };
  pendingVideos.push(v); renderChips();
  const xhr = new XMLHttpRequest(); v.xhr = xhr;
  xhr.open('POST', '/api/video');
  xhr.setRequestHeader('X-Requested-With', 'beta');
  xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
  xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) { v.pct = Math.round((e.loaded / e.total) * 100); renderChips(); } };
  const fail = (msg) => { toast(msg, true); pendingVideos = pendingVideos.filter((q) => q !== v); renderChips(); };
  xhr.onload = () => {
    let j = {}; try { j = JSON.parse(xhr.responseText); } catch (e) { /* not JSON */ }
    if (xhr.status === 200 && j.id) { v.id = j.id; v.pct = 100; renderChips(); } else fail(j.error || 'The video upload failed.');
  };
  xhr.onerror = () => fail("Couldn't upload the video - check your connection.");
  xhr.send(file);
}

// Phone photos are 3-6 MB; shrink to ~1280px JPEG first so uploads are quick on mobile data.
function loadBitmap(file) {
  const viaImage = () => new Promise((resolve, reject) => {          // fallback for browsers without createImageBitmap
    const reader = new FileReader();                                  // (a data: URL, so the strict security policy needs no blob: exception)
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('unreadable image'));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error('unreadable image'));
    reader.readAsDataURL(file);
  });
  if (!window.createImageBitmap) return viaImage();
  return createImageBitmap(file).catch(viaImage);
}
// Pictures are shrunk before upload. 2048 px keeps small text in a phone screenshot readable (1280 px halved it), a white
// background goes behind transparent PNGs (JPEG would turn them black), and the result stays well under the server's 5 MB.
async function shrinkImage(file) {
  const bmp = await loadBitmap(file);
  const bw = bmp.naturalWidth || bmp.width, bh = bmp.naturalHeight || bmp.height;
  let side = 2048, quality = 0.86, data = '';
  for (let i = 0; i < 4; i++) {
    const scale = Math.min(1, side / Math.max(bw, bh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bw * scale)); c.height = Math.max(1, Math.round(bh * scale));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    data = c.toDataURL('image/jpeg', quality).split(',')[1];
    if (data.length * 0.75 <= 3.5 * 1048576) break;
    side = Math.round(side * 0.75); quality = Math.max(0.6, quality - 0.08);
  }
  if (bmp.close) bmp.close();
  return data;
}
const fileToBase64 = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = reject;
  r.readAsDataURL(file);
});

const IS_TOUCH = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
async function takePickedFiles(e) {
  for (const file of Array.from(e.target.files)) {
    if (isVideoFile(file)) { await uploadVideo(file); continue; }
    if (attachments.length >= 4) { toast('Up to 4 files at a time', true); break; }
    try {
      if (file.type.startsWith('image/')) attachments.push({ name: file.name.replace(/\.[^.]+$/, '') + '.jpg', data: await shrinkImage(file) });
      else if (file.size > 3 * 1024 * 1024) toast(`${file.name} is over 3 MB`, true);
      else attachments.push({ name: file.name, data: await fileToBase64(file) });
    } catch (err) { toast(`Couldn't read ${file.name}`, true); }
  }
  e.target.value = '';
  renderChips();
}
// On a phone the paperclip offers camera, video and files (the Android app's own file picker doesn't offer the camera by
// itself, so these buttons ask for it directly). On a computer there is no camera shortcut, so it opens the file picker.
$('attach-btn').addEventListener('click', () => { if (IS_TOUCH) show('attach-sheet'); else $('file-input').click(); });
$('at-photo').addEventListener('click', () => { hide('attach-sheet'); $('cam-photo').click(); });
$('at-video').addEventListener('click', () => { hide('attach-sheet'); $('cam-video').click(); });
$('at-file').addEventListener('click', () => { hide('attach-sheet'); $('file-input').click(); });
$('attach-close').addEventListener('click', () => hide('attach-sheet'));
['file-input', 'cam-photo', 'cam-video'].forEach((id) => $(id).addEventListener('change', takePickedFiles));

function setBusy(on) {
  busy = on;
  const btn = $('send-btn');
  btn.classList.toggle('stop', on);
  setIcon(btn, on ? 'stop' : 'send');
  btn.setAttribute('aria-label', on ? 'Stop' : 'Send');
  $('state-label').textContent = on ? 'thinking…' : 'ready';
  document.querySelector('.brand .blob').classList.toggle('thinking', on);
  if (!on) { stopCooldown(); $('activity').classList.add('hidden'); hideThinking(); }
}

async function send() {
  if (busy) return;
  if (pendingVideos.some((v) => !v.id)) { toast('Wait for the video to finish uploading', true); return; }
  let text = $('input').value.trim() || (pendingVideos.length ? 'Please watch this video and tell me what happens in it.' : '');
  if (!text && attachments.length) text = 'Please look at what I attached.';
  if (!text) return;
  const files = attachments.map(({ name, data }) => ({ name, data }));
  const videos = pendingVideos.map((v) => v.id);
  finishAllTyping();                                  // show any reply that's still typing, in full
  stopSpeaking();
  sfx.play('send');
  const bubble = addMessage('user', text);
  if (files.length) {
    const note = document.createElement('span'); note.className = 'attach-note';
    note.textContent = files.map((f) => f.name).join(', ');
    bubble.appendChild(note);
  }
  if (videos.length) {
    const note = document.createElement('span'); note.className = 'attach-note';
    note.textContent = '🎬 ' + pendingVideos.map((v) => v.name).join(', ');
    bubble.appendChild(note);
  }
  { const ua = bubble.querySelector && bubble.querySelector('.user-actions'); if (ua) bubble.appendChild(ua); }     // copy icon stays last
  $('input').value = ''; autosize();
  attachments = []; pendingVideos = []; renderChips();
  const sb = $('send-btn'); sb.classList.remove('pulse'); void sb.offsetWidth; sb.classList.add('pulse');
  setBusy(true);
  showThinking();
  try {
    const { job } = await api('/api/send', { method: 'POST', body: { text, files, videos } });
    currentJob = job;
    sessionStorage.setItem('beta_job', job);
    await pollJob(job);
  } catch (err) {
    addMessage('error', err.message);
  } finally {
    setBusy(false);
  }
}

// A rate-limit wait used to show a frozen number ("waiting 20s" stayed on 20). Now it counts down every second.
let cooldownTimer = null, cooldownEnd = 0;
function stopCooldown() { if (cooldownTimer) { clearInterval(cooldownTimer); cooldownTimer = null; } }
function startCooldown(seconds) {
  stopCooldown();
  cooldownEnd = Date.now() + seconds * 1000;
  const tick = () => {
    const left = Math.max(0, Math.ceil((cooldownEnd - Date.now()) / 1000));
    $('activity-text').textContent = left > 0 ? 'Rate limit hit - resuming in ' + left + 's…' : 'Resuming…';
    if (left <= 0) stopCooldown();
  };
  $('activity').classList.remove('hidden');
  tick();
  cooldownTimer = setInterval(tick, 250);
}

function handleEvent(ev) {
  hideThinking();
  if (ev.type === 'activity') {
    const wait = /waiting\s+(\d+(?:\.\d+)?)\s*s\b/i.exec(ev.text || '');
    if (wait) startCooldown(parseFloat(wait[1]));
    else { stopCooldown(); $('activity-text').textContent = ev.text; $('activity').classList.remove('hidden'); }
  }
  else if (ev.type === 'images') {
    const p = ev.payload || {};
    if (p.kind === 'videos') addVideos(p);
    else if (p.kind === 'generated') addGenerated(p);
    else if (p.kind === 'file') addFiles(p);
    else if (p.kind === 'termux_ask') addTermuxAsk(p);
    else if (p.kind === 'termux_result') addTermuxResult(p);
    else if (p.kind === 'preview') addPreview(p);
    else if (p.kind === 'k10_ask') addK10Ask(p);
    else if (p.kind === 'k10_result') addK10Result(p);
    else addGallery(p);
  }
  else if (ev.type === 'reply') {
    stopCooldown();
    $('activity').classList.add('hidden');
    const bubble = addMessage('ai', ev.text, true);
    // The Copy button also has the "listen-btn" class (for its look), so pick the real Listen button explicitly -
    // otherwise Copy is the one that turns into "Listen / Stop" while a reply is read aloud.
    if (voiceOn && !(window.__betaLive && window.__betaLive.state)) speak(ev.text, bubble.querySelector('.listen-btn:not(.copy-btn)'));      // (not during a live call: the live voice says it)
    else sfx.play('reply');                                  // (when reading aloud, the voice is the signal)
  }
  else if (ev.type === 'error') addMessage('error', ev.text);
  else if (ev.type === 'notice') addNotice(ev.text);
}

async function pollJob(job) {
  let after = 0;
  for (;;) {
    if (stoppedJob === job || replacedByNewerTab) return;
    let p;
    try {
      p = await api(`/api/poll?job=${job}&after=${after}&h=${isAway() ? 1 : 0}`);
    } catch (err) {
      if (err.status === 404 || err.status === 401) return;    // job gone (server restarted) or logged out
      await sleep(2000); continue;                              // flaky connection - just try again
    }
    after = p.next;
    updateUsage(p.usage);
    let finished = false;
    p.events.forEach((ev) => { handleEvent(ev); if (ev.type === 'reply' || ev.type === 'error') finished = true; });
    if (p.done || finished) break;     // a reply or error is always the last event - don't wait for another poll
    await sleep(document.hidden ? 3000 : 800);
  }
  sessionStorage.removeItem('beta_job');
}

$('send-btn').addEventListener('click', async () => {
  if (!busy) return send();
  stoppedJob = currentJob;
  try { await api('/api/cancel', { method: 'POST', body: { job: currentJob } }); } catch (e) { /* ignore */ }
  sessionStorage.removeItem('beta_job');
  addNotice('Stopped.');
  setBusy(false);
});

// ---------------------------------------------------------------------------
// Menu + memory panel
// ---------------------------------------------------------------------------
const show = (id) => { const el = $(id); if (el.classList.contains('overlay') && el.classList.contains('hidden')) sfx.play('open'); el.classList.remove('hidden'); };
const hide = (id) => { const el = $(id); if (el.classList.contains('overlay') && !el.classList.contains('hidden')) sfx.play('close'); el.classList.add('hidden'); };
$('menu-btn').addEventListener('click', () => { refreshVoiceMenu(); refreshNotifyMenu(); refreshTermuxMenu(); refreshModelMenu(); refreshK10Menu(); show('menu'); });
$('menu-close').addEventListener('click', () => hide('menu'));
$('menu').addEventListener('click', (e) => { if (e.target === $('menu')) hide('menu'); });
$('memory').addEventListener('click', (e) => { if (e.target === $('memory')) hide('memory'); });
$('memory-close').addEventListener('click', () => hide('memory'));
$('lightbox').addEventListener('click', (e) => { if (e.target === $('lightbox')) hide('lightbox'); });

// ---- text size (Small / Medium / Large) ----
const TEXT_SIZES = [['Small', 0.9], ['Medium', 1], ['Large', 1.18]];
let sizeIdx = Math.min(2, Math.max(0, parseInt(store.get('beta_size') || '1', 10) || 1));
function applyTextSize() {
  document.documentElement.style.setProperty('--ts', TEXT_SIZES[sizeIdx][1]);
  menuRow('m-size-text', 'Text size', TEXT_SIZES[sizeIdx][0]);
}
$('m-size').addEventListener('click', () => { sizeIdx = (sizeIdx + 1) % TEXT_SIZES.length; store.set('beta_size', String(sizeIdx)); applyTextSize(); });
applyTextSize();

// ---- theme: logo colours (dark / light) or classic (ALPHA's original dark / light) ----
let ME = null;          // the account that is logged in (see applyAccount)
const THEMES = [
  { id: 'icon-dark', name: 'Logo colours · Dark', bar: '#001016', icon: 'palette', kind: 'dark', sw: ["#001016", "#35b6d5", "#7fe3ee"] },
  { id: 'icon-light', name: 'Logo colours · Light', bar: '#daf0ff', icon: 'palette', kind: 'light', sw: ["#daf0ff", "#0e6e9e", "#0b6a96"] },
  { id: 'dark', name: 'Classic dark (ALPHA)', bar: '#000e21', icon: 'moon', kind: 'dark', sw: ["#000e21", "#2ab0ff", "#6fd2ff"] },
  { id: 'light', name: 'Classic light', bar: '#e1edfe', icon: 'sun', kind: 'light', sw: ["#e1edfe", "#1469c8", "#0a66bd"] },
  { id: 'midnight', name: 'Midnight purple · Dark', bar: '#11002f', icon: 'palette', kind: 'dark', sw: ["#11002f", "#8b5cf6", "#c4b5fd"] },
  { id: 'forest', name: 'Forest green · Dark', bar: '#001205', icon: 'palette', kind: 'dark', sw: ["#001205", "#2fbf71", "#86efac"] },
  { id: 'sunset', name: 'Sunset amber · Dark', bar: '#1d0600', icon: 'palette', kind: 'dark', sw: ["#1d0600", "#ff8a3d", "#ffc27a"] },
  { id: 'rose', name: 'Rose · Dark', bar: '#22000f', icon: 'palette', kind: 'dark', sw: ["#22000f", "#ec4899", "#f9a8d4"] },
  { id: 'ocean', name: 'Ocean blue · Dark', bar: '#00092e', icon: 'palette', kind: 'dark', sw: ["#00092e", "#3b82f6", "#93c5fd"] },
  { id: 'amoled', name: 'True black · AMOLED', bar: '#000101', icon: 'palette', kind: 'dark', sw: ["#000101", "#4dd0e1", "#a5f3fc"] },
  { id: 'paper', name: 'Paper · Warm light', bar: '#fee7db', icon: 'palette', kind: 'light', sw: ["#fee7db", "#b45309", "#92400e"] },
  { id: 'mint', name: 'Mint · Light', bar: '#d5f6e0', icon: 'palette', kind: 'light', sw: ["#d5f6e0", "#0f8f55", "#0b7344"] },
  { id: 'lavender', name: 'Lavender · Light', bar: '#ece9ff', icon: 'palette', kind: 'light', sw: ["#ece9ff", "#7c3aed", "#6d28d9"] },
  { id: 'crimson', name: 'Crimson · Dark', bar: '#240002', icon: 'palette', kind: 'dark', sw: ["#240002", "#f52d44", "#fdb4b0"] },
  { id: 'gold', name: 'Gold · Dark', bar: '#140c00', icon: 'palette', kind: 'dark', sw: ["#140c00", "#a88417", "#e1c786"] },
  { id: 'lime', name: 'Lime · Dark', bar: '#081100', icon: 'palette', kind: 'dark', sw: ["#081100", "#6c9a02", "#b8d597"] },
  { id: 'indigo', name: 'Indigo · Dark', bar: '#020533', icon: 'palette', kind: 'dark', sw: ["#020533", "#597efa", "#b4c8fc"] },
  { id: 'magenta', name: 'Magenta · Dark', bar: '#1f0018', icon: 'palette', kind: 'dark', sw: ["#1f0018", "#da3cb8", "#f2b2de"] },
  { id: 'graphite', name: 'Graphite · Dark', bar: '#090e13', icon: 'palette', kind: 'dark', sw: ["#090e13", "#7b8b9f", "#c3cad3"] },
  { id: 'sky', name: 'Sky · Light', bar: '#dbf0fe', icon: 'palette', kind: 'light', sw: ["#dbf0fe", "#1a81b5", "#076796"] },
  { id: 'peach', name: 'Peach · Light', bar: '#fee7dc', icon: 'palette', kind: 'light', sw: ["#fee7dc", "#b75a22", "#93491a"] },
];
let themeIdx = Math.max(0, THEMES.findIndex((t) => t.id === (store.get('beta_theme') || 'graphite')));   // default for anyone who hasn't chosen: Graphite (dark)
function applyTheme() {
  const t = THEMES[themeIdx];
  document.documentElement.setAttribute('data-theme', t.id);
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', t.bar);
  menuRow('m-theme-text', 'Theme', t.name.replace(/ · /g, ' ').replace(/\s*\(ALPHA\)/, ''));
  setIcon($('m-theme-icon'), t.icon);
}
function setTheme(id, persist) {
  const i = THEMES.findIndex((t) => t.id === id);
  if (i < 0) return;
  themeIdx = i;
  store.set('beta_theme', THEMES[themeIdx].id);
  // Saved to the account too, so it follows you to any device and never changes anybody else's theme.
  if (persist !== false && ME) api('/api/prefs', { method: 'POST', body: { theme: id } }).catch(() => {});
  const root = document.documentElement;
  root.classList.add('theme-anim'); setTimeout(() => root.classList.remove('theme-anim'), 450);   // smooth cross-fade
  applyTheme();
  if (persist !== false) sfx.play('theme');
}
function openThemes() {
  const body = $('themes-body'); body.textContent = '';
  [['dark', 'Dark themes'], ['light', 'Light themes']].forEach(([kind, title]) => {
    body.appendChild(cardLabel(title));
    THEMES.filter((t) => t.kind === kind).forEach((t) => {
      const b = document.createElement('button'); b.className = 'sheet-item thm-row' + (t.id === THEMES[themeIdx].id ? ' on' : '');
      const sw = document.createElement('span'); sw.className = 'thm-sw';
      t.sw.forEach((c) => { const d = document.createElement('i'); d.style.background = c; sw.appendChild(d); });
      b.appendChild(sw);
      const n = document.createElement('span'); n.className = 'thm-name'; n.textContent = t.name + (t.id === THEMES[themeIdx].id ? '  ✓' : ''); b.appendChild(n);
      b.addEventListener('click', () => { setTheme(t.id); hide('themes'); });
      body.appendChild(b);
    });
  });
  show('themes');
}
$('m-theme').addEventListener('click', () => { hide('menu'); openThemes(); });
$('themes-close').addEventListener('click', () => hide('themes'));
applyTheme();

$('m-voice').addEventListener('click', () => {
  voiceOn = !voiceOn; store.set('beta_voice', voiceOn ? '1' : '0');
  if (!voiceOn) stopSpeaking();
  refreshVoiceMenu();
  sfx.play(voiceOn ? 'on' : 'off');
});

// Sound effects: an on/off row and a Low / Medium / High row.
function refreshSoundMenu() {
  menuRow('m-sound-text', 'Sound effects', sfx.enabled ? 'on' : 'off', sfx.enabled ? 'good' : '');
  menuRow('m-soundvol-text', 'Sound volume', sfx.levelName);
  $('m-soundvol').classList.toggle('dim', !sfx.enabled);
}
$('m-sound').addEventListener('click', () => {
  if (sfx.enabled) { sfx.play('off', true); sfx.setEnabled(false); } else { sfx.setEnabled(true); sfx.play('on', true); }
  refreshSoundMenu();
});
$('m-soundvol').addEventListener('click', () => { if (!sfx.enabled) { sfx.setEnabled(true); } sfx.cycleLevel(); refreshSoundMenu(); });
refreshSoundMenu();

// ---------------------------------------------------------------------------
// File download cards, Termux approval cards, and "only one live tab"
// ---------------------------------------------------------------------------
(function injectCardStyles() {
  const st = document.createElement('style');
  st.textContent = `
    .msg.filecard, .msg.termcard { max-width: 94%; }
    .cardtitle { font-weight: 600; margin-bottom: 6px; }
    .fc-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; margin-top: 6px; border-radius: 12px;
              border: 1px solid rgba(127,127,127,.35); background: rgba(127,127,127,.10); }
    .fc-row svg { width: 22px; height: 22px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; }
    .fc-name { font-weight: 600; word-break: break-all; }
    .fc-size { opacity: .7; font-size: .85em; }
    .fc-btn { padding: 9px 14px; border-radius: 10px; border: 1px solid rgba(127,127,127,.55); background: rgba(127,127,127,.18);
              color: inherit; font: inherit; cursor: pointer; }
    .fc-btn.primary { background: rgba(30,150,255,.28); border-color: rgba(30,150,255,.7); font-weight: 600; }
    .fc-btn[disabled] { opacity: .45; }
    .fc-grow { flex: 1; min-width: 0; }
    .tc-cmd { font-family: ui-monospace, monospace; font-size: .88em; white-space: pre-wrap; word-break: break-all;
              padding: 10px; border-radius: 10px; background: rgba(0,0,0,.4); margin: 8px 0; }
    .tc-actions { display: flex; gap: 8px; }
    .tc-status { opacity: .85; font-size: .9em; margin-top: 8px; }
    .tc-out { font-family: ui-monospace, monospace; font-size: .82em; white-space: pre-wrap; word-break: break-all;
              max-height: 40vh; overflow: auto; padding: 8px; margin-top: 6px; border-radius: 8px; background: rgba(0,0,0,.4); }
  `;
  document.head.appendChild(st);
})();

function fmtBytes(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }

function addFiles(p) {
  if (!p || !p.files || !p.files.length) return;
  const card = document.createElement('div');
  card.className = 'msg ai filecard';
  const t = document.createElement('div'); t.className = 'cardtitle'; t.textContent = p.files.length > 1 ? 'Files ready to download' : 'File ready to download';
  card.appendChild(t);
  p.files.forEach((f) => {
    const row = document.createElement('div'); row.className = 'fc-row';
    const ic = document.createElement('span'); ic.innerHTML = iconSvg('file'); row.appendChild(ic);
    const info = document.createElement('div'); info.className = 'fc-grow';
    const nm = document.createElement('div'); nm.className = 'fc-name'; nm.textContent = f.name; info.appendChild(nm);
    const sz = document.createElement('div'); sz.className = 'fc-size'; sz.textContent = fmtBytes(f.size || 0); info.appendChild(sz);
    row.appendChild(info);
    const btn = document.createElement('button'); btn.className = 'fc-btn primary'; btn.textContent = 'Download';
    btn.addEventListener('click', () => { window.location.href = '/api/file/' + encodeURIComponent(f.id); });   // sent as an attachment: saves, doesn't navigate away
    row.appendChild(btn);
    card.appendChild(row);
  });
  const note = document.createElement('div'); note.className = 'tc-status'; note.textContent = 'Files are kept only for a short while - download it soon.';
  card.appendChild(note);
  addEl(card);
}

function cardLabel(text) { const d = document.createElement('div'); d.className = 'cardlabel'; d.textContent = text; return d; }

function addTermuxAsk(p) {
  const card = document.createElement('div');
  card.className = 'msg ai termcard';
  card.dataset.termId = p.id;
  const t = document.createElement('div'); t.className = 'cardtitle'; t.textContent = 'B.E.T.A. needs your permission to use Termux';
  card.appendChild(t);
  card.appendChild(cardLabel('What it wants to do'));
  const why = document.createElement('div'); why.textContent = p.explanation || '(no explanation given)'; card.appendChild(why);
  card.appendChild(cardLabel('The exact command'));
  const cmd = document.createElement('div'); cmd.className = 'tc-cmd'; cmd.textContent = p.command; card.appendChild(cmd);
  const actions = document.createElement('div'); actions.className = 'tc-actions';
  const run = document.createElement('button'); run.className = 'fc-btn primary'; run.textContent = 'Accept';
  const deny = document.createElement('button'); deny.className = 'fc-btn'; deny.textContent = 'Reject';
  actions.appendChild(run); actions.appendChild(deny); card.appendChild(actions);
  const status = document.createElement('div'); status.className = 'tc-status'; status.textContent = 'Nothing runs until you tap Accept.'; card.appendChild(status);
  const decide = async (approve) => {
    run.disabled = deny.disabled = true;
    try {
      await api('/api/term/decide', { method: 'POST', body: { id: p.id, approve } });
      status.textContent = approve ? 'Accepted - waiting for Termux...' : 'Rejected.';
    } catch (e) {
      status.textContent = e.status === 410 ? 'This request has expired.' : (e.message || "Couldn't send your answer.");
    }
  };
  run.addEventListener('click', () => decide(true));
  deny.addEventListener('click', () => decide(false));
  addEl(card);
}

function addTermuxResult(p) {
  const card = document.querySelector('[data-term-id="' + p.id + '"]');
  if (!card) return;
  card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  const status = card.querySelector('.tc-status');
  const done = p.status === 'done';
  if (status) {
    status.textContent = done ? ('Finished - exit code ' + p.exit_code + (p.timed_out ? ' (stopped at the time limit)' : '') + '.')
      : p.status === 'denied' ? 'Rejected - nothing ran.'
      : p.status === 'expired' ? 'No answer in time - nothing ran.'
      : "Termux didn't report back - it may or may not have run.";
  }
  if (done && p.output) { const out = document.createElement('div'); out.className = 'tc-out'; out.textContent = p.output; card.appendChild(out); }
}

// Is the Termux bridge set up and is the script running? Shown in the menu.
async function refreshTermuxMenu() {
  const item = $('m-termux');
  try {
    const s = await api('/api/term/status');
    if (!s.enabled) { item.classList.add('hidden'); return; }
    item.classList.remove('hidden');
    menuRow('m-termux-text', 'Termux', s.connected ? 'connected' : 'not running', s.connected ? 'good' : 'dim');
  } catch (e) { item.classList.add('hidden'); }
}
$('m-termux').addEventListener('click', refreshTermuxMenu);

// Only one live B.E.T.A. tab: opening another (for example by tapping a notification) takes over, and this one steps aside.
let replacedByNewerTab = false;
(function oneLiveTab() {
  let ch = null;
  try { ch = new BroadcastChannel('beta-tabs'); } catch (e) { return; }
  const me = Math.random().toString(36).slice(2);
  ch.onmessage = (m) => {
    if (!m.data || m.data.type !== 'takeover' || m.data.id === me || replacedByNewerTab) return;
    replacedByNewerTab = true;
    const ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;background:rgba(5,26,34,.97);color:#fff;font:16px/1.5 system-ui,sans-serif';
    const box = document.createElement('div');
    box.innerHTML = '<div style="font-size:20px;font-weight:700;margin-bottom:8px">B.E.T.A. moved to a newer tab</div>' +
      '<div style="opacity:.8;margin-bottom:18px">This tab stopped updating so the two do not clash. You can close it.</div>';
    const btn = document.createElement('button');
    btn.textContent = 'Use this tab again';
    btn.style.cssText = 'padding:10px 18px;border-radius:10px;border:1px solid #fff;background:transparent;color:#fff;font:inherit';
    btn.onclick = () => location.reload();
    box.appendChild(btn); ov.appendChild(box); document.body.appendChild(ov);
  };
  ch.postMessage({ type: 'takeover', id: me });
})();

// ---------------------------------------------------------------------------
// v2.4: styles, previews, K-10 cards, model picker, Gemini traffic, K-10 mail screens
// ---------------------------------------------------------------------------
(function injectMoreStyles() {
  const st = document.createElement('style');
  st.textContent = `
    #menu .menu-sheet { display: flex; flex-direction: column; max-height: 86vh; overflow: hidden; }
    #menu .menu-scroll { overflow-y: auto; flex: 1 1 auto; min-height: 0; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
    #menu .menu-sheet .sheet-close { flex: none; margin-top: 8px; }
    .wordmark { display: block; width: auto; margin: 0 auto; filter: drop-shadow(0 0 5px rgba(90,200,255,.40)); }
    .wm-big { height: 38px; } .wm-small { height: 20px; margin: 0; }
    .fc-btn.danger { background: rgba(231,76,60,.28); border-color: rgba(231,76,60,.85); }
    .help-sec { font-weight: 700; margin: 14px 0 4px; } .help-it { padding: 6px 0; border-bottom: 1px solid rgba(127,127,127,.2); }
    .help-st { font-size: .8em; opacity: .75; margin-left: 6px; } .help-try { opacity: .7; font-size: .88em; }
    .chip.vid .name::before { content: '🎬 '; }
    .user-actions { display: flex; justify-content: flex-end; margin-top: 4px; }
    .user-copy { background: none; border: 0; color: inherit; opacity: .55; padding: 2px 4px; cursor: pointer; line-height: 0; }
    .user-copy:active { opacity: 1; }
    .user-copy svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; }
    .msg-actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .btn-primary svg { width: 18px; height: 18px; vertical-align: -3px; margin-right: 6px; fill: none; stroke: currentColor; stroke-width: 1.8; }
    .cardlabel { font-size: .75em; letter-spacing: .05em; text-transform: uppercase; opacity: .65; margin-top: 10px; }
    .pv-frame { width: 100%; height: 340px; border: 1px solid rgba(127,127,127,.35); border-radius: 12px; background: #fff; display: block; margin-top: 6px; }
    .pv-full { position: fixed; inset: 0; z-index: 9000; background: rgba(0,0,0,.92); display: flex; flex-direction: column; }
    .pv-full iframe { flex: 1; border: 0; background: #fff; width: 100%; }
    .pv-bar { display: flex; gap: 8px; padding: 10px; padding-top: calc(10px + env(safe-area-inset-top, 0px)); }
    .dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; background: #888; flex: none; }
    .dot.ok { background: #2ecc71; } .dot.slow { background: #f1c40f; } .dot.limited { background: #e67e22; }
    .dot.overloaded, .dot.timeout, .dot.error { background: #e74c3c; }
    .tr-banner { padding: 10px 12px; border-radius: 12px; font-weight: 600; margin-bottom: 8px; background: rgba(127,127,127,.16); }
    .tr-banner.heavy { background: rgba(231,76,60,.28); } .tr-banner.busy, .tr-banner.quota { background: rgba(230,126,34,.28); }
    .tr-banner.slow { background: rgba(241,196,15,.25); } .tr-banner.ok { background: rgba(46,204,113,.22); }
    .tr-row { padding: 8px 4px; border-bottom: 1px solid rgba(127,127,127,.25); }
    .tr-head { display: flex; align-items: center; gap: 8px; } .tr-name { font-weight: 600; flex: 1; } .tr-ms { opacity: .7; font-size: .85em; }
    .tr-hist { display: flex; gap: 3px; margin-top: 5px; flex-wrap: wrap; } .tr-hist .dot { width: 7px; height: 7px; }
    .tr-sub { opacity: .75; font-size: .85em; margin-top: 2px; }
    .mdl-row { display: block; width: 100%; text-align: left; } .mdl-row.on { outline: 2px solid rgba(30,150,255,.8); border-radius: 12px; }
    .mdl-sub { opacity: .7; font-size: .85em; display: block; }
    .k10-tabs { display: flex; gap: 8px; margin: 4px 0 10px; }
    .k10-item { display: block; width: 100%; text-align: left; padding: 10px 12px; margin-bottom: 8px; border-radius: 12px; color: inherit; font: inherit;
                border: 1px solid rgba(127,127,127,.35); background: rgba(127,127,127,.10); }
    .k10-item.new { border-color: rgba(30,150,255,.85); }
    .k10-subj { font-weight: 600; } .k10-meta { opacity: .7; font-size: .82em; } .k10-prev { opacity: .85; font-size: .9em; margin-top: 3px; }
    .k10-text { white-space: pre-wrap; word-break: break-word; padding: 10px; border-radius: 10px; background: rgba(0,0,0,.35); margin: 6px 0; max-height: 42vh; overflow: auto; }
    .k10-field { width: 100%; box-sizing: border-box; padding: 10px; margin: 6px 0; border-radius: 10px; border: 1px solid rgba(127,127,127,.5);
                 background: rgba(127,127,127,.12); color: inherit; font: inherit; }
  `;
  document.head.appendChild(st);
})();

function agoText(sec) {
  if (sec < 60) return 'just now';
  if (sec < 3600) return Math.round(sec / 60) + ' min ago';
  if (sec < 86400) return Math.round(sec / 3600) + ' h ago';
  return Math.round(sec / 86400) + ' d ago';
}

// ---- HTML preview card (B.E.T.A.'s mockups and blueprints). The page runs in a locked box: no internet, no access to this app.
function addPreview(p) {
  const card = document.createElement('div');
  card.className = 'msg ai filecard';
  const t = document.createElement('div'); t.className = 'cardtitle'; t.textContent = 'Preview: ' + (p.title || 'blueprint');
  card.appendChild(t);
  const mk = () => {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts');            // no same-origin, no forms, no popups, no top navigation
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.src = '/api/preview/' + encodeURIComponent(p.id);
    return f;
  };
  const frame = mk(); frame.className = 'pv-frame'; card.appendChild(frame);
  const row = document.createElement('div'); row.className = 'tc-actions'; row.style.marginTop = '8px';
  const full = document.createElement('button'); full.className = 'fc-btn primary'; full.textContent = 'Full screen';
  const dl = document.createElement('button'); dl.className = 'fc-btn'; dl.textContent = 'Download .html';
  full.addEventListener('click', () => {
    const ov = document.createElement('div'); ov.className = 'pv-full';
    const bar = document.createElement('div'); bar.className = 'pv-bar';
    const close = document.createElement('button'); close.className = 'fc-btn primary'; close.textContent = 'Close';
    close.addEventListener('click', () => ov.remove());
    bar.appendChild(close); ov.appendChild(bar); ov.appendChild(mk()); document.body.appendChild(ov);
  });
  dl.addEventListener('click', () => { window.location.href = '/api/file/' + encodeURIComponent(p.id); });
  row.appendChild(full); row.appendChild(dl); card.appendChild(row);
  const note = document.createElement('div'); note.className = 'tc-status';
  note.textContent = 'A locked preview: it has no internet and cannot reach your account. Kept for a short while.';
  card.appendChild(note);
  addEl(card);
}

// ---- K-10: B.E.T.A. wants to mail ALPHA (you read the exact message, then Accept or Reject)
function addK10Ask(p) {
  const card = document.createElement('div');
  card.className = 'msg ai termcard';
  card.dataset.k10Id = p.id;
  const t = document.createElement('div'); t.className = 'cardtitle'; t.textContent = 'B.E.T.A. wants to mail ALPHA (K-10)';
  card.appendChild(t);
  card.appendChild(cardLabel('Why')); const why = document.createElement('div'); why.textContent = p.explanation || '(no reason given)'; card.appendChild(why);
  card.appendChild(cardLabel('Subject')); const sj = document.createElement('div'); sj.textContent = p.subject || '(none)'; card.appendChild(sj);
  card.appendChild(cardLabel('Exactly what will be sent'));
  const body = document.createElement('div'); body.className = 'k10-text'; body.textContent = p.body || '(empty)'; card.appendChild(body);
  if (p.attachment) { card.appendChild(cardLabel('Attached file')); const a = document.createElement('div'); a.textContent = p.attachment.name + ' (' + fmtBytes(p.attachment.size) + ')'; card.appendChild(a); }
  const actions = document.createElement('div'); actions.className = 'tc-actions'; actions.style.marginTop = '10px';
  const yes = document.createElement('button'); yes.className = 'fc-btn primary'; yes.textContent = 'Accept';
  const no = document.createElement('button'); no.className = 'fc-btn'; no.textContent = 'Reject';
  actions.appendChild(yes); actions.appendChild(no); card.appendChild(actions);
  const status = document.createElement('div'); status.className = 'tc-status'; status.textContent = 'Nothing is sent until you tap Accept.'; card.appendChild(status);
  const decide = async (approve) => {
    yes.disabled = no.disabled = true;
    try { await api('/api/k10/decide', { method: 'POST', body: { id: p.id, approve } }); status.textContent = approve ? 'Accepted - sending...' : 'Rejected.'; }
    catch (e) { status.textContent = e.status === 410 ? 'This request has expired.' : (e.message || "Couldn't send your answer."); }
  };
  yes.addEventListener('click', () => decide(true)); no.addEventListener('click', () => decide(false));
  addEl(card);
}
function addK10Result(p) {
  const card = document.querySelector('[data-k10-id="' + p.id + '"]');
  if (!card) return;
  card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  const st = card.querySelector('.tc-status');
  if (st) st.textContent = p.status === 'sent' ? 'Sent to ALPHA.' : p.status === 'rejected' ? 'Rejected - nothing was sent.'
    : p.status === 'expired' ? 'No answer in time - nothing was sent.' : ('Could not send: ' + (p.detail || 'unknown problem'));
}

// ---- choose the model by hand
const shortModel = (m) => String(m || '').replace(/^groq:/, '').replace(/^gemini-/, '').replace(/^[^/]+\//, '');
async function refreshModelMenu() {
  try {
    const d = await api('/api/models');
    menuRow('m-model-text', 'Model', d.forced ? shortModel(d.active) : 'Auto');
    return d;
  } catch (e) { menuRow('m-model-text', 'Model', 'Auto'); return null; }
}
async function openModels() {
  const body = $('models-body'); body.textContent = 'Loading…'; show('models');
  const d = await refreshModelMenu();
  if (!d) { body.textContent = "Couldn't load the models. Try again."; return; }
  body.textContent = '';
  const rows = [{ id: 'auto', title: 'Automatic (recommended)', sub: 'B.E.T.A. uses the best model that still has quota left and switches by itself.', on: !d.forced }];
  let extraHeader = false, groqHeader = false;
  const groqNames = d.models.filter((m) => m.provider === 'groq' && !m.groq_extra).map((m) => shortModel(m.model));
  d.models.forEach((m) => {
    const isGroq = m.provider === 'groq';
    if (m.extra && !extraHeader) { extraHeader = true; rows.push({ header: 'Smarter models - for coding and hard problems. Used only when you pick them.' }); }
    if (isGroq && !groqHeader) {
      groqHeader = true;
      rows.push({ header: 'Groq - free backups. Each model has its own daily limit, and B.E.T.A. skips one that has run out.' });
      rows.push({ id: 'groq', title: 'Groq - automatic order', sub: groqNames.join(' → '), on: d.forced === 'groq' });
    }
    const id = isGroq ? 'groq:' + m.model : m.model;
    rows.push({ id, title: shortModel(m.model) + (m.groq_extra ? ' (preview)' : ''),
      sub: m.limit == null ? m.used + ' used today' : (m.remaining <= 0 ? 'used up for today' : m.remaining + ' of ' + m.limit + ' left today'),
      on: d.forced === id });
  });
  rows.forEach((r) => {
    if (r.header) { body.appendChild(cardLabel(r.header)); return; }
    const b = document.createElement('button'); b.className = 'sheet-item mdl-row' + (r.on ? ' on' : '');
    const a = document.createElement('span'); a.textContent = r.title + (r.on ? '  ✓' : ''); b.appendChild(a);
    const c = document.createElement('span'); c.className = 'mdl-sub'; c.textContent = r.sub; b.appendChild(c);
    b.addEventListener('click', async () => {
      try { await api('/api/model', { method: 'POST', body: { model: r.id } }); toast(r.id === 'auto' ? 'Automatic model choice' : 'Using ' + shortModel(r.id)); hide('models'); refreshModelMenu(); }
      catch (e) { toast(e.message || "Couldn't switch the model.", true); }
    });
    body.appendChild(b);
  });
}
$('m-model-pick').addEventListener('click', () => { hide('menu'); openModels(); });
$('models-close').addEventListener('click', () => hide('models'));

// ---- System report: every check is its own row (waiting dot -> spinner -> tick / warning / cross) ----
let srRun = 0, srRunning = false;
const srMk = (tag, cls, text) => { const d = document.createElement(tag); if (cls) d.className = cls; if (text !== undefined) d.textContent = text; return d; };
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('No answer in time')), ms))]);
const R = (state, detail, hint, ms) => ({ state, detail, hint: hint || '', ms: ms || 0 });

// Checks that can only be made on this phone itself (the server can't see its clipboard, microphone or camera)
const SR_DEVICE = [
  { id: 'd-version', label: 'App files are up to date', run: async (srv) => {
    if (!srv || !srv.version) return R('off', "Couldn't read the server's release number");
    return CLIENT_VERSION === srv.version ? R('ok', 'Running release ' + CLIENT_VERSION)
      : R('warn', 'This phone has release ' + CLIENT_VERSION + ', the server has ' + srv.version, 'Close the app and open it again, or open /reset on the site.');
  } },
  { id: 'd-conn', label: 'Connection to B.E.T.A.', run: async () => {
    const t0 = performance.now();
    const res = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin' });
    const ms = Math.round(performance.now() - t0);
    if (!res.ok) return R('fail', 'The server answered with an error (' + res.status + ')', '', ms);
    return R(ms > 2500 ? 'slow' : 'ok', ms > 2500 ? 'Connected, but slowly' : 'Connected', ms > 2500 ? 'Your mobile signal may be weak.' : '', ms);
  } },
  { id: 'd-clip', label: 'Paste button (clipboard)', run: async () => {
    if (NATIVE) return nativePlugin('Clipboard') ? R('ok', "The phone's clipboard is ready")
      : R('fail', 'Missing from this version of the app (' + nativeInfo() + ')', 'Install the newest APK.');
    return navigator.clipboard && (navigator.clipboard.read || navigator.clipboard.readText) ? R('ok', 'Browser clipboard available')
      : R('warn', "This browser can't read the clipboard", 'Long-press the message box and choose Paste.');
  } },
  { id: 'd-mic', label: 'Voice input (microphone)', run: async () => {
    if (NATIVE) {
      const sp = nativePlugin('SpeechRecognition');
      if (!sp) return R('fail', 'Missing from this version of the app (' + nativeInfo() + ')', 'Install the newest APK.');
      try {
        const av = await sp.available();
        if (!av || !av.available) return R('fail', 'This phone has no speech recognition service', 'Use the microphone on your keyboard instead.');
        const p = await sp.checkPermissions();
        return p && p.speechRecognition === 'granted' ? R('ok', 'Allowed and ready')
          : R('warn', 'Not allowed yet', 'The phone will ask the first time you tap the microphone.');
      } catch (e) { return R('warn', "Couldn't check: " + ((e && e.message) || 'unknown problem')); }
    }
    return Recognition ? R('ok', 'Browser voice input available') : R('off', "Not available in this browser (use your keyboard's microphone)");
  } },
  { id: 'd-cam', label: 'Camera and video', run: async () => {
    try {
      if (navigator.permissions && navigator.permissions.query) {
        const p = await navigator.permissions.query({ name: 'camera' });
        if (p.state === 'granted') return R('ok', 'Camera allowed');
        if (p.state === 'denied') return R('fail', 'Camera is blocked for B.E.T.A.', 'Allow Camera for B.E.T.A. in the phone settings.');
        return R('ok', 'Will ask the first time you use Take photo');
      }
    } catch (e) { /* some phones refuse the question */ }
    return R('off', "Can't be checked from here", 'Tap the paperclip and try Take photo.');
  } },
];

function srGlyph(state) {
  const g = srMk('span', 'sr-ico ' + state);
  if (state === 'run') g.appendChild(srMk('i', 'sr-spin'));
  else if (state === 'wait') g.appendChild(srMk('i', 'sr-wait'));
  else if (state === 'off') g.textContent = '–';
  else g.innerHTML = iconSvg(state === 'ok' ? 'check' : state === 'fail' ? 'x' : 'alert');
  return g;
}
function srSetRow(row, state, detail, ms, hint) {
  row.className = 'sr-row ' + state;
  const old = row.querySelector('.sr-ico'); row.replaceChild(srGlyph(state), old);
  row.querySelector('.sr-detail').textContent = detail;
  row.querySelector('.sr-ms').textContent = ms ? (ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms') : '';
  const h = row.querySelector('.sr-hint'); h.textContent = hint || ''; h.classList.toggle('hidden', !hint);
}
function srBuildRow(label) {
  const row = srMk('div', 'sr-row wait');
  row.appendChild(srGlyph('wait'));
  const main = srMk('div', 'sr-main');
  main.appendChild(srMk('div', 'sr-name', label));
  main.appendChild(srMk('div', 'sr-detail', 'Waiting…'));
  main.appendChild(srMk('div', 'sr-hint hidden'));
  row.appendChild(main);
  row.appendChild(srMk('span', 'sr-ms'));
  return row;
}
function srSummary(banner, counts, total, done, finished) {
  const c = counts;
  banner.className = 'sr-banner ' + (!finished ? 'running' : c.fail ? 'bad' : (c.warn || c.slow) ? 'mixed' : 'good');
  if (!finished) { banner.textContent = 'Checking… ' + done + ' of ' + total + ' done'; return; }
  const parts = [];
  const working = c.ok + c.slow;
  if (working) parts.push(working + ' working');
  if (c.slow) parts.push(c.slow + ' slow');
  if (c.warn) parts.push(c.warn + (c.warn === 1 ? ' warning' : ' warnings'));
  if (c.fail) parts.push(c.fail + ' failed');
  if (c.off) parts.push(c.off + ' not set up');
  banner.textContent = (c.fail ? 'Problems found - ' : (c.warn || c.slow) ? 'Mostly working - ' : 'All good - ') + parts.join(' · ');
}
async function runSystemReport(full) {
  srRunning = true; const token = ++srRun;           // starting a check while another is running simply replaces it
  const quick = $('traffic-refresh'), fullBtn = $('traffic-full'), body = $('traffic-body'), note = $('traffic-note');
  [quick, fullBtn].forEach((b) => { b.disabled = false; b.classList.remove('busy'); });
  quick.textContent = 'Quick check'; fullBtn.textContent = 'Full check';
  const pressed = full ? fullBtn : quick; pressed.classList.add('busy'); pressed.textContent = 'Checking…';
  body.textContent = ''; note.textContent = '';
  const banner = $('traffic-banner'); banner.className = 'sr-banner running'; banner.textContent = 'Getting ready…';
  const jobs = [];                                     // {row, run: async () => result}
  const addGroup = (title) => body.appendChild(cardLabel(title));
  let srv = null, plan = [];
  try { plan = await withTimeout(api('/api/system/plan' + (full ? '?full=1' : '')), 20000); srv = plan; plan = plan.checks || []; }
  catch (e) { banner.className = 'sr-banner bad'; banner.textContent = "Couldn't reach B.E.T.A.'s server: " + (e.message || 'no answer'); }
  if (token !== srRun) return;
  addGroup('This phone');
  SR_DEVICE.forEach((d) => { const row = srBuildRow(d.label); body.appendChild(row); jobs.push({ row, run: () => d.run(srv) }); });
  let group = '';
  plan.forEach((c) => {
    if (c.group !== group) { group = c.group; addGroup(group); }
    const row = srBuildRow(c.label); body.appendChild(row);
    jobs.push({ row, run: () => api('/api/system/run?id=' + encodeURIComponent(c.id)) });
  });
  const counts = { ok: 0, slow: 0, warn: 0, fail: 0, off: 0 };
  let done = 0, next = 0;
  srSummary(banner, counts, jobs.length, 0, false);
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      if (token !== srRun) return;
      srSetRow(job.row, 'run', 'Checking…');
      let r;
      try { r = await withTimeout(job.run(), 35000); }
      catch (e) { r = R('fail', (e && e.message) || "The check didn't finish", 'Try the report again.'); }
      if (token !== srRun) return;
      const st = counts[r.state] !== undefined ? r.state : 'fail';
      counts[st]++; done++;
      srSetRow(job.row, st, r.detail || '', r.ms, r.hint);
      srSummary(banner, counts, jobs.length, done, false);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (token !== srRun) return;
  srSummary(banner, counts, jobs.length, done, true);
  note.textContent = 'Checked at ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + (full ? ' · full check' : ' · quick check (the full check adds search and image generation)');
  [quick, fullBtn].forEach((b) => { b.disabled = false; b.classList.remove('busy'); });
  quick.textContent = 'Quick check'; fullBtn.textContent = 'Full check';
  srRunning = false;
}
function closeTraffic() {
  srRun++;                                              // anything still running is ignored from now on
  if (srRunning) { srRunning = false; const q = $('traffic-refresh'), f = $('traffic-full'); [q, f].forEach((b) => { b.disabled = false; b.classList.remove('busy'); }); q.textContent = 'Quick check'; f.textContent = 'Full check'; }
  hide('traffic');
}
$('m-traffic').addEventListener('click', () => {            // opening the report starts nothing: choose Quick or Full
  hide('menu'); show('traffic');
  if (!srRunning && !$('traffic-body').children.length) {
    $('traffic-banner').className = 'sr-banner hidden';
    const d = srMk('div', 'empty', 'Nothing is running. Tap Quick check for a fast look, or Full check to test everything (search and image generation too).');
    $('traffic-body').appendChild(d); $('traffic-note').textContent = '';
  }
});
$('traffic-refresh').addEventListener('click', () => runSystemReport(false));
$('traffic-full').addEventListener('click', () => runSystemReport(true));
$('traffic-close').addEventListener('click', closeTraffic);

// ---- K-10 mail screens
async function refreshK10Menu() {
  const item = $('m-k10');
  try {
    const d = await api('/api/k10/info');
    if (!d.enabled) { item.classList.add('hidden'); return; }
    item.classList.remove('hidden');
    $('menu-btn').classList.toggle('dot', !!d.new);
    menuRow('m-k10-text', 'K-10 mail', d.ready === false ? 'reconnecting…' : (d.new ? d.new + ' new' : ''), d.new ? 'accent' : '');
  } catch (e) { item.classList.add('hidden'); }
}
// Press and hold (about half a second) on touch screens, or right-click / Android's own long-press with a mouse.
function attachLongPress(el, fn) {
  let timer = null, sx = 0, sy = 0;
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const fire = () => { el._lp = true; setTimeout(() => { el._lp = false; }, 700); try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) { /* ignore */ } fn(); };
  el.addEventListener('touchstart', (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; cancel(); timer = setTimeout(() => { timer = null; fire(); }, 480); }, { passive: true });
  el.addEventListener('touchmove', (e) => { const t = e.touches[0]; if (Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10) cancel(); }, { passive: true });
  ['touchend', 'touchcancel'].forEach((ev) => el.addEventListener(ev, cancel));
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!el._lp) fire(); });
}

// A small pop-up menu next to the thing you pressed. items: [{ label, icon, danger, run }]
function popMenu(anchor, items) {
  const old = document.getElementById('pop-ov'); if (old) old.remove();
  const ov = document.createElement('div'); ov.id = 'pop-ov'; ov.className = 'pop-ov';
  const card = document.createElement('div'); card.className = 'pop';
  const opened = Date.now();
  const close = () => ov.remove();
  items.forEach((it) => {
    const b = document.createElement('button'); b.type = 'button'; if (it.danger) b.className = 'danger';
    const ic = document.createElement('span'); setIcon(ic, it.icon); b.appendChild(ic);
    b.appendChild(document.createTextNode(it.label));
    b.addEventListener('click', (e) => { e.stopPropagation(); close(); it.run(); });
    card.appendChild(b);
  });
  ov.appendChild(card);
  ov.addEventListener('click', () => { if (Date.now() - opened > 350) close(); });      // ignore the finger lifting from the press
  document.body.appendChild(ov);
  sfx.play('pop');
  const r = anchor.getBoundingClientRect(), vh = window.innerHeight, ch = card.offsetHeight || 110;
  let top = r.bottom + 6; if (top + ch > vh - 12) top = Math.max(12, r.top - ch - 6);
  card.style.top = top + 'px';
  card.style.left = Math.max(12, Math.min(r.left + 12, window.innerWidth - card.offsetWidth - 12)) + 'px';
}
async function k10Resend(m, tab) {
  try {
    const r = await api('/api/k10/resend', { method: 'POST', body: { id: m.id } });
    if (r.kind === 'to_alpha') { toast('Sent to ALPHA again'); k10Tab('sent'); return; }
    hide('k10');
    if (r.files && r.files.length) addFiles({ files: r.files });
    $('input').value = r.text; autosize();
    if (busy) toast('B.E.T.A. is busy - the mail is in your message box; send it when ready.', true); else send();
  } catch (e) { toast(e.message || "Couldn't send it again.", true); }
}
function k10Pop(m, tab, el) {
  popMenu(el, [
    tab === 'inbox'
      ? { label: 'Resend to B.E.T.A.', icon: 'send', run: () => k10Resend(m, tab) }
      : { label: 'Resend to ALPHA', icon: 'send', run: () => k10Resend(m, tab) },
    { label: 'Delete', icon: 'trash', danger: true, run: async () => {
        const ok = await askConfirm('Delete this message?', 'It is removed from your mail list. ALPHA keeps his own copy.', 'Delete');
        if (!ok) return;
        try { await api('/api/k10/delete', { method: 'POST', body: { id: m.id } }); toast('Deleted'); k10Tab(tab); refreshK10Menu(); }
        catch (e) { toast(e.message || "Couldn't delete it.", true); }
      } },
  ]);
}

// New mail from ALPHA while the app is open: a short alert and a dot on the menu button. (When the app is closed, the
// phone gets a notification instead - see the notification code above.)
let k10Seen = null, k10Timer = null;
async function k10Watch() {
  if (document.hidden || (ME && !ME.owner)) return;
  try {
    const d = await api('/api/k10/info');
    if (!d.enabled || d.new == null) return;
    $('menu-btn').classList.toggle('dot', d.new > 0);
    if (k10Seen != null && d.new > k10Seen) {
      toast('New mail from ALPHA - open Menu, then K-10 mail', false, 4500);
      sfx.play('mail');
      try { if (navigator.vibrate) navigator.vibrate([40, 60, 40]); } catch (e) { /* ignore */ }
    }
    k10Seen = d.new;
  } catch (e) { /* offline or K-10 not set up: stay quiet */ }
}
function startK10Watch() {
  if (k10Timer) return;
  k10Watch();
  k10Timer = setInterval(k10Watch, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) k10Watch(); });
}
function k10Time(ts) { return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
async function k10Tab(tab) {
  const body = $('k10-body'); body.textContent = 'Loading…';
  if (tab === 'compose') return k10Compose();
  try {
    const d = await api('/api/k10/list?box=' + tab);
    body.textContent = '';
    if (!d.messages.length) { body.textContent = tab === 'inbox' ? 'No mail from ALPHA yet.' : 'Nothing sent yet.'; return; }
    d.messages.forEach((m) => {
      const b = document.createElement('button'); b.className = 'k10-item' + (m.state === 'new' && tab === 'inbox' ? ' new' : '');
      const s1 = document.createElement('div'); s1.className = 'k10-subj'; s1.textContent = m.subject || '(no subject)'; b.appendChild(s1);
      const s2 = document.createElement('div'); s2.className = 'k10-meta';
      s2.textContent = (tab === 'inbox' ? 'From ALPHA' : 'To ALPHA') + ' · ' + k10Time(m.ts) + ' · ' + m.state + (m.attachment ? ' · file: ' + m.attachment.name : ''); b.appendChild(s2);
      if (m.preview) { const s3 = document.createElement('div'); s3.className = 'k10-prev'; s3.textContent = m.preview; b.appendChild(s3); }
      b.addEventListener('click', () => { if (b._lp) return; k10Open(m.id, tab); });
      attachLongPress(b, () => k10Pop(m, tab, b));           // press and hold: Resend or Delete
      body.appendChild(b);
    });
  } catch (e) {
    body.textContent = (e.message || "Couldn't open the mailbox.") + ' ';
    const retry = document.createElement('button'); retry.className = 'fc-btn'; retry.textContent = 'Try again now';
    retry.addEventListener('click', async () => { retry.disabled = true; try { await api('/api/k10/retry', { method: 'POST', body: {} }); } catch (err) { /* ignore */ } setTimeout(() => k10Tab(tab), 2500); });
    body.appendChild(document.createElement('br')); body.appendChild(retry);
  }
}
async function k10Open(id, tab) {
  const body = $('k10-body'); body.textContent = 'Loading…';
  try {
    const m = await api('/api/k10/msg/' + encodeURIComponent(id));
    body.textContent = '';
    const meta = document.createElement('div'); meta.className = 'k10-meta';
    meta.textContent = (m.from === 'beta' ? 'From B.E.T.A.' : 'From ALPHA') + ' to ' + (m.to === 'beta' ? 'B.E.T.A.' : 'ALPHA') + ' · ' + k10Time(m.ts) + ' · ' + m.state; body.appendChild(meta);
    const sj = document.createElement('div'); sj.className = 'k10-subj'; sj.textContent = m.subject || '(no subject)'; sj.style.marginTop = '6px'; body.appendChild(sj);
    const tx = document.createElement('div'); tx.className = 'k10-text'; tx.textContent = m.body || '(empty)'; body.appendChild(tx);
    if (m.attachment) {
      body.appendChild(cardLabel('Attached file: ' + m.attachment.name));
      const at = document.createElement('div'); at.className = 'k10-text'; at.textContent = m.attachment.text.slice(0, 6000) + (m.attachment.text.length > 6000 ? '\n…(cut off here; the full file is saved when you accept)' : ''); body.appendChild(at);
    }
    const row = document.createElement('div'); row.className = 'tc-actions'; row.style.marginTop = '10px';
    const back = document.createElement('button'); back.className = 'fc-btn'; back.textContent = 'Back'; back.addEventListener('click', () => k10Tab(tab));
    if (m.to === 'beta' && m.state === 'new') {
      const yes = document.createElement('button'); yes.className = 'fc-btn primary'; yes.textContent = 'Accept';
      const no = document.createElement('button'); no.className = 'fc-btn'; no.textContent = 'Reject';
      yes.addEventListener('click', async () => {
        yes.disabled = no.disabled = true;
        try {
          const r = await api('/api/k10/act', { method: 'POST', body: { id: m.id, action: 'accept' } });
          hide('k10');
          if (r.files && r.files.length) addFiles({ files: r.files });
          $('input').value = r.text; autosize();
          if (busy) toast('B.E.T.A. is busy - the mail is in your message box; send it when ready.', true); else send();   // you see it go through as your message
        } catch (e) { toast(e.message || "Couldn't accept it.", true); yes.disabled = no.disabled = false; }
      });
      no.addEventListener('click', async () => { try { await api('/api/k10/act', { method: 'POST', body: { id: m.id, action: 'reject' } }); toast('Rejected'); k10Tab('inbox'); refreshK10Menu(); } catch (e) { toast(e.message, true); } });
      row.appendChild(yes); row.appendChild(no);
      const hint = document.createElement('div'); hint.className = 'tc-status'; hint.textContent = 'B.E.T.A. (the AI) has not seen this. Accept shares it with B.E.T.A. as a message from you.'; body.appendChild(row); body.appendChild(hint); body.appendChild(back); return;
    }
    row.appendChild(back); body.appendChild(row);
  } catch (e) { body.textContent = e.message || "Couldn't open that message."; }
}
function k10Compose() {
  const body = $('k10-body'); body.textContent = '';
  body.appendChild(cardLabel('To')); const to = document.createElement('div'); to.textContent = 'ALPHA'; body.appendChild(to);
  const sj = document.createElement('input'); sj.className = 'k10-field'; sj.placeholder = 'Subject'; sj.maxLength = 150; body.appendChild(sj);
  const tx = document.createElement('textarea'); tx.className = 'k10-field'; tx.rows = 7; tx.placeholder = 'Message'; body.appendChild(tx);
  const fi = document.createElement('input'); fi.type = 'file'; fi.accept = '.txt,.md,.py,.js,.json,.csv,.html,.css,.sh,.log,.yaml,.yml,.toml,.ini'; fi.className = 'k10-field'; body.appendChild(fi);
  const go = document.createElement('button'); go.className = 'fc-btn primary'; go.textContent = 'Send to ALPHA'; body.appendChild(go);
  const st = document.createElement('div'); st.className = 'tc-status'; st.textContent = 'You wrote this, so it is sent straight away, encrypted.'; body.appendChild(st);
  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      let attachment_name, attachment_text;
      if (fi.files && fi.files[0]) {
        if (fi.files[0].size > 200000) throw new Error('That file is too big (limit 200 KB).');
        attachment_name = fi.files[0].name; attachment_text = await fi.files[0].text();
      }
      await api('/api/k10/send', { method: 'POST', body: { subject: sj.value, body: tx.value, attachment_name, attachment_text } });
      toast('Sent to ALPHA'); k10Tab('sent');
    } catch (e) { st.textContent = e.message || "Couldn't send it."; go.disabled = false; }
  });
}
$('m-k10').addEventListener('click', () => { hide('menu'); show('k10'); k10Tab('inbox'); });
$('k10-t-inbox').addEventListener('click', () => k10Tab('inbox'));
$('k10-t-sent').addEventListener('click', () => k10Tab('sent'));
$('k10-t-compose').addEventListener('click', () => k10Tab('compose'));
$('k10-close').addEventListener('click', () => { hide('k10'); refreshK10Menu(); });

// ---- what can B.E.T.A. do? (shows what is switched on right now)
async function openHelp() {
  const body = $('help-body'); body.textContent = 'Loading…'; show('help');
  let c = {};
  try { c = await api('/api/capabilities'); } catch (e) { /* show the list without live status */ }
  const tag = (on) => on === undefined ? '' : (on ? '● on' : '○ not set up');
  const groups = [
    ['Talk and think', [
      ['Answers questions, explains things simply, and writes or fixes code', 'Try: "explain how DNS works like I\'m new"'],
      ['Remembers: the last 60 messages, plus long-term memory for things worth keeping', null],
      ['Reads aloud (Listen button) and copies a whole reply (Copy button)', null]]],
    ['Look things up', [
      ['Searches the web, checks several sources and says when they disagree', 'Try: "what\'s the latest football news?"'],
      ['Finds and shows photos', 'Try: "show me photos of Lagos at night"', c.images_search],
      ['Plays YouTube videos in the chat, or watches one and tells you what is in it', 'Try: "what does this video say? <link>"']]],
    ['Make things', [
      ['Draws pictures (name a character, or attach a reference picture)', 'Try: "draw Itachi under a red moon"', c.image_gen],
      ['Makes files you can download: code, notes, Word documents', 'Try: "write me a backup script"'],
      ['Shows live, tappable previews of app designs', 'Try: "show me a login screen blueprint"']]],
    ['Look at your stuff', [
      ['Reads pictures, text/code files and Word documents you attach (paperclip)', null],
      ['Watches a video from your phone (up to ' + (c.video_max_mb || 25) + ' MB; it uses mobile data to upload)', 'Try: attach a clip and ask "summarise this"']]],
    ['Control', [
      ['Choose the model by hand, including smarter ones for coding', null],
      ['System report: tests the AI models, saved data, voice, search and your phone, and shows what is working', null],
      ['Themes, text size, clear the chat, lock the app', null]]],
  ];
  body.textContent = '';
  groups.forEach(([title, items]) => {
    const h = document.createElement('div'); h.className = 'help-sec'; h.textContent = title; body.appendChild(h);
    items.forEach(([what, example, on]) => {
      const d = document.createElement('div'); d.className = 'help-it';
      const t = document.createElement('span'); t.textContent = what; d.appendChild(t);
      const st = tag(on); if (st) { const s2 = document.createElement('span'); s2.className = 'help-st'; s2.textContent = st; d.appendChild(s2); }
      if (example) { const e = document.createElement('div'); e.className = 'help-try'; e.textContent = example; d.appendChild(e); }
      body.appendChild(d);
    });
  });
}
$('m-help').addEventListener('click', () => { hide('menu'); openHelp(); });
$('help-close').addEventListener('click', () => hide('help'));

// ---- paste: a picture from the clipboard becomes an attachment, and a big paste of text becomes a file chip
// (like attaching a text file) instead of filling the whole message box
const PASTE_TEXT_MIN_CHARS = 1500, PASTE_TEXT_MIN_LINES = 20;
let pasteCount = 0, attachCharLimit = null, pasteHinted = false;
async function loadAttachLimit() {                       // how much attached text the AI reads (set on the server)
  if (attachCharLimit) return attachCharLimit;
  try { attachCharLimit = (await api('/api/capabilities')).attach_chars || 60000; } catch (e) { attachCharLimit = 60000; }
  return attachCharLimit;
}
function textToBase64(t) {
  const bytes = new TextEncoder().encode(t); let bin = ''; const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return btoa(bin);
}
async function addPastedImage(file) {
  if (attachments.length >= 4) { toast('Up to 4 files at a time', true); return false; }
  try { attachments.push({ name: 'pasted-image-' + (++pasteCount) + '.jpg', data: await shrinkImage(file) }); renderChips(); toast('Picture pasted'); return true; }
  catch (e) { toast(e.message || "Couldn't use that picture", true); return false; }
}
async function addPastedText(text) {
  if (attachments.length >= 4) { toast('Up to 4 files at a time', true); return false; }
  if (new TextEncoder().encode(text).length > 4.8 * 1048576) { toast('That text is too long to attach (limit about 4.8 MB)', true); return false; }
  const cap = await loadAttachLimit();
  attachments.push({ name: 'pasted-text-' + (++pasteCount) + '.txt', data: textToBase64(text), pasted: text });
  renderChips();
  toast(text.length > cap ? 'Pasted as a file. B.E.T.A. will read the first ' + cap.toLocaleString() + ' of ' + text.length.toLocaleString() + ' characters.' : 'Long text pasted as a file');
  return true;
}
const isBigText = (t) => t.length >= PASTE_TEXT_MIN_CHARS || t.split('\n').length >= PASTE_TEXT_MIN_LINES;
function insertAtCaret(text) {
  const el = $('input'); const a = el.selectionStart || 0, b = el.selectionEnd || 0;
  el.value = el.value.slice(0, a) + text + el.value.slice(b); el.selectionStart = el.selectionEnd = a + text.length; autosize();
}
async function pasteText(t) {                            // small text goes into the box, a big paste becomes a file chip
  if (isBigText(t)) return addPastedText(t);
  insertAtCaret(t); $('input').focus(); return true;
}
function handlePasteEvent(e, inBox) {
  const cd = e.clipboardData; if (!cd) return;
  let files = Array.from(cd.files || []).filter((f) => f.type && f.type.startsWith('image/'));
  if (!files.length && cd.items) files = Array.from(cd.items).filter((it) => it.kind === 'file' && it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
  if (files.length) { e.preventDefault(); (async () => { for (const f of files) { if (!(await addPastedImage(f))) break; } })(); return; }
  const text = cd.getData('text/plain') || '';
  if (text && isBigText(text)) { e.preventDefault(); addPastedText(text); return; }       // small pastes behave as usual
  if (!text && inBox) toast("Nothing to paste here. Some browsers can't paste pictures into the box - tap the clipboard button instead.", true);
}
$('input').addEventListener('paste', (e) => handlePasteEvent(e, true));
// Ctrl+V when the cursor isn't in a box (desktop): still attaches the picture or long text
document.addEventListener('paste', (e) => {
  const t = e.target;
  if (t === $('input') || (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable))) return;
  if ($('app').classList.contains('hidden') || document.querySelector('.overlay:not(.hidden)')) return;
  handlePasteEvent(e, false);
});
// Phone keyboards often send no paste event for pictures, so there is also a Paste button.
// Firefox always shows its own small "Paste" bubble before a page may read the clipboard - that is Firefox's privacy rule
// and a page cannot skip it (Chrome lets you allow clipboard access once).
$('paste-btn').addEventListener('click', async () => {
  const nativeClip = nativePlugin('Clipboard');
  if (NATIVE && !nativeClip) {
    toast('Paste is missing from this version of the app (' + nativeInfo() + '). Install the newest APK, or long-press the message box and choose Paste.', true);
    $('input').focus(); return;
  }
  if (nativeClip) {                                           // the Android app: read the phone's clipboard directly
    try {
      const r = await nativeClip.read();
      const v = r && r.value;
      if (!v) { toast('The clipboard is empty'); return; }
      if (/^data:image\//.test(v) || /^image\//.test(r.type || '')) {
        const blob = await (await fetch(/^data:/.test(v) ? v : 'data:' + r.type + ';base64,' + v)).blob();
        await addPastedImage(new File([blob], 'pasted', { type: blob.type || 'image/png' }));
      } else { await pasteText(v); }
      return;
    } catch (e) { console.warn('clipboard plugin:', e); var clipErr = (e && e.message) || String(e); }
    toast("Couldn't read the clipboard (" + clipErr + "). Long-press the message box and choose Paste.", true);
    $('input').focus(); return;
  }
  if (/firefox|fxios|fennec/i.test(navigator.userAgent) && !pasteHinted) { pasteHinted = true; toast('Firefox asks first: tap the small "Paste" bubble that appears.'); }
  const clip = navigator.clipboard;
  let denied = false;
  if (clip && clip.read) {
    try {
      const items = await clip.read(); let handled = false;
      for (const it of items) {
        const img = it.types.find((t) => t.startsWith('image/'));
        if (img) { handled = true; await addPastedImage(new File([await it.getType(img)], 'pasted', { type: img })); continue; }
        if (it.types.includes('text/plain')) { const t = await (await it.getType('text/plain')).text(); if (t) { handled = true; await pasteText(t); } }
      }
      if (handled) return;
    } catch (e) { denied = !!e && (e.name === 'NotAllowedError' || e.name === 'SecurityError'); }
  }
  if (!denied && clip && clip.readText) {                 // read() missing, failed, or had nothing usable: try plain text
    try {
      const t = await clip.readText();
      if (t) { await pasteText(t); return; }
      toast('The clipboard is empty'); return;
    } catch (e) { denied = !!e && (e.name === 'NotAllowedError' || e.name === 'SecurityError'); }
  }
  toast(denied ? 'Paste was not allowed. Tap the clipboard button again, then tap "Paste" on the bubble. Or long-press the message box and choose Paste.'
               : "This browser won't let B.E.T.A. read the clipboard. Long-press the message box and choose Paste (for pictures, use the paperclip).", true);
  $('input').focus();
});
let pasteViewing = null;
function openPasteView(a) {
  pasteViewing = a;
  $('pasteview-body').textContent = a.pasted.length > 30000 ? a.pasted.slice(0, 30000) + '\n\n…(only the first 30,000 characters are shown here; all of it is attached)' : a.pasted;
  show('pasteview');
}
$('pasteview-close').addEventListener('click', () => hide('pasteview'));
$('pasteview-remove').addEventListener('click', () => { attachments = attachments.filter((q) => q !== pasteViewing); pasteViewing = null; renderChips(); hide('pasteview'); });

// ---- "are you looking at B.E.T.A.?" - told to the server the moment it changes, so alerts fire reliably
let lastPresence = null;
function isAway() { return document.hidden || !document.hasFocus(); }
function sendPresence(away) {
  if (replacedByNewerTab || away === lastPresence) return;       // a tab that stepped aside must not report
  lastPresence = away;
  try {
    fetch('/api/presence', { method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'beta' }, body: JSON.stringify({ away }) }).catch(() => {});
  } catch (e) { /* ignore */ }
}

// ---- Share to B.E.T.A. (Android share sheet): a screenshot/photo/text shared from another app is attached here and
// waits for your question. It is never sent automatically. ----
const shareNative = nativePlugin('ShareTarget');
let shareReady = false, sharePulling = false;
async function pullShared() {
  if (!shareNative || !shareReady || sharePulling) return;
  sharePulling = true;
  try {
    const res = await shareNative.getPending();
    const items = (res && res.items) || [];
    let added = 0, textBits = [], skipped = 0, full = false;
    for (const it of items) {
      skipped += it.skipped || 0;
      for (const im of (it.images || []).concat(it.files || [])) {
        if (attachments.length >= 4) { full = true; skipped++; continue; }
        attachments.push({ name: im.name, data: im.data }); added++;
      }
      const t = [it.subject, it.text].filter((x) => x && x.trim()).join('\n').trim();
      if (t) textBits.push(t);
    }
    if (textBits.length) {
      const before = attachments.length;
      await pasteText(textBits.join('\n\n'));
      added += Math.max(1, attachments.length - before);
    }
    if (!items.length) return;
    renderChips();
    hide('attach-sheet');
    $('input').focus();
    if (added || textBits.length) toast('Shared to B.E.T.A. - ask your question and send' + (skipped ? ' (' + skipped + ' item' + (skipped > 1 ? 's' : '') + ' skipped: ' + (full ? 'max 4 attachments' : 'too big or unreadable') + ')' : ''), false, 5000);
    else if (skipped) toast("Couldn't use what was shared (too big or unreadable)", true);
  } catch (e) { /* ignore */ }
  finally { sharePulling = false; }
}
if (shareNative && shareNative.addListener) {
  try { shareNative.addListener('shared', pullShared); } catch (e) { /* ignore */ }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pullShared(); });
}

document.addEventListener('visibilitychange', () => sendPresence(isAway()));
window.addEventListener('pagehide', () => sendPresence(true));
window.addEventListener('pageshow', () => { lastPresence = null; sendPresence(isAway()); });
window.addEventListener('blur', () => sendPresence(true));
window.addEventListener('focus', () => sendPresence(isAway()));
document.addEventListener('pointerdown', () => { if (lastPresence) sendPresence(isAway()); }, true);

// ---- notifications: "your reply is ready", even after you have left the app ----
// Android app: Firebase Cloud Messaging (FCM) through the PushNotifications plugin. Web page: browser Web Push.
const nativePush = nativePlugin('PushNotifications');
const webPushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const pushSupported = webPushSupported;
const urlB64ToBytes = (s) => {
  const raw = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
async function getPushSub() {
  try { const reg = await navigator.serviceWorker.ready; return await reg.pushManager.getSubscription(); } catch (e) { return null; }
}
const FCM_STORE = 'beta_fcm';
let fcmListening = false;
async function saveFcmToken(tok) {
  if (!tok) return;
  store.set(FCM_STORE, tok);
  try { await api('/api/fcm/register', { method: 'POST', body: { token: tok } }); } catch (e) { /* retried the next time the app opens */ }
}
async function fcmPermission(ask) {
  let p = await nativePush.checkPermissions();
  if (p.receive !== 'granted' && ask) p = await nativePush.requestPermissions();      // must come straight from the tap
  return p.receive === 'granted';
}
async function startFcm() {
  if (!fcmListening) {
    fcmListening = true;
    nativePush.addListener('registration', (t) => saveFcmToken(t && t.value));
    nativePush.addListener('registrationError', (e) => toast('Notifications could not start: ' + ((e && e.error) || 'unknown error'), true));
  }
  try { await nativePush.createChannel({ id: 'beta_replies', name: 'Replies', description: 'When a reply is ready', importance: 4, visibility: 1, vibration: true }); } catch (e) { /* older Android has no channels */ }
  await nativePush.register();
}
async function refreshNotifyMenu() {
  const row = (v) => menuRow('m-notify-text', 'Notify me when a reply is ready', v, v === 'on' ? 'good' : '');
  if (NATIVE) {
    $('m-notify').classList.remove('hidden');
    if (!nativePush) { setIcon($('m-notify-icon'), 'bell-off'); row('update the app'); return; }
    let on = false;
    try { on = !!store.get(FCM_STORE) && await fcmPermission(false); } catch (e) { /* treated as off */ }
    setIcon($('m-notify-icon'), on ? 'bell' : 'bell-off');
    row(on ? 'on' : 'off');
    return;
  }
  if (!webPushSupported) { $('m-notify').classList.add('hidden'); return; }
  $('m-notify').classList.remove('hidden');
  const on = Notification.permission === 'granted' && !!(await getPushSub());
  setIcon($('m-notify-icon'), on ? 'bell' : 'bell-off');
  row(on ? 'on' : 'off');
}
async function enablePush() {
  const { key } = await api('/api/push/key');
  if (!key) throw new Error('The server has no notification keys yet (VAPID keys missing on Render).');
  const reg = await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  if (old) { try { await old.unsubscribe(); } catch (e) { /* start clean in case the server key changed */ } }
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(key) });
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
  api('/api/push/test', { method: 'POST', body: {} }).catch(() => {});    // a test notification, so you can see it works
  toast('Notifications on');
}
async function disablePush(sub) {
  try { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); } catch (e) { /* ignore */ }
  try { await sub.unsubscribe(); } catch (e) { /* ignore */ }
  toast('Notifications off');
}
// Opened the app with notifications already on: make sure the server still has this phone saved.
// Reply alerts are ON by default in the app: the first time (and only if you never turned them on or off yourself),
// ask Android for permission and register this phone. Turning them off in the menu is remembered and never overridden.
const NOTIFY_CHOICE = 'beta_notify_choice';
async function autoEnableNotify() {
  if (!NATIVE || !nativePush || store.get(NOTIFY_CHOICE) || store.get(FCM_STORE)) return;
  store.set(NOTIFY_CHOICE, 'auto');
  try {
    const info = await api('/api/notify/info');
    if (!info.fcm) { store.set(NOTIFY_CHOICE, ''); return; }                      // server not ready: try again next time
    if (!(await fcmPermission(true))) return;                                     // said no: leave it off, the menu can still turn it on
    await startFcm();
  } catch (e) { store.set(NOTIFY_CHOICE, ''); }
}
async function syncPushSub() {
  if (ME && !ME.owner) return;
  if (NATIVE) {
    if (nativePush && store.get(FCM_STORE)) { try { if (await fcmPermission(false)) await startFcm(); } catch (e) { /* ignore */ } }
    return;
  }
  if (!webPushSupported || Notification.permission !== 'granted') return;
  const sub = await getPushSub();
  if (sub) api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } }).catch(() => {});
}
$('m-notify').addEventListener('click', async () => {
  if (NATIVE) {
    if (!nativePush) { toast('Reply alerts need the newest version of the app. Install the latest APK.', true); return; }
    try {
      const have = store.get(FCM_STORE);
      if (have) {                                                                    // on -> off
        try { await api('/api/fcm/unregister', { method: 'POST', body: { token: have } }); } catch (e) { /* ignore */ }
        store.set(FCM_STORE, '');
        store.set(NOTIFY_CHOICE, 'off');
        toast('Notifications off');
      } else {
        const info = await api('/api/notify/info');
        if (!info.fcm) { toast('The server has no Firebase key yet (FIREBASE_SERVICE_ACCOUNT on Render).', true); return; }
        if (!(await fcmPermission(true))) { toast('Notifications are blocked for B.E.T.A. - allow them in the phone settings: Apps > B.E.T.A. > Notifications.', true); return; }
        store.set(NOTIFY_CHOICE, 'on');
        await startFcm();
        setTimeout(() => api('/api/push/test', { method: 'POST', body: {} }).catch(() => {}), 2500);   // a test alert once the phone is registered
        toast('Notifications on');
      }
    } catch (e) { toast((e && e.message) || 'Could not change notifications.', true); }
    refreshNotifyMenu();
    return;
  }
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch (e) { /* ignore */ } }   // must come straight from the tap
  try {
    const sub = await getPushSub();
    if (sub) await disablePush(sub);
    else if (perm === 'granted') await enablePush();
    else toast('Notifications are blocked for B.E.T.A. - allow them in the browser: tap the lock icon in the address bar > Permissions.', true);
  } catch (e) {
    const m = String((e && e.message) || e || '');
    toast(/push (service|subscription)/i.test(m)
      ? 'This browser has no push service (common on Fennec). Use the B.E.T.A. Android app to get reply alerts.'
      : (m || 'Could not change notifications.'), true);
  }
  refreshNotifyMenu();
});

function askConfirm(title, text, yesLabel) {
  return new Promise((resolve) => {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yesLabel || 'Yes';
    const done = (v) => { hide('confirm'); $('confirm-yes').onclick = null; $('confirm-no').onclick = null; resolve(v); };
    $('confirm-yes').onclick = () => done(true);
    $('confirm-no').onclick = () => done(false);
    show('confirm');
  });
}
$('m-clear').addEventListener('click', async () => {
  const ok = await askConfirm('Clear this conversation?',
    "This deletes the whole chat from this phone and from the server, and it can't be undone. Your long-term memory is kept.", 'Yes, clear it');
  if (!ok) return;
  try { await api('/api/clear', { method: 'POST' }); chat.innerHTML = ''; hide('menu'); toast('Conversation cleared'); }
  catch (e) { toast(e.message, true); }
});

$('m-logoutall').addEventListener('click', async () => {
  const ok = await askConfirm('Log out everywhere?',
    'This phone and every other device will be logged out, and your account stays locked until your password is typed again. Use it after logging in on someone else\'s phone.', 'Log out everywhere');
  if (!ok) return;
  try { await api('/api/logout-all', { method: 'POST' }); } catch (e) { /* ignore */ }
  location.reload();
});
$('m-logout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
  location.reload();
});

async function loadMemory() {
  const list = $('memory-list');
  list.innerHTML = '<div class="empty">Loading…</div>';
  try {
    const { entries } = await api('/api/memory');
    list.innerHTML = '';
    if (!entries.length) { list.innerHTML = '<div class="empty">Nothing saved yet. Ask B.E.T.A. to remember something.</div>'; return; }
    entries.forEach((en) => {
      const row = document.createElement('div'); row.className = 'mem-entry';
      const box = document.createElement('div'); box.className = 'mem-text';
      box.textContent = en.text;
      if (en.meta) { const meta = document.createElement('span'); meta.className = 'mem-meta'; meta.textContent = en.meta; box.appendChild(meta); }
      const del = document.createElement('button'); del.className = 'mem-del'; setIcon(del, 'trash'); del.setAttribute('aria-label', 'Delete');
      del.addEventListener('click', async () => {
        if (!confirm('Delete this memory?')) return;
        try { await api('/api/memory/delete', { method: 'POST', body: { id: en.id } }); loadMemory(); } catch (e) { toast(e.message, true); }
      });
      row.appendChild(box); row.appendChild(del); list.appendChild(row);
    });
  } catch (e) { list.innerHTML = ''; const d = document.createElement('div'); d.className = 'empty'; d.textContent = e.message; list.appendChild(d); }
}
$('m-memory').addEventListener('click', () => { hide('menu'); show('memory'); loadMemory(); });

// ---------------------------------------------------------------------------
// Boot: wake the server -> check login -> load the conversation
// ---------------------------------------------------------------------------
// Fade one screen out as the next fades in (wake -> login -> app).
function showOnly(id) {
  ['wake', 'login', 'join', 'app'].forEach((s) => {
    const el = $(s);
    if (s === id) { el.classList.remove('hidden', 'leaving'); }
    else if (!el.classList.contains('hidden')) {
      el.classList.add('leaving');
      setTimeout(() => { el.classList.add('hidden'); el.classList.remove('leaving'); }, 280);
    }
  });
}
function showLogin() { showOnly('login'); setTimeout(() => $('password').focus(), 350); }

// The server says which release it is running. If this page is an older copy (kept by the offline cache), clear
// the cache and reload - once - so you're never stuck on an old version.
async function checkVersion(info) {
  if (!info || !info.version) return;
  $('m-version').textContent = 'Version ' + info.version + (info.commit ? ' · build ' + info.commit : '');
  if (info.version === CLIENT_VERSION) return;
  if (sessionStorage.getItem('beta_refreshed_for') === info.version) return;      // already tried: don't loop
  sessionStorage.setItem('beta_refreshed_for', info.version);
  $('wake-text').textContent = 'Updating to the latest version…';
  location.replace('/reset');
}

async function waitForServer() {
  // A sleeping Render server doesn't refuse the request - it just leaves it hanging, so this keeps asking until it
  // answers. The screen only says "Connecting…" (no explanation about free servers).
  for (;;) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 20000);
      const res = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        let info = null;
        try { info = await res.json(); } catch (e) { /* older server */ }
        await checkVersion(info);
        return;
      }
    } catch (e) { /* not up yet */ }
    await sleep(1500);
  }
}

// The "unlock" effect (8.3, "warp jump", soothing): stars drift out of the logo and slowly stream faster, the form melts
// away, a soft glow, and the chat settles in from just beyond the screen. About 3 seconds, with a soft sound.
// Used from the login screen (and the wake screen when you're already logged in). Skipped when the phone asks to reduce motion.
async function openChatWithEffect(fromId) {
  const from = $(fromId), logo = from && from.querySelector('.logo-wrap'), card = from && from.querySelector('.screen-card');
  if (!logo || reducedMotion()) { showOnly('app'); return; }
  const app = $('app'), host = app.parentNode, pr = host.getBoundingClientRect(), r = logo.getBoundingClientRect();
  const cx = r.left + r.width / 2 - pr.left, cy = r.top + r.height / 2 - pr.top;
  const W = pr.width, H = pr.height, dpr = Math.min(window.devicePixelRatio || 1, 2), K = 1.5;   // K = how much slower than the punchy version
  const cv = document.createElement('canvas');
  cv.className = 'warp-canvas'; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  host.appendChild(cv);
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const stars = [];
  for (let i = 0; i < 150; i++) stars.push({ a: Math.random() * 6.283, d: 4 + Math.random() * 30, v: 0.5 + Math.random() * 1.6 });
  card.classList.add('warping');
  sfx.play('warp');
  const t0 = performance.now(), TOTAL = 3000;
  let outDone = false, inDone = false;
  await new Promise((resolve) => {
    const tick = (now) => {
      const ms = now - t0, t = ms / 1000 / K;             // t is in "punchy seconds"; the whole show is 1.5x longer
      g.clearRect(0, 0, W, H);
      const w = Math.min(Math.max(t / 1.2, 0), 1), sp = w * w * 9 + 0.05;
      if (t < 1.45) {
        const fade = t > 1.2 ? Math.max(0, 1 - (t - 1.2) / 0.25) : 1;
        for (const s of stars) {
          const d = s.d * s.v * (0.4 + sp * sp * 0.9) * (1 + t * 1.4), len = 2 + sp * sp * s.v * 22 * (0.3 + w);
          g.strokeStyle = 'rgba(200,246,255,' + ((0.2 + 0.6 * w) * fade) + ')'; g.lineWidth = 0.6 + w * 1.6;
          g.beginPath(); g.moveTo(cx + Math.cos(s.a) * Math.max(0, d - len), cy + Math.sin(s.a) * Math.max(0, d - len));
          g.lineTo(cx + Math.cos(s.a) * d, cy + Math.sin(s.a) * d); g.stroke();
        }
      }
      if (!outDone && t >= 0.95) { outDone = true; from.classList.add('warp-out'); }
      if (!inDone && t >= 1.2) {
        inDone = true;
        app.classList.remove('hidden', 'leaving'); app.classList.add('warp');
        const fl = document.createElement('div'); fl.className = 'warp-flash';
        fl.style.setProperty('--cx', cx + 'px'); fl.style.setProperty('--cy', cy + 'px'); host.appendChild(fl);
        try { fl.animate([{ opacity: 0.3 }, { opacity: 0 }], { duration: 650, easing: 'ease-out' }).onfinish = () => fl.remove(); } catch (e) { fl.remove(); }
      }
      if (ms >= TOTAL) resolve(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  cv.remove(); app.classList.remove('warp');
  from.classList.add('hidden'); from.classList.remove('warp-out'); card.classList.remove('warping');
}

// Everything that makes the first screen look finished: web fonts, and the pictures in the chat you are about to see.
// Waits at most a couple of seconds so a slow picture can never trap you on the loading screen.
function settleFirstPaint() {
  const waits = [];
  try { if (document.fonts && document.fonts.ready) waits.push(document.fonts.ready); } catch (e) { /* no font API */ }
  chat.querySelectorAll('img').forEach((im) => {
    if (im.complete) return;
    waits.push(new Promise((res) => { im.addEventListener('load', res, { once: true }); im.addEventListener('error', res, { once: true }); }));
  });
  return Promise.race([Promise.all(waits), sleep(2500)]);
}

// The loading screen (or the Unlock button) stays until the chat, your settings and the first picture are really ready.
async function startApp(fromId, onRevealed) {
  const say = (t) => {
    if (fromId === 'wake') $('wake-text').textContent = t;
    else if (fromId === 'login') { const b = $('login-btn'); if (b) b.innerHTML = iconSvg('lock') + t; }
  };
  const done = () => { if (onRevealed) { try { onRevealed(); } catch (e) { /* cosmetic */ } } };
  say('Loading your chat…');
  let got;
  try { got = { s: await api('/api/state') }; } catch (e) { got = { e }; }
  if (got.e) {                                   // couldn't load the chat: open the app anyway and say why
    if (fromId) await openChatWithEffect(fromId); else showOnly('app');
    done(); addMessage('error', got.e.message); return;
  }
  let st = got.s;
  applyAccount(st.user);                         // theme and name are applied before anything is shown
  const needsInterview = !!(ME && !ME.owner && !ME.interview_done);
  if (needsInterview) {                          // a friend's first login: open the app, then a short interview
    if (fromId) await openChatWithEffect(fromId); else showOnly('app');
    done();
    await runInterview();
    const again = await api('/api/state').catch(() => null);
    if (again) st = again;
  }
  chat.innerHTML = '';
  if (st.setup_error) addMessage('error', st.setup_error);
  else if (!st.history.length) addMessage('ai', "Hi " + (ME ? ME.name : 'there') + ", I'm **B.E.T.A.** I can search the web, find photos, watch YouTube videos, read what you attach, and remember things for you. What do you need?");
  st.history.forEach((m) => addMessage(m.role === 'user' ? 'user' : 'ai', m.text));
  updateUsage(st.usage);
  if (!needsInterview) {
    say('Almost ready…');
    await settleFirstPaint();
    if (fromId) await openChatWithEffect(fromId); else showOnly('app');
    done();
  }
  scrollDown(true); setTimeout(() => scrollDown(true), 60); setTimeout(() => scrollDown(true), 400);
  syncPushSub();
  setTimeout(autoEnableNotify, 3000);
  startK10Watch();
  lastPresence = null; sendPresence(isAway());
  shareReady = true; pullShared();
  if (st.active_job) {            // a reply was still being worked on when the page reloaded
    currentJob = st.active_job;
    setBusy(true);
    await pollJob(st.active_job);
    setBusy(false);
  }
}

async function doLogin() {
  const pw = $('password').value;
  if (!pw) return;
  $('login-error').textContent = '';
  const btn = $('login-btn');
  btn.disabled = true; btn.classList.add('loading'); btn.innerHTML = iconSvg('lock') + 'Unlocking…';
  const resetBtn = () => { btn.disabled = false; btn.classList.remove('loading'); btn.innerHTML = iconSvg('unlock') + 'Unlock'; };
  try {
    await api('/api/login', { method: 'POST', body: { password: pw } });
    $('password').value = '';
    startApp('login', resetBtn);                     // the button keeps saying what it is doing until the chat is ready
  } catch (e) {
    $('login-error').textContent = e.message;
    const card = document.querySelector('#login .screen-card');
    card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');   // shake on a wrong password
    resetBtn();
  }
}
$('login-btn').addEventListener('click', doLogin);
$('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });

// Keep the whole app - and above all the text box - inside the part of the screen you can see. The
// on-screen keyboard covers the bottom of the page; Firefox/Fennec don't resize the page for it, so we
// read the visible area from the VisualViewport API and size the app to match (CSS: --app-h / --app-top).
(function fitToVisibleArea() {
  const root = document.documentElement, vv = window.visualViewport;
  let raf = 0, fullH = 0, lastW = 0;
  const apply = () => {
    raf = 0;
    const w = window.innerWidth;
    if (w !== lastW) { fullH = 0; lastW = w; }                       // rotated: forget the old full height
    const h = vv ? vv.height : window.innerHeight, top = vv ? vv.offsetTop : 0;
    fullH = Math.max(fullH, h + top);                               // tallest area seen = the screen with no keyboard
    root.style.setProperty('--app-h', Math.round(h) + 'px');
    root.style.setProperty('--app-top', Math.round(top) + 'px');
    root.classList.toggle('kb', h < fullH - 120);                   // 120px+ missing = keyboard is up (not just the URL bar)
    scrollDown();                                                    // keep the newest message in view while it opens
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(apply); };
  if (vv) { vv.addEventListener('resize', schedule); vv.addEventListener('scroll', schedule); }
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  ['input', 'password'].forEach((id) => {                            // keyboards animate open over ~half a second
    $(id).addEventListener('focus', () => { [0, 120, 350, 700].forEach((ms) => setTimeout(schedule, ms)); });
    $(id).addEventListener('blur', () => { [0, 200, 500].forEach((ms) => setTimeout(schedule, ms)); });
  });
  apply();
})();

document.addEventListener('visibilitychange', () => { if (!document.hidden) scrollDown(); });

// ---------------------------------------------------------------------------
// Accounts: joining with an invite, the first-login interview, the owner's friends screen, a friend's own key
// ---------------------------------------------------------------------------
function applyAccount(user) {
  ME = user || null;
  if (!ME) return;
  if (ME.theme) setTheme(ME.theme, false);                 // this account's own theme (not saved back by this call)
  const friend = !ME.owner;
  $('m-friends').classList.toggle('hidden', friend);
  ['m-key', 'm-export', 'm-delete'].forEach((id) => $(id).classList.toggle('hidden', !friend));
  if (ME.own_key) menuRow('m-key-text', 'My own key', 'on', 'good'); else menuRow('m-key-text', 'Use my own free key');
  if (friend) { $('m-termux').classList.add('hidden'); $('m-k10').classList.add('hidden'); }   // tied to the owner's phone and desktop (notifications are for everyone)
  loadVoice();                                            // this account's saved read-aloud voice
}

// ---- joining with an invite code: a wrong field is cleared and flagged, the right ones stay filled in ----
const JOIN_FIELDS = { code: 'join-code', name: 'join-name', password: 'join-pass' };
const JOIN_ERR = { code: 'join-code-err', name: 'join-name-err', password: 'join-pass-err' };
function showJoin() { showOnly('join'); setTimeout(() => $('join-code').focus(), 350); }
async function doJoin() {
  const body = {};
  Object.keys(JOIN_FIELDS).forEach((k) => { body[k] = $(JOIN_FIELDS[k]).value; $(JOIN_ERR[k]).textContent = ''; });
  body.code = body.code.trim(); body.name = body.name.trim();
  const btn = $('join-btn');
  btn.disabled = true; btn.classList.add('loading');
  try {
    await api('/api/join', { method: 'POST', body });
    $('join-pass').value = '';
    startApp('join');
  } catch (e) {
    const errs = (e.data && e.data.errors) || null;
    if (!errs) { $(JOIN_ERR.code).textContent = e.message; return; }
    let first = '';
    Object.keys(errs).forEach((k) => {
      $(JOIN_ERR[k]).textContent = errs[k];
      if (k !== 'name') $(JOIN_FIELDS[k]).value = '';       // only what was wrong is cleared; the rest stays
      first = first || JOIN_FIELDS[k];
    });
    if (first) $(first).focus();
    const card = document.querySelector('#join .screen-card');
    card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
  } finally { btn.disabled = false; btn.classList.remove('loading'); }
}
$('to-join').addEventListener('click', showJoin);
$('to-login').addEventListener('click', showLogin);
$('join-btn').addEventListener('click', doJoin);
Object.values(JOIN_FIELDS).forEach((id) => $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); }));

// ---- the first-login interview (friends) ----
const IV_QS = ['How do you like my replies?', 'What are you into?', 'Anything I should always or never do?'];
const IV_STYLES = ['Short and quick', 'Casual and funny', 'Detailed and thorough'];
const IV_LIKES = ['Football', 'Music', 'Coding', 'Gaming', 'School', 'Business', 'Movies', 'Anime', 'Faith'];
let IV = { q: 0, style: -1, likes: [], note: '' }, ivDone = null;
function ivChips(options, isOn, toggle) {
  const wrap = document.createElement('div'); wrap.className = 'iv-chips';
  options.forEach((label, i) => {
    const on = isOn(i);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'iv-chip' + (on ? ' on' : '');
    b.setAttribute('aria-pressed', String(on));
    const text = document.createElement('span'); text.textContent = label;
    if (on) b.innerHTML = iconSvg('check');                 // a tick as well as the highlight
    b.appendChild(text);
    b.addEventListener('click', () => { toggle(i); renderInterview(); });
    wrap.appendChild(b);
  });
  return wrap;
}
function renderInterview() {
  $('iv-progress').textContent = 'Question ' + (IV.q + 1) + ' of 3';
  $('iv-fill').style.width = ((IV.q + 1) / 3 * 100) + '%';
  $('iv-err').textContent = '';
  $('iv-back').classList.toggle('hidden', IV.q === 0);
  $('iv-next').textContent = IV.q === 2 ? 'Finish' : 'Next';
  const body = $('iv-body'); body.textContent = '';
  const q = document.createElement('div'); q.className = 'iv-q';
  q.textContent = (IV.q === 0 ? 'Hi ' + ME.name + ", I'm B.E.T.A. " : '') + IV_QS[IV.q];
  body.appendChild(q);
  if (IV.q === 0) body.appendChild(ivChips(IV_STYLES, (i) => IV.style === i, (i) => { IV.style = i; }));
  if (IV.q === 1) body.appendChild(ivChips(IV_LIKES, (i) => IV.likes.includes(IV_LIKES[i]), (i) => {
    const x = IV_LIKES[i], at = IV.likes.indexOf(x); if (at < 0) IV.likes.push(x); else IV.likes.splice(at, 1);
  }));
  if (IV.q === 2) {
    const t = document.createElement('textarea'); t.className = 'field'; t.id = 'iv-note'; t.rows = 3; t.maxLength = 300;
    t.placeholder = 'Optional'; t.value = IV.note; t.addEventListener('input', () => { IV.note = t.value; });
    body.appendChild(t);
  }
}
async function finishInterview() {
  $('iv-next').disabled = true; $('iv-skip').disabled = true;
  try {
    const r = await api('/api/profile', { method: 'POST', body: { style: IV.style, likes: IV.likes, note: IV.note } });
    applyAccount(r.user);
    hide('interview');
    if (ivDone) { ivDone(); ivDone = null; }
  } catch (e) { $('iv-err').textContent = e.message; }
  finally { $('iv-next').disabled = false; $('iv-skip').disabled = false; }
}
function runInterview() {
  IV = { q: 0, style: -1, likes: [], note: '' };
  renderInterview();
  show('interview');
  return new Promise((resolve) => { ivDone = resolve; });
}
$('iv-next').addEventListener('click', () => { if (IV.q < 2) { IV.q++; renderInterview(); } else finishInterview(); });
$('iv-back').addEventListener('click', () => { if (IV.q > 0) { IV.q--; renderInterview(); } });
$('iv-skip').addEventListener('click', finishInterview);

// ---- the owner's friends screen: allowances, pausing, removing, invite codes ----
function textLine(t, cls) { const d = document.createElement('div'); d.className = cls || 'dim-text'; d.textContent = t; return d; }
function miniBtn(label, onClick) { const b = document.createElement('button'); b.type = 'button'; b.className = 'mini-btn'; b.textContent = label; b.addEventListener('click', onClick); return b; }
function codeRow(code) {
  const row = document.createElement('div'); row.className = 'code-row';
  const c = document.createElement('span'); c.textContent = code; row.appendChild(c);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'icon-btn'; b.setAttribute('aria-label', 'Copy invite code'); b.title = 'Copy invite code';
  b.innerHTML = iconSvg('copy');
  b.addEventListener('click', async () => {
    const ok = await copyText(code);
    b.innerHTML = iconSvg(ok ? 'check' : 'x');
    toast(ok ? 'Invite code copied' : 'Could not copy. Select the code and copy it by hand.', !ok);
    setTimeout(() => { b.innerHTML = iconSvg('copy'); }, 2000);
  });
  row.appendChild(b);
  const sh = document.createElement('button'); sh.type = 'button'; sh.className = 'icon-btn'; sh.setAttribute('aria-label', 'Share invite code'); sh.title = 'Share invite code';
  sh.innerHTML = iconSvg('share');
  sh.addEventListener('click', async () => {             // the phone's normal share sheet: WhatsApp, Bluetooth, copy, SMS ...
    const text = 'Join me on B.E.T.A., my AI assistant. Open ' + location.origin + ' and use this invite code: ' + code + ' (it works once and expires in 14 days).';
    const nat = nativePlugin('ShareTarget');
    if (nat && nat.shareText) {                          // the Android app (newest APK): Android's own share sheet
      try { await nat.shareText({ text, title: 'Share B.E.T.A. invite' }); return; } catch (e) { /* try the next way */ }
    }
    if (navigator.share) {                               // a browser that has its own share sheet
      try { await navigator.share({ title: 'B.E.T.A. invite', text }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const ok = await copyText(text);                     // no share sheet here: copy the whole message to paste anywhere
    toast(ok ? 'Invite message copied - paste it in any app' : 'Could not share. Copy the code by hand.', !ok);
  });
  row.appendChild(sh);
  return row;
}
async function renderAdmin(fresh) {
  const body = $('admin-body'); body.textContent = 'Loading…';
  let d;
  try { d = await api('/api/admin/users'); } catch (e) { body.textContent = e.message; return; }
  body.textContent = '';
  body.appendChild(cardLabel('Friends'));
  if (!d.friends.length) body.appendChild(textLine('No friends yet. Create an invite code below and send it to them.'));
  d.friends.forEach((f) => {
    const card = document.createElement('div'); card.className = 'admin-card';
    const h = document.createElement('h4'); h.textContent = f.name + (f.paused ? ' (paused)' : ''); card.appendChild(h);
    card.appendChild(textLine(f.own_key ? 'Uses their own key: no daily limit' : 'Today: ' + f.used + ' of ' + f.limit + ' messages'));
    const row = document.createElement('div'); row.className = 'admin-row';
    const lim = document.createElement('span'); lim.textContent = 'Daily allowance: ';
    const num = document.createElement('b'); num.textContent = f.limit; lim.appendChild(num);
    const set = async (body2) => { try { await api('/api/admin/user', { method: 'POST', body: Object.assign({ id: f.id }, body2) }); renderAdmin(); } catch (e) { toast(e.message, true); } };
    const ctr = document.createElement('span');
    ctr.appendChild(miniBtn('−', () => set({ limit: f.limit - 10 }))); ctr.appendChild(document.createTextNode(' ')); ctr.appendChild(miniBtn('+', () => set({ limit: f.limit + 10 })));
    row.appendChild(lim); row.appendChild(ctr); card.appendChild(row);
    const row2 = document.createElement('div'); row2.className = 'admin-row';
    row2.appendChild(miniBtn(f.paused ? 'Resume account' : 'Pause account', () => set({ paused: !f.paused })));
    row2.appendChild(miniBtn('Remove', async () => {
      if (!(await askConfirm('Remove ' + f.name + '?', 'Their chats, memory and settings are erased for good.', 'Remove'))) return;
      try { await api('/api/admin/delete', { method: 'POST', body: { id: f.id } }); renderAdmin(); } catch (e) { toast(e.message, true); }
    }));
    card.appendChild(row2);
    body.appendChild(card);
  });
  body.appendChild(cardLabel('Invites'));
  const make = document.createElement('button'); make.type = 'button'; make.className = 'btn-primary'; make.textContent = 'Create invite code';
  make.addEventListener('click', async () => {
    make.disabled = true;
    try { const r = await api('/api/admin/invite', { method: 'POST', body: {} }); await renderAdmin(r.code); } catch (e) { toast(e.message, true); make.disabled = false; }
  });
  body.appendChild(make);
  const codes = d.invites.slice(); if (fresh && !codes.includes(fresh)) codes.unshift(fresh);
  if (codes.length) { body.appendChild(textLine('Each code works once and expires in 14 days.')); codes.forEach((c) => body.appendChild(codeRow(c))); }
}
$('m-friends').addEventListener('click', () => { hide('menu'); show('admin'); renderAdmin(); });
$('admin-close').addEventListener('click', () => hide('admin'));

// ---- a friend's own free key: get it, paste it, check it ----
const KEYS = { err: '', busy: false, val: '' };
function renderOwnKey() {
  const body = $('ownkey-body'); body.textContent = ''; $('ownkey-foot').textContent = '';
  if (ME && ME.own_key) {
    const card = document.createElement('div'); card.className = 'admin-card';
    const h = document.createElement('h4'); h.textContent = 'Connected'; card.appendChild(h);
    card.appendChild(textLine('Your Google AI Studio key ' + (ME.own_key_mask || '') + ' is on. There is no daily limit from B.E.T.A.'));
    card.appendChild(textLine('It is stored encrypted and used only for your own messages.'));
    const row = document.createElement('div'); row.className = 'admin-row';
    row.appendChild(miniBtn('Remove my key', async () => {
      try { const r = await api('/api/key/remove', { method: 'POST', body: {} }); applyAccount(r.user); refreshUsage(); renderOwnKey(); toast('Key removed'); } catch (e) { toast(e.message, true); }
    }));
    card.appendChild(row); body.appendChild(card);
    const done = document.createElement('button'); done.type = 'button'; done.className = 'sheet-close'; done.textContent = 'Close';
    done.addEventListener('click', () => hide('ownkey')); $('ownkey-foot').appendChild(done);
    return;
  }
  const steps = document.createElement('div'); steps.className = 'admin-card key-steps';
  const h = document.createElement('h4'); h.textContent = 'Get your free key (about 2 minutes)'; steps.appendChild(h);
  ['1. Sign in to Google AI Studio', '2. Tap Create API key', '3. Copy it, then come back here'].forEach((t) => steps.appendChild(textLine(t, 'key-step')));
  const open = document.createElement('button'); open.type = 'button'; open.className = 'btn-primary'; open.textContent = 'Open Google AI Studio';
  open.addEventListener('click', () => { window.open('https://aistudio.google.com/apikey', '_blank', 'noopener'); });
  steps.appendChild(open); body.appendChild(steps);
  body.appendChild(cardLabel('Paste your key'));
  const line = document.createElement('div'); line.className = 'key-line';
  const input = document.createElement('input'); input.className = 'field'; input.id = 'key-input'; input.placeholder = 'AIza… or AQ.…'; input.autocomplete = 'off'; input.spellcheck = false; input.value = KEYS.val;
  const paste = document.createElement('button'); paste.type = 'button'; paste.className = 'icon-btn'; paste.setAttribute('aria-label', 'Paste from clipboard'); paste.title = 'Paste from clipboard'; paste.innerHTML = iconSvg('clipboard');
  paste.addEventListener('click', async () => {
    try {
      const nativeClip = nativePlugin('Clipboard');                    // the Android app reads the phone's clipboard directly
      let v = '';
      if (nativeClip) { const r = await nativeClip.read(); v = (r && r.value) || ''; }
      else if (navigator.clipboard && navigator.clipboard.readText) v = (await navigator.clipboard.readText()) || '';
      else throw new Error('no clipboard');
      v = String(v).trim();
      if (!v || /^data:/.test(v)) { toast(v ? 'That is a picture, not a key' : 'The clipboard is empty', true); return; }
      input.value = v; KEYS.val = v; KEYS.err = ''; renderOwnKey();
    } catch (e) { toast('Could not read the clipboard. Long-press the box and choose Paste.', true); input.focus(); }
  });
  line.appendChild(input); line.appendChild(paste); body.appendChild(line);
  const err = document.createElement('div'); err.className = 'error-line'; err.textContent = KEYS.err; body.appendChild(err);
  const check = document.createElement('button'); check.type = 'button'; check.className = 'sheet-close ownkey-save'; check.disabled = KEYS.busy;
  check.textContent = KEYS.busy ? 'Checking with Google…' : 'Check and save key';
  check.addEventListener('click', async () => {
    KEYS.val = input.value.trim(); KEYS.err = '';
    if (!KEYS.val) { KEYS.err = 'Paste your key first.'; renderOwnKey(); return; }
    KEYS.busy = true; renderOwnKey();
    try {
      const r = await api('/api/key', { method: 'POST', body: { key: KEYS.val } });
      KEYS.val = ''; KEYS.busy = false; applyAccount(r.user); refreshUsage(); renderOwnKey(); toast('Key works. Your daily limit is lifted.');
    } catch (e) { KEYS.busy = false; KEYS.err = e.message; KEYS.val = ''; renderOwnKey(); }   // the wrong key is cleared, with the reason
  });
  const close = document.createElement('button'); close.type = 'button'; close.className = 'btn-quiet ownkey-closebtn'; close.textContent = 'Close';
  close.addEventListener('click', () => hide('ownkey'));
  body.appendChild(close);                       // Close sits up here, away from the thumb; Save has the big bottom button
  $('ownkey-foot').appendChild(check);
}
async function refreshUsage() { try { updateUsage((await api('/api/state')).usage); } catch (e) { /* ignore */ } }
$('m-key').addEventListener('click', () => { hide('menu'); renderOwnKey(); show('ownkey'); });

// ---- export / delete ----
$('m-export').addEventListener('click', () => { hide('menu'); location.href = '/api/export'; });
$('m-delete').addEventListener('click', async () => {
  hide('menu');
  if (!(await askConfirm('Delete your account?', 'Your chats, memory and settings are erased for good. You can export them first.', 'Continue'))) return;
  const pw = window.prompt('Type your password to confirm');
  if (!pw) return;
  try { await api('/api/account/delete', { method: 'POST', body: { password: pw } }); location.reload(); }
  catch (e) { toast(e.message, true); }
});

(async function boot() {
  if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    // A new release's service worker has taken over: reload once so the new files show right away.
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloading) { reloading = true; location.reload(); } });
    navigator.serviceWorker.register('/sw.js?v=' + CLIENT_VERSION).catch(() => {});
  }
  await waitForServer();
  try {
    const me = await api('/api/me');
    if (!me.configured) { $('wake-text').textContent = 'Server is missing BETA_PASSWORD.'; return; }
    if (me.authed) startApp('wake'); else showLogin();
  } catch (e) { showLogin(); }
})();
