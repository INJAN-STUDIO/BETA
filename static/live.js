'use strict';
/* B.E.T.A. Live voice conversation (experiment). The phone talks to Google's Gemini Live directly using a short-lived token
   made by the server. Uses helpers from app.js ($, api, toast, show, hide, addMessage). */
(function () {
  const WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=';
  let L = null;      // the running conversation, or null

  const setStatus = (t) => { const e = $('live-status'); if (e) e.textContent = t; };
  const setOrb = (cls) => { const e = $('live-orb'); if (e) e.className = 'live-orb ' + (cls || ''); };

  function b64FromBytes(bytes) {
    let s = ''; const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(s);
  }
  function downsample(f32, from, to) {
    if (from === to) return f32;
    const ratio = from / to, n = Math.floor(f32.length / ratio), out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio), b = Math.min(f32.length, Math.floor((i + 1) * ratio));
      let sum = 0; for (let j = a; j < b; j++) sum += f32[j];
      out[i] = sum / Math.max(1, b - a);
    }
    return out;
  }
  function pcm16(f32) {
    const o = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) { const v = Math.max(-1, Math.min(1, f32[i])); o[i] = v < 0 ? v * 0x8000 : v * 0x7fff; }
    return new Uint8Array(o.buffer);
  }

  function playChunk(b64) {
    if (!L || !L.ctx || L.discard) return;
    const bin = atob(b64), n = bin.length >> 1, buf = L.ctx.createBuffer(1, n, 24000), ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v >= 0x8000) v -= 0x10000; ch[i] = v / 0x8000; }
    const src = L.ctx.createBufferSource(); src.buffer = buf; src.connect(L.ctx.destination);
    const now = L.ctx.currentTime; if (L.playAt < now + 0.03) L.playAt = now + 0.03;
    src.start(L.playAt); L.playAt += buf.duration; L.sources.push(src);
    src.onended = () => { L && (L.sources = L.sources.filter((x) => x !== src)); };
    setOrb('speaking'); setStatus('B.E.T.A. is talking…');
  }
  function stopPlayback() {
    if (!L) return;
    L.sources.forEach((s) => { try { s.stop(); } catch (e) { /* already ended */ } });
    L.sources = []; L.playAt = 0;
  }

  function flushUser() { if (L.inBuf.trim()) L.turns.push({ role: 'user', text: L.inBuf.trim() }); L.inBuf = ''; }
  function flushBeta() { if (L.outBuf.trim()) L.turns.push({ role: 'assistant', text: (L.searched ? '🔎 ' : '') + L.outBuf.trim() }); L.outBuf = ''; L.searched = false; }

  function onServer(msg) {
    if (msg.setupComplete) { L.ready = true; if (L.tries === 2) toast("Connected without web search or tools. Google said: " + (L.failures[L.failures.length - 1] || 'no reason given'), true); if (!L.stream) startMic(); setOrb('listening'); setStatus('Listening… just talk'); return; }
    if (msg.goAway) { setStatus('Wrapping up…'); end(); return; }
    if (msg.toolCall && msg.toolCall.functionCalls) { runTools(msg.toolCall.functionCalls); return; }
    const sc = msg.serverContent; if (!sc) return;
    if (sc.interrupted) { L.discard = false; stopPlayback(); flushBeta(); setOrb('listening'); setStatus('Listening…'); }
    if (sc.inputTranscription && sc.inputTranscription.text) { if (L.outBuf) flushBeta(); L.inBuf += sc.inputTranscription.text; }
    if (sc.outputTranscription && sc.outputTranscription.text) { if (L.inBuf) flushUser(); L.outBuf += sc.outputTranscription.text; }
        const parts = sc.modelTurn && sc.modelTurn.parts;
    if (parts) parts.forEach((p) => { if (p.inlineData && p.inlineData.data) playChunk(p.inlineData.data); });
    if (sc.turnComplete) {
      L.discard = false; flushUser(); flushBeta();
      const wait = Math.max(0, (L.playAt - (L.ctx ? L.ctx.currentTime : 0)) * 1000);
      setTimeout(() => { if (L && L.sources.length === 0) { setOrb('listening'); setStatus('Listening… just talk'); } }, wait + 150);
    }
  }

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // A task goes through the normal chat pipeline (so pictures, files, approval cards all show up in the chat), then the result is told to the voice.
  async function runTask(text) {
    if (typeof busy !== 'undefined' && busy) return 'The assistant is still busy with another message. Tell the user to wait a moment and ask again.';
    mini(true);
    addMessage('user', '\u{1F399} ' + text);
    setBusy(true); showThinking();
    let result = '', fin = false;
    const run = (async () => {
      try {
        const { job } = await api('/api/send', { method: 'POST', body: { text, files: [], videos: [] } });
        currentJob = job; let after = 0;
        for (;;) {
          const p = await api('/api/poll?job=' + job + '&after=' + after + '&h=0');
          after = p.next; updateUsage(p.usage);
          p.events.forEach((ev) => { if (ev.type === 'reply') { result = ev.text; fin = true; } if (ev.type === 'error') { result = 'It failed: ' + ev.text; fin = true; } handleEvent(ev); });
          if (p.done || fin) break;
          await wait(800);
        }
      } catch (e) { result = 'It failed: ' + ((e && e.message) || 'unknown problem'); }
      finally { setBusy(false); }
      return result || 'Done.';
    })();
    const out = await Promise.race([run, wait(110000).then(() => 'It is still working. The result will show up in the chat when it is done.')]);
    return String(out).slice(0, 3000);
  }

  async function runTools(calls) {
    const ws = L && L.ws, out = [];
    L.searched = calls.some((c) => c.name === 'web_search') || L.searched;
    setStatus(calls.some((c) => c.name === 'do_task') ? '\u{1F6E0} Working on it…' : '\u{1F50E} Searching the web…'); setOrb('connecting');
    for (const c of calls) {
      let output = 'No result.';
      const a = c.args || {};
      if (c.name === 'web_search') {
        try { output = (await api('/api/live/search', { method: 'POST', body: { query: String(a.query || '') } })).output; }
        catch (e) { output = 'The search failed. Tell the user you could not reach the web just now.'; }
      } else if (c.name === 'do_task') {
        output = await runTask(String(a.request || ''));
      }
      out.push({ id: c.id, name: c.name, response: { output } });
    }
    if (L && L.ws === ws && ws.readyState === 1) ws.send(JSON.stringify({ toolResponse: { functionResponses: out } }));
    if (L) setStatus(calls.some((c) => c.name === 'do_task') ? '\u{1F6E0} Done' : '\u{1F50E} Searched the web');
  }

  function mini(on) { const o = $('live'); if (o) o.classList.toggle('mini', !!on); }

  async function startMic() {
    // Ask Android for the microphone first (same permission the keyboard-free voice button uses), then open it.
    try {
      const sp = (typeof nativePlugin === 'function') ? nativePlugin('SpeechRecognition') : null;
      if (sp) {
        let perm = await sp.checkPermissions();
        if (!perm || perm.speechRecognition !== 'granted') await sp.requestPermissions();
      }
    } catch (e) { /* carry on: the browser asks too */ }
    let lastErr = null;
    for (const constraints of [{ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }, { audio: true }]) {
      try { L.stream = await navigator.mediaDevices.getUserMedia(constraints); lastErr = null; break; } catch (e) { lastErr = e; }
    }
    if (lastErr) {
      const n = (lastErr && lastErr.name) || 'error';
      const why = (n === 'NotAllowedError' || n === 'SecurityError') ? 'The phone or app blocked the microphone'
        : (n === 'NotFoundError') ? 'No microphone was found' : (n === 'NotReadableError') ? 'Another app is using the microphone' : 'The microphone could not be opened';
      toast(why + ' (' + n + (lastErr.message ? ': ' + String(lastErr.message).slice(0, 80) : '') + ').', true); end(true); return;
    }
    if (!L) { return; }
    const src = L.ctx.createMediaStreamSource(L.stream);
    const proc = L.ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (ev) => {
      if (!L || !L.ready || L.muted || !L.ws || L.ws.readyState !== 1) return;
      if (L.sources.length || L.ctx.currentTime < L.playAt + 0.25) return;      // don't listen while B.E.T.A. talks: the phone's own speaker would cut him off
      const data = pcm16(downsample(ev.inputBuffer.getChannelData(0), L.ctx.sampleRate, 16000));
      L.ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64FromBytes(data), mimeType: 'audio/pcm;rate=16000' } } }));
    };
    const mute = L.ctx.createGain(); mute.gain.value = 0;      // keeps the processor running without echoing the mic
    src.connect(proc); proc.connect(mute); mute.connect(L.ctx.destination);
    L.proc = proc; L.src = src;
  }

  const FEMALE = ['Achernar','Aoede','Autonoe','Callirrhoe','Despina','Erinome','Gacrux','Kore','Laomedeia','Leda','Pulcherrima','Sulafat','Vindemiatrix','Zephyr'];
  // Changing the voice during a call: Google can't swap voices mid-conversation, so reconnect with the new voice and hand the new
  // connection what was said so far (a fresh token is made for it).
  async function switchVoice(name) {
    try { localStorage.setItem('beta_live_voice', name); } catch (e) { /* storage off */ }
    if (!L || !L.ready) { toast('Voice changes the next time you start a live chat.'); return; }
    const cur = L; cur.switching = true; cur.ready = false;
    setStatus('Switching voice…'); setOrb('connecting'); stopPlayback();
    flushUser(); flushBeta();
    let info;
    try {
      info = await api('/api/live/token', { method: 'POST', body: {} });
      if (!info || info.error) throw new Error((info && info.error) || "Couldn't switch the voice.");
    } catch (e) { cur.switching = false; cur.ready = true; setOrb('listening'); setStatus('Listening… just talk'); toast((e && e.message) || "Couldn't switch the voice."); return; }
    if (L !== cur) return;
    const recent = cur.turns.slice(-12).map((t) => (t.role === 'user' ? 'User: ' : 'You: ') + t.text.replace(/^\u{1F50E} /u, '').slice(0, 400)).join('\n');
    if (recent) info.system += '\n\nTHE LIVE CONVERSATION SO FAR (you were just talking with the user; the voice changed, so carry on naturally and do not greet again):\n' + recent;
    const old = cur.ws; cur.ws = null; try { old && old.close(); } catch (e) { /* closed */ }
    connect(info, 0);
    cur.switching = false;
  }

  function pickedVoice(info) {
    let v = ''; try { v = localStorage.getItem('beta_live_voice') || ''; } catch (e) { /* storage off */ }
    return (info.voices || []).indexOf(v) >= 0 ? v : (info.voice || 'Kore');
  }
  function fillVoices(info) {
    const sel = $('live-voice'); if (!sel || sel.options.length) return;
    [['Female', true], ['Male', false]].forEach(([label, fem]) => {
      const g = document.createElement('optgroup'); g.label = label;
      (info.voices || []).filter((n) => (FEMALE.indexOf(n) >= 0) === fem).forEach((n) => { const o = document.createElement('option'); o.value = n; o.textContent = n + ' (' + label.toLowerCase() + ')'; g.appendChild(o); });
      if (g.children.length) sel.appendChild(g);
    });
    sel.value = pickedVoice(info);
    const heard = {};      // voices already heard this session play again instantly
    $('live-preview').onclick = async () => {
      const btn = $('live-preview'); btn.disabled = true; const old = btn.textContent; btn.textContent = '…';
      try {
        let url = heard[sel.value];
        if (!url) {
        const res = await fetch('/api/live/preview', { method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'beta' }, body: JSON.stringify({ voice: sel.value }) });
        if (!res.ok) { let m = ''; try { m = (await res.json()).error; } catch (e) { /* not json */ } throw new Error(m || 'No sample available.'); }
        url = heard[sel.value] = URL.createObjectURL(await res.blob());
        }
        if (L && L.previewAudio) { try { L.previewAudio.pause(); } catch (e) { /* ignore */ } }
        const a = new Audio(url); if (L) L.previewAudio = a; await a.play();
      } catch (e) { toast((e && e.message) || "Couldn't play the sample.", true); }
      finally { btn.disabled = false; btn.textContent = old; }
    };
    sel.onchange = () => switchVoice(sel.value);
  }
  // Web search is B.E.T.A.'s own tool (the server looks it up); if Google refuses even that, it connects without search.
  const SEARCH_TOOL = [{ functionDeclarations: [
    { name: 'web_search', description: 'Search the web for current or factual information (news, dates, prices, releases, scores) or anything you are not sure of.',
      parameters: { type: 'OBJECT', properties: { query: { type: 'STRING', description: 'what to search for' } }, required: ['query'] } },
    { name: 'do_task', description: 'Have the full B.E.T.A. assistant do something for the user: make or edit files, pictures, previews, 3D, videos, voice-overs, save or look up long-term memory, mail, and anything else B.E.T.A. can do in the normal chat. The result also appears in the chat. Use it whenever the user asks you to DO or MAKE something rather than just talk.',
      parameters: { type: 'OBJECT', properties: { request: { type: 'STRING', description: 'a clear, complete instruction for the assistant, including every detail the user gave' } }, required: ['request'] } }] }];
  // Attempts, in order: English lock + tools, then tools only, then nothing extra. (If Google refuses an option, the next attempt drops it.)
  const ATTEMPTS = [{ tools: true, lang: true }, { tools: true, lang: false }, { tools: false, lang: false }];
  function setupMessage(info, n) {
    const at = ATTEMPTS[n];
    const speech = { voiceConfig: { prebuiltVoiceConfig: { voiceName: pickedVoice(info) } } };
    if (at.lang) speech.languageCode = 'en-US';
    const gen = { responseModalities: ['AUDIO'], speechConfig: speech };
    const sys = at.tools ? info.system : info.system + '\n\nWeb search is NOT available in this conversation. If asked to search, say so plainly and suggest the normal chat.';
    const setup = { model: info.model, systemInstruction: { parts: [{ text: sys }] }, generationConfig: gen,
                    inputAudioTranscription: {}, outputAudioTranscription: {} };
    if (at.tools) setup.tools = SEARCH_TOOL;
    return { setup };
  }

  function connect(info, n) {
    const ws = new WebSocket(WS_URL + encodeURIComponent(info.token));
    L.ws = ws; L.tries = n;
    ws.onopen = () => ws.send(JSON.stringify(setupMessage(info, n)));
    ws.onmessage = async (ev) => {
      let txt = ev.data; if (typeof txt !== 'string') { try { txt = await ev.data.text(); } catch (e) { return; } }
      let msg; try { msg = JSON.parse(txt); } catch (e) { return; }
      if (L && L.ws === ws) onServer(msg);
    };
    ws.onerror = () => { /* onclose explains */ };
    ws.onclose = (ev) => {
      if (!L || L.ending || L.ws !== ws) return;
      const reason = String(ev.reason || ('code ' + ev.code)).slice(0, 200);
      if (!L.ready && n < ATTEMPTS.length - 1) { L.failures.push(reason); connect(info, n + 1); return; }
      const why = L.ready ? 'The live conversation ended.' : "Couldn't start live voice (" + reason + ').';
      toast(why, !L.ready); end(true);
    };
  }

  async function start() {
    if (L) return;
    if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { toast("This phone can't open the microphone here.", true); return; }
    show('live'); setOrb('connecting'); setStatus('Connecting…');
    L = { ws: null, ctx: null, stream: null, proc: null, src: null, sources: [], playAt: 0, ready: false, muted: false, discard: false, searched: false,
          inBuf: '', outBuf: '', turns: [], ending: false, tries: 0, failures: [], timer: null };
    let info;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      try { L.ctx = new AC({ sampleRate: 16000 }); } catch (e) { L.ctx = new AC(); }       // 16 kHz lets the browser resample cleanly
      if (L.ctx.resume) await L.ctx.resume();
      info = await api('/api/live/token', { method: 'POST', body: {} });
    } catch (e) { toast((e && e.message) || "Couldn't start live voice.", true); end(true); return; }
    if (!L) return;
    fillVoices(info);
    L.timer = setTimeout(() => { toast('Live conversation time is up.'); end(); }, ((info.max_seconds || 840) * 1000));
    connect(info, 0);
  }

  async function end(silent) {
    if (!L) return;
    const cur = L; L = null; cur.ending = true;
    try { clearTimeout(cur.timer); } catch (e) { /* none */ }
    try { cur.ws && cur.ws.readyState <= 1 && cur.ws.close(); } catch (e) { /* closed */ }
    try { cur.proc && cur.proc.disconnect(); cur.src && cur.src.disconnect(); } catch (e) { /* ignore */ }
    try { cur.stream && cur.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* ignore */ }
    cur.sources.forEach((s) => { try { s.stop(); } catch (e) { /* ignore */ } });
    try { cur.ctx && cur.ctx.close(); } catch (e) { /* ignore */ }
    L = cur; flushUser(); flushBeta(); L = null;
    mini(false); hide('live');
    if (cur.turns.length) {
      try {
        await api('/api/live/save', { method: 'POST', body: { turns: cur.turns } });
        cur.turns.forEach((t, i) => addMessage(t.role, (i === 0 ? '🎙 ' : '') + t.text, false));
      } catch (e) { if (!silent) toast("The conversation couldn't be saved to the chat.", true); }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const open = $('m-live'); if (!open) return;
    open.addEventListener('click', () => { hide('menu'); start(); });
    $('live-talk').addEventListener('click', () => {
      if (!L) return; L.discard = true; stopPlayback(); setOrb('listening'); setStatus('Listening… go ahead');
    });
    $('live-min').addEventListener('click', () => mini(true));
    $('live-expand').addEventListener('click', () => mini(false));
    $('live-end').addEventListener('click', () => end());
    $('live-mute').addEventListener('click', () => {
      if (!L) return; L.muted = !L.muted;
      $('live-mute').textContent = L.muted ? 'Unmute' : 'Mute';
      if (L.muted) { setOrb('muted'); setStatus('Muted'); } else { setOrb('listening'); setStatus('Listening… just talk'); }
    });
  });
  window.__betaLive = { start, end, get state() { return L; } };
})();
