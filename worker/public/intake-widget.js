/*!
 * Embeddable AI intake & quote chat widget.
 *
 * Usage:
 *   <script src="https://YOUR-WORKER.workers.dev/intake-widget.js" async
 *           data-title="Summit Decks & Patios"
 *           data-subtitle="Ask us anything or get a quote"
 *           data-greeting="Hi! Want a quick quote, or have a question?"
 *           data-accent="#1f6f43"
 *           data-position="right"></script>
 *
 * Optional attributes:
 *   data-endpoint    API origin. Defaults to the origin this script was loaded from.
 *   data-position    "right" (default) or "left".
 *   data-storage     "session" (default, survives page navigation) or "none".
 *   data-disclaimer    Footer text always visible in the chat panel.
 *   data-privacy-url   If set, adds a "Privacy" link after the footer text.
 *
 * No dependencies. Styles are isolated in a shadow root.
 */
(() => {
  'use strict';

  const script = document.currentScript;
  if (!script) return;

  const scriptOrigin = (() => {
    try {
      return new URL(script.src, location.href).origin;
    } catch {
      return location.origin;
    }
  })();

  const cfg = {
    endpoint: (script.dataset.endpoint || scriptOrigin).replace(/\/$/, ''),
    title: script.dataset.title || 'Chat with us',
    subtitle: script.dataset.subtitle || 'Usually replies in seconds',
    greeting: script.dataset.greeting || 'Hi! How can I help today?',
    accent: script.dataset.accent || '#1f6f43',
    position: script.dataset.position === 'left' ? 'left' : 'right',
    storage: script.dataset.storage === 'none' ? null : 'session',
    disclaimer: script.dataset.disclaimer || 'Automated AI assistant · prices shown are estimates, not final quotes',
    privacyUrl: script.dataset.privacyUrl || '',
  };

  const storageKey = 'aiq:' + cfg.endpoint;

  // ---------- state ----------
  let messages = []; // [{role: 'user'|'assistant', text}]
  let leadSubmitted = false;
  let busy = false;
  let open = false;

  function loadState() {
    if (!cfg.storage) return;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (Array.isArray(saved.messages)) messages = saved.messages;
      leadSubmitted = Boolean(saved.leadSubmitted);
    } catch {
      /* corrupted state - start fresh */
    }
  }

  function saveState() {
    if (!cfg.storage) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ messages, leadSubmitted }));
    } catch {
      /* storage full or blocked - non-fatal */
    }
  }

  // ---------- DOM ----------
  const host = document.createElement('div');
  host.id = 'aiq-widget';
  const root = host.attachShadow({ mode: 'open' });
  const side = cfg.position;

  root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  .wrap {
    position: fixed; bottom: 20px; ${side}: 20px; z-index: 2147483000;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    font-size: 15px; line-height: 1.45; color: #1a1a1a;
  }
  .launcher {
    width: 56px; height: 56px; border-radius: 50%; border: none; cursor: pointer;
    background: ${cfg.accent}; color: #fff; display: flex; align-items: center; justify-content: center;
    box-shadow: 0 4px 16px rgba(0,0,0,.25); transition: transform .15s ease;
  }
  .launcher:hover { transform: scale(1.06); }
  .launcher svg { width: 26px; height: 26px; }
  .badge {
    position: absolute; top: -2px; ${side === 'right' ? 'left' : 'right'}: -2px;
    width: 12px; height: 12px; border-radius: 50%; background: #e5484d; border: 2px solid #fff;
  }
  .panel {
    position: absolute; bottom: 72px; ${side}: 0; width: 370px; max-width: calc(100vw - 32px);
    height: 540px; max-height: calc(100vh - 110px); max-height: calc(100dvh - 110px);
    background: #fff; border-radius: 16px; overflow: hidden;
    box-shadow: 0 12px 40px rgba(0,0,0,.28); display: none; flex-direction: column;
  }
  .panel.open { display: flex; }
  .head { background: ${cfg.accent}; color: #fff; padding: 14px 16px; display: flex; align-items: center; gap: 10px; }
  .head .titles { flex: 1; min-width: 0; }
  .head .t { font-weight: 600; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .head .s { font-size: 12px; opacity: .85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .head button {
    background: none; border: none; color: #fff; cursor: pointer; padding: 6px;
    border-radius: 6px; display: flex; opacity: .85;
  }
  .head button:hover { opacity: 1; background: rgba(255,255,255,.15); }
  .log { flex: 1; overflow-y: auto; padding: 14px 12px; background: #f6f7f8; }
  .msg { max-width: 84%; padding: 9px 12px; border-radius: 14px; margin: 0 0 8px; white-space: pre-wrap; word-wrap: break-word; }
  .msg.bot { background: #fff; border: 1px solid #e6e8ea; border-bottom-left-radius: 4px; }
  .msg.user { background: ${cfg.accent}; color: #fff; margin-left: auto; border-bottom-right-radius: 4px; }
  .msg.err { background: #fdecec; border: 1px solid #f5c2c2; color: #8a1f1f; font-size: 13px; }
  .msg.err button { border: none; background: none; color: #8a1f1f; text-decoration: underline; cursor: pointer; font: inherit; padding: 0; }
  .typing { display: inline-flex; gap: 4px; padding: 12px 14px; }
  .typing i { width: 7px; height: 7px; border-radius: 50%; background: #b6bcc2; animation: aiqb 1.2s infinite; }
  .typing i:nth-child(2) { animation-delay: .15s; }
  .typing i:nth-child(3) { animation-delay: .3s; }
  @keyframes aiqb { 0%, 60%, 100% { opacity: .35; transform: translateY(0); } 30% { opacity: 1; transform: translateY(-3px); } }
  .inputrow { display: flex; gap: 8px; padding: 10px; border-top: 1px solid #e6e8ea; background: #fff; }
  .inputrow textarea {
    flex: 1; resize: none; border: 1px solid #d4d8dc; border-radius: 10px; padding: 9px 12px;
    font: inherit; max-height: 96px; outline: none;
  }
  .inputrow textarea:focus { border-color: ${cfg.accent}; }
  .inputrow button {
    border: none; background: ${cfg.accent}; color: #fff; border-radius: 10px; width: 42px;
    cursor: pointer; display: flex; align-items: center; justify-content: center; flex: none;
  }
  .inputrow button:disabled { opacity: .5; cursor: default; }
  .foot { text-align: center; font-size: 11px; color: #9aa1a8; padding: 0 0 8px; background: #fff; }
  @media (max-width: 480px) {
    .panel { position: fixed; inset: 0; width: 100%; height: 100%; max-width: none; max-height: none; border-radius: 0; bottom: 0; }
  }
</style>
<div class="wrap">
  <div class="panel" role="dialog" aria-label="${cfg.title}">
    <div class="head">
      <div class="titles">
        <div class="t"></div>
        <div class="s"></div>
      </div>
      <button type="button" class="reset" title="Start over" aria-label="Start a new conversation">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
      </button>
      <button type="button" class="close" aria-label="Close chat">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="log" role="log" aria-live="polite"></div>
    <div class="inputrow">
      <textarea rows="1" maxlength="2000" placeholder="Type a message…" aria-label="Your message"></textarea>
      <button type="button" class="send" aria-label="Send message">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
      </button>
    </div>
    <div class="foot"></div>
  </div>
  <button type="button" class="launcher" aria-label="Open chat">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
    <span class="badge" hidden></span>
  </button>
</div>`;

  const $ = (sel) => root.querySelector(sel);
  $('.head .t').textContent = cfg.title;
  $('.head .s').textContent = cfg.subtitle;
  $('.foot').textContent = cfg.disclaimer;
  if (cfg.privacyUrl) {
    const foot = $('.foot');
    foot.append(' · ');
    const a = document.createElement('a');
    a.href = cfg.privacyUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = 'Privacy';
    a.style.color = 'inherit';
    foot.appendChild(a);
  }
  const panel = $('.panel');
  const log = $('.log');
  const input = $('.inputrow textarea');
  const sendBtn = $('.send');
  const launcher = $('.launcher');
  const badge = $('.badge');

  // ---------- rendering ----------
  function addBubble(role, text) {
    const el = document.createElement('div');
    el.className = 'msg ' + (role === 'user' ? 'user' : 'bot');
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  function addTyping() {
    const el = document.createElement('div');
    el.className = 'msg bot typing';
    el.innerHTML = '<i></i><i></i><i></i>';
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    return el;
  }

  function addError(onRetry, text) {
    const el = document.createElement('div');
    el.className = 'msg err';
    el.append((text || 'Something went wrong.') + ' ');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Try again';
    btn.addEventListener('click', () => {
      el.remove();
      onRetry();
    });
    el.appendChild(btn);
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }

  function renderAll() {
    log.textContent = '';
    if (!messages.length) {
      messages.push({ role: 'assistant', text: cfg.greeting });
      saveState();
    }
    for (const m of messages) addBubble(m.role, m.text);
  }

  // ---------- networking ----------
  // The API rejects conversations over 40 messages; send only the most recent
  // turns (with headroom) so long chats keep working instead of dead-ending.
  const MAX_SENT_MESSAGES = 36;

  async function requestReply() {
    busy = true;
    sendBtn.disabled = true;
    const typing = addTyping();
    try {
      const res = await fetch(cfg.endpoint + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: messages.slice(-MAX_SENT_MESSAGES), leadSubmitted, page: location.href }),
      });
      if (res.status === 429) {
        typing.remove();
        addError(requestReply, 'Too many messages too quickly — wait a minute, then');
        return;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      typing.remove();
      leadSubmitted = leadSubmitted || Boolean(data.leadSubmitted);
      messages.push({ role: 'assistant', text: data.reply });
      saveState();
      addBubble('assistant', data.reply);
      if (!open) badge.hidden = false;
    } catch {
      typing.remove();
      addError(requestReply);
    } finally {
      busy = false;
      sendBtn.disabled = false;
      if (open) input.focus();
    }
  }

  function send() {
    const text = input.value.trim();
    if (!text || busy) return;
    input.value = '';
    input.style.height = 'auto';
    messages.push({ role: 'user', text });
    saveState();
    addBubble('user', text);
    requestReply();
  }

  // ---------- events ----------
  function setOpen(next) {
    open = next;
    panel.classList.toggle('open', open);
    launcher.setAttribute('aria-label', open ? 'Close chat' : 'Open chat');
    if (open) {
      badge.hidden = true;
      log.scrollTop = log.scrollHeight;
      input.focus();
    }
  }

  launcher.addEventListener('click', () => setOpen(!open));
  $('.close').addEventListener('click', () => setOpen(false));
  $('.reset').addEventListener('click', () => {
    if (busy) return;
    messages = [];
    leadSubmitted = false;
    saveState();
    renderAll();
    input.focus();
  });
  sendBtn.addEventListener('click', send);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send();
    }
    if (e.key === 'Escape') setOpen(false);
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 96) + 'px';
  });

  // ---------- boot ----------
  loadState();
  renderAll();
  if (messages.length <= 1) badge.hidden = false; // nudge first-time visitors

  const mount = () => document.body.appendChild(host);
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
