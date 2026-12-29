(function () {
  'use strict';

  // Read current script tag and data attributes
  var currentScript = document.currentScript || (function () {
    var scripts = document.getElementsByTagName('script');
    return scripts[scripts.length - 1];
  })();

  if (!currentScript) return;

  var publicAgentId = currentScript.getAttribute('data-agent-id');
  if (!publicAgentId) {
    console.error('[Ragentric Widget] Error: data-agent-id attribute is required.');
    return;
  }
  var customLogoAttr = currentScript.getAttribute('data-logo') || '';
  var rawAccentAttr = (currentScript.getAttribute('data-accent-color') || '').trim();
  var validAccent = /^#[0-9a-fA-F]{3,8}$/.test(rawAccentAttr) ? rawAccentAttr : '';
  var customPosAttr = (currentScript.getAttribute('data-position') || '').trim().toLowerCase();
  var accentColor = validAccent || '#15112B';
  var accentHover = validAccent || '#2D2750';
  var coralAccent = validAccent || '#FF6B4A';
  var hasCustomTheme = false;
  var currentTheme = {
    layout_style: 'classic',
    primary_color: accentColor,
    accent_color: coralAccent,
    surface_mode: 'light',
    corner_style: 'rounded',
    font_style: 'modern',
    header_style: 'gradient',
    launcher_style: 'pill',
    launcher_label: 'Chat with us',
    position: customPosAttr === 'bottom-left' ? 'bottom-left' : 'bottom-right',
    nudge_message: 'Hi! Have a question? Ask us anything.',
    tagline: '',
    starter_prompts: [],
    show_ai_disclaimer: false,
    require_terms: false,
    terms_url: '',
    terms_label: ''
  };
  var companyName = '';
  var companyLogoUrl = '';
  var activeLogoUrl = '';
  var isConciergeLayout = false;
  var showBrandingFlag = true;
  var termsAcceptedDate = null;
  try {
    termsAcceptedDate = sessionStorage.getItem('ragentric_terms_' + publicAgentId) || null;
  } catch (e) {}

  function relLum(hex) {
    var rgb = hexToRgbArr(hex).map(function (v) {
      var s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  function safeHttpOnly(raw) {
    if (!raw || typeof raw !== 'string') return '';
    var s = raw.trim();
    return /^https?:\/\/[^\s<>"']+$/i.test(s) && s.length <= 300 ? s : '';
  }

  function safeCssImgUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!/^(https?:\/\/[^\s<>"'()\\]+|data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+)$/i.test(s)) {
      return '';
    }
    return s;
  }

  function normalizeHex(hex, fallback) {
    if (!hex || typeof hex !== 'string') return fallback;
    var clean = hex.trim();
    if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
      return ('#' + clean[1] + clean[1] + clean[2] + clean[2] + clean[3] + clean[3]).toUpperCase();
    }
    return /^#[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : fallback;
  }

  function hexToRgbArr(hex) {
    var clean = normalizeHex(hex, '#15112B').slice(1);
    return [
      parseInt(clean.slice(0, 2), 16) || 21,
      parseInt(clean.slice(2, 4), 16) || 17,
      parseInt(clean.slice(4, 6), 16) || 43
    ];
  }

  function hexToRgba(hex, alpha) {
    var rgb = hexToRgbArr(hex);
    return 'rgba(' + rgb[0] + ', ' + rgb[1] + ', ' + rgb[2] + ', ' + alpha + ')';
  }

  function mixHex(a, b, ratio) {
    var rA = hexToRgbArr(a);
    var rB = hexToRgbArr(b);
    var t = Math.max(0, Math.min(1, ratio));
    var parts = [0, 1, 2].map(function (i) {
      var v = Math.round(rA[i] + (rB[i] - rA[i]) * t);
      return v.toString(16).padStart(2, '0');
    });
    return ('#' + parts.join('')).toUpperCase();
  }

  function getContrastInk(hex) {
    var rgb = hexToRgbArr(hex).map(function (v) {
      var s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    var lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    return lum > 0.42 ? '#15112B' : '#FFFFFF';
  }

  var accentShadow = hexToRgba(accentColor, 0.32);
  var accentRing = hexToRgba(accentColor, 0.16);

  // Derive API base from script src or default to current origin
  var scriptUrl = new URL(currentScript.src, window.location.href);
  var apiBase = scriptUrl.origin;

  var sessionToken = null;
  var sessionId = null;
  var agentName = 'AI Support';
  var addToCartMode = 'event';
  var isOpen = false;
  var isSending = false;
  var pollTimer = null;
  var lastHumanMsgId = null;
  var seenHumanIds = {};
  var activeStreamCtrl = null;
  var storedHistory = [];
  var unreadCount = 0;
  var STORAGE_KEY = 'rg_wgt_' + publicAgentId;
  var SESSION_TTL_MS = 6 * 60 * 60 * 1000;

  function loadStoredState() {
    try {
      var raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.sessionToken || !parsed.savedAt || (Date.now() - parsed.savedAt) > SESSION_TTL_MS) {
        window.localStorage.removeItem(STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function saveStoredState() {
    try {
      if (!sessionToken) return;
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        sessionToken: sessionToken,
        sessionId: sessionId,
        history: storedHistory.slice(-40),
        savedAt: Date.now()
      }));
    } catch (e) {}
  }

  function clearStoredState() {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch (e) {}
  }

  function pushHistory(role, text, messageId) {
    storedHistory.push({ role: role, text: String(text || '').slice(0, 4000), messageId: messageId || null });
    if (storedHistory.length > 40) storedHistory = storedHistory.slice(-40);
    saveStoredState();
  }

  // Avoid duplicate widget mounts if script is loaded more than once
  var existingHost = document.getElementById('agentforge-widget-root');
  if (existingHost) {
    existingHost.remove();
  }

  // Create isolated Shadow DOM host so host page CSS cannot bleed into widget elements
  var host = document.createElement('div');
  host.id = 'agentforge-widget-root';
  host.setAttribute(
    'style',
    'all: initial; position: fixed; bottom: 24px; right: 24px; z-index: 2147483647; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;'
  );
  document.body.appendChild(host);

  var shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

  var style = document.createElement('style');
  style.textContent = `
    :host {
      --af-primary: ${accentColor};
      --af-primary-ink: #ffffff;
      --af-accent: ${coralAccent};
      --af-accent-ink: #ffffff;
      --af-primary-shadow: ${accentShadow};
      --af-primary-ring: ${accentRing};
      --af-header-bg: linear-gradient(135deg, ${accentColor} 0%, ${mixHex(accentColor, coralAccent, 0.42)} 100%);
      --af-header-text: #ffffff;
      --af-header-sub: rgba(255, 255, 255, 0.82);
      --af-header-border: transparent;
      --af-header-btn-bg: rgba(255, 255, 255, 0.16);
      --af-header-btn-border: rgba(255, 255, 255, 0.28);
      --af-shell-bg: #ffffff;
      --af-body-bg: #f8f9fc;
      --af-card-bg: #ffffff;
      --af-card-border: #e5e7eb;
      --af-muted-bg: #f1f5f9;
      --af-text: #15112b;
      --af-text-sub: #475569;
      --af-text-muted: #8a879d;
      --af-radius-win: 20px;
      --af-radius-card: 14px;
      --af-radius-bubble: 16px;
      --af-radius-input: 999px;
      --af-radius-btn: 10px;
      --af-font-body: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --af-font-heading: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      all: initial;
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 2147483647;
      font-family: var(--af-font-body);
      color: var(--af-text);
      font-size: 14px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    .af-launcher-wrap {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 10px;
    }
    .af-launcher-wrap.left {
      align-items: flex-start;
    }
    .af-nudge {
      display: none;
      align-items: center;
      gap: 8px;
      max-width: 250px;
      padding: 10px 12px 10px 14px;
      background: var(--af-card-bg);
      color: var(--af-text);
      border: 1px solid var(--af-card-border);
      border-radius: 16px;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.14);
      font-size: 12.5px;
      font-weight: 500;
      line-height: 1.35;
      cursor: pointer;
      animation: af-pop-in 0.25s cubic-bezier(0.22, 1, 0.36, 1) both;
      font-family: var(--af-font-body);
    }
    .af-nudge.show {
      display: inline-flex;
    }
    .af-nudge-close {
      background: transparent;
      border: none;
      color: var(--af-text-muted);
      font-size: 14px;
      line-height: 1;
      padding: 2px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .af-launcher {
      height: 56px;
      min-width: 56px;
      border-radius: 999px;
      background: var(--af-header-bg);
      color: var(--af-header-text);
      box-shadow: 0 8px 24px var(--af-primary-shadow);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 9px;
      cursor: pointer;
      transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.2s;
      border: 1px solid rgba(255, 255, 255, 0.12);
      outline: none;
      overflow: hidden;
      padding: 0;
      margin: 0;
      font-family: var(--af-font-body);
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .af-launcher.pill {
      padding: 0 20px 0 12px;
      background: var(--af-primary);
      color: var(--af-primary-ink);
    }
    .af-launcher.circle {
      width: 58px;
      height: 58px;
      background: var(--af-primary);
      color: var(--af-primary-ink);
    }
    .af-launcher:hover {
      transform: translateY(-2px) scale(1.03);
    }
    .af-launcher-icon {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      flex-shrink: 0;
    }
    .af-launcher-label {
      white-space: nowrap;
    }
    .af-launcher.circle .af-launcher-label {
      display: none;
    }
    .af-window {
      display: none;
      width: 388px;
      height: 600px;
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 104px);
      background: var(--af-shell-bg);
      border-radius: var(--af-radius-win);
      box-shadow: 0 20px 56px rgba(15, 23, 42, 0.22);
      border: 1px solid var(--af-card-border);
      flex-direction: column;
      overflow: hidden;
      margin-bottom: 14px;
      color: var(--af-text);
      font-family: var(--af-font-body);
      transform-origin: bottom right;
    }
    .af-window.left {
      transform-origin: bottom left;
    }
    .af-window.open {
      display: flex;
      animation: af-pop-in 0.24s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    @keyframes af-pop-in {
      from { opacity: 0; transform: translateY(14px) scale(0.95); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    .af-header {
      background: var(--af-header-bg);
      color: var(--af-header-text);
      border-bottom: 1px solid var(--af-header-border);
      padding: 15px 18px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-shrink: 0;
    }
    .af-header-info {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .af-header-name {
      font-family: var(--af-font-heading);
      font-weight: 600;
      font-size: 14.5px;
      color: var(--af-header-text);
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .af-header-sub {
      font-size: 11px;
      color: var(--af-header-sub);
      display: flex;
      align-items: center;
      gap: 5px;
      margin-top: 2px;
    }
    .af-status-dot {
      width: 7.5px;
      height: 7.5px;
      background: #4ade80;
      border-radius: 50%;
      display: inline-block;
      box-shadow: 0 0 0 2px rgba(74, 222, 128, 0.25);
    }
    .af-close-btn {
      background: transparent;
      border: none;
      color: var(--af-header-text);
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      padding: 4px;
      margin: 0;
      opacity: 0.8;
      font-family: inherit;
    }
    .af-close-btn:hover { opacity: 1; }
    .af-body {
      flex: 1;
      padding: 16px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 11px;
      background: var(--af-body-bg);
    }
    .af-hero-tagline {
      font-size: 11.5px;
      color: var(--af-text-sub);
      margin-bottom: 4px;
      font-weight: 500;
    }
    .af-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      flex-shrink: 0;
    }
    .af-chip {
      background: var(--af-card-bg);
      color: var(--af-text);
      border: 1px solid var(--af-card-border);
      border-radius: var(--af-radius-input);
      padding: 6px 12px;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      font-family: var(--af-font-body);
      transition: transform 0.12s, border-color 0.15s;
    }
    .af-chip:hover {
      border-color: var(--af-accent);
      transform: translateY(-1px);
    }
    .af-msg {
      max-width: 85%;
      padding: 10px 14px;
      font-size: 13.5px;
      line-height: 1.5;
      border-radius: var(--af-radius-bubble);
      word-wrap: break-word;
      overflow-wrap: break-word;
      margin: 0;
      flex-shrink: 0;
      animation: af-pop-in 0.2s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .af-msg-user {
      align-self: flex-end;
      background: var(--af-primary);
      color: var(--af-primary-ink);
      border-bottom-right-radius: 5px;
    }
    .af-msg-assistant {
      align-self: flex-start;
      background: var(--af-card-bg);
      color: var(--af-text);
      border: 1px solid var(--af-card-border);
      border-bottom-left-radius: 5px;
    }
    .af-msg-assistant p {
      margin: 0 0 8px 0;
      padding: 0;
      color: var(--af-text);
      font-size: 13.5px;
      line-height: 1.5;
      background: transparent;
    }
    .af-msg-assistant p:last-child {
      margin-bottom: 0;
    }
    .af-msg-assistant ul,
    .af-msg-assistant ol {
      margin: 6px 0 8px 0;
      padding: 0 0 0 18px;
      list-style-position: outside;
      background: transparent;
      border: none;
    }
    .af-msg-assistant ul {
      list-style-type: disc;
    }
    .af-msg-assistant ol {
      list-style-type: decimal;
    }
    .af-msg-assistant ul:last-child,
    .af-msg-assistant ol:last-child {
      margin-bottom: 0;
    }
    .af-msg-assistant li {
      display: list-item;
      margin: 0 0 5px 0;
      padding: 0;
      background: transparent;
      border: none;
      border-radius: 0;
      box-shadow: none;
      color: var(--af-text);
      font-size: 13.5px;
      font-weight: 400;
      line-height: 1.5;
    }
    .af-msg-assistant li:last-child {
      margin-bottom: 0;
    }
    .af-msg-assistant strong {
      font-weight: 600;
      color: var(--af-text);
    }
    .af-msg-assistant em {
      font-style: italic;
      color: var(--af-text);
    }
    .af-msg-assistant code {
      background: var(--af-muted-bg);
      color: var(--af-text);
      padding: 1px 5px;
      border-radius: 4px;
      font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .af-table-wrap {
      overflow-x: auto;
      margin: 8px 0;
    }
    .af-msg-assistant table {
      width: 100%;
      border-collapse: collapse;
      font-size: 12.5px;
      color: var(--af-text);
      background: var(--af-card-bg);
    }
    .af-msg-assistant th,
    .af-msg-assistant td {
      border: 1px solid var(--af-card-border);
      padding: 5px 8px;
      text-align: left;
      vertical-align: top;
      color: var(--af-text);
      background: transparent;
    }
    .af-msg-assistant th {
      background: var(--af-muted-bg);
      font-weight: 600;
      color: var(--af-text);
    }
    .af-typing {
      align-self: flex-start;
      display: inline-flex;
      flex-shrink: 0;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--af-text-muted);
      padding: 8px 12px;
      background: var(--af-card-bg);
      border: 1px solid var(--af-card-border);
      border-radius: var(--af-radius-bubble);
      border-bottom-left-radius: 5px;
    }
    .af-dots {
      display: inline-flex;
      gap: 3px;
    }
    .af-dots span {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--af-accent);
      animation: af-bounce 1.2s infinite ease-in-out;
    }
    .af-dots span:nth-child(2) { animation-delay: 0.15s; }
    .af-dots span:nth-child(3) { animation-delay: 0.3s; }
    @keyframes af-bounce {
      0%, 80%, 100% { transform: scale(0.75); opacity: 0.45; }
      40% { transform: scale(1); opacity: 1; }
    }
    .af-footer {
      padding: 12px 14px;
      background: var(--af-shell-bg);
      border-top: 1px solid var(--af-card-border);
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .af-input {
      flex: 1;
      min-width: 0;
      background: var(--af-muted-bg);
      color: var(--af-text);
      border: 1px solid var(--af-card-border);
      border-radius: var(--af-radius-input);
      padding: 10px 15px;
      font-size: 13.5px;
      line-height: 1.3;
      outline: none;
      margin: 0;
      font-family: var(--af-font-body);
      box-shadow: none;
      appearance: none;
    }
    .af-input::placeholder {
      color: var(--af-text-muted);
      opacity: 1;
    }
    .af-input:focus {
      border-color: var(--af-accent);
      box-shadow: 0 0 0 2px var(--af-primary-ring);
    }
    .af-send-btn {
      background: var(--af-accent);
      color: var(--af-accent-ink);
      border: none;
      border-radius: var(--af-radius-input);
      padding: 10px 17px;
      font-size: 13px;
      font-weight: 600;
      line-height: 1.2;
      cursor: pointer;
      margin: 0;
      font-family: var(--af-font-body);
      flex-shrink: 0;
      transition: opacity 0.15s;
    }
    .af-send-btn:hover:not(:disabled) {
      opacity: 0.9;
    }
    .af-send-btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .af-powered {
      text-align: center;
      font-size: 11px;
      color: var(--af-text-muted);
      padding: 0 0 8px 0;
      background: var(--af-shell-bg);
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .af-msg-assistant img {
      max-width: 100%;
      max-height: 200px;
      border-radius: 10px;
      object-fit: cover;
      display: block;
      margin: 6px 0;
    }
    .af-carousel {
      display: flex;
      flex-shrink: 0;
      gap: 10px;
      overflow-x: auto;
      scroll-snap-type: x mandatory;
      padding: 4px 2px 8px 2px;
      align-self: stretch;
      scrollbar-width: thin;
      scrollbar-color: #cbd5e1 transparent;
    }
    .af-product-card {
      flex: 0 0 184px;
      scroll-snap-align: start;
      background: var(--af-card-bg);
      border: 1px solid var(--af-card-border);
      border-radius: var(--af-radius-card);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
    }
    .af-product-img-wrap {
      position: relative;
      height: 120px;
      min-height: 120px;
      flex-shrink: 0;
      background: var(--af-muted-bg);
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .af-product-img-wrap img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .af-stock-badge {
      position: absolute;
      top: 7px;
      left: 7px;
      font-size: 9.5px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .af-stock-in {
      background: #ecfdf5;
      color: #047857;
      border: 1px solid #a7f3d0;
    }
    .af-stock-out {
      background: #fef2f2;
      color: #b91c1c;
      border: 1px solid #fecaca;
    }
    .af-product-body {
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      flex: 1;
    }
    .af-product-title {
      font-size: 12.5px;
      font-weight: 700;
      color: var(--af-text);
      line-height: 1.3;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      min-height: 32px;
    }
    .af-product-price-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 6px;
    }
    .af-product-prices {
      display: flex;
      align-items: baseline;
      gap: 5px;
      flex-wrap: wrap;
    }
    .af-product-price {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--af-text);
    }
    .af-product-compare {
      font-size: 11px;
      color: var(--af-text-muted);
      text-decoration: line-through;
    }
    .af-add-btn {
      background: var(--af-primary);
      color: var(--af-primary-ink);
      border: none;
      border-radius: var(--af-radius-btn);
      padding: 5px 10px;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
      font-family: inherit;
      flex-shrink: 0;
    }
    .af-add-btn:hover:not(:disabled) {
      opacity: 0.9;
    }
    .af-add-btn:disabled {
      background: #cbd5e1;
      color: #64748b;
      cursor: not-allowed;
    }
    .af-variants-btn {
      margin-top: auto;
      width: 100%;
      background: var(--af-muted-bg);
      color: var(--af-text);
      border: 1px solid var(--af-card-border);
      border-radius: var(--af-radius-btn);
      padding: 6px 8px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      text-align: center;
    }
    .af-variants-btn:hover {
      border-color: var(--af-accent);
    }
    .af-variant-pills {
      display: none;
      flex-wrap: wrap;
      gap: 4px;
      padding-top: 2px;
    }
    .af-variant-pills.open {
      display: flex;
    }
    .af-variant-pill {
      font-size: 10px;
      padding: 3px 6px;
      border-radius: 6px;
      border: 1px solid var(--af-card-border);
      background: var(--af-card-bg);
      color: var(--af-text);
      cursor: pointer;
      font-family: inherit;
    }
    .af-variant-pill.active {
      background: var(--af-primary);
      color: var(--af-primary-ink);
      border-color: var(--af-primary);
    }
    .af-variant-pill.oos {
      opacity: 0.45;
      text-decoration: line-through;
    }
    .af-add-btn.err {
      background: #dc2626;
      color: #ffffff;
    }
    .af-cart-toast {
      margin-top: 4px;
      padding: 5px 8px;
      border-radius: 8px;
      background: #f5f5f8;
      border: 1px solid #e3e4ea;
      color: #15112b;
      font-size: 10.5px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .af-cart-toast.err {
      background: #fef2f2;
      border-color: #fecaca;
      color: #b91c1c;
    }
    .af-cart-toast a {
      color: var(--af-accent);
      font-weight: 700;
      text-decoration: underline;
      white-space: nowrap;
    }
    .af-header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }
    .af-human-btn {
      background: var(--af-header-btn-bg);
      color: var(--af-header-text);
      border: 1px solid var(--af-header-btn-border);
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      white-space: nowrap;
    }
    .af-human-btn:hover {
      opacity: 0.85;
    }
    .af-csat-row {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 8px;
      padding-top: 6px;
      border-top: 1px solid var(--af-card-border);
      font-size: 11px;
      color: var(--af-text-muted);
    }
    .af-csat-btn {
      width: 26px;
      height: 26px;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border: 1px solid var(--af-card-border);
      border-radius: 7px;
      cursor: pointer;
      color: var(--af-text-muted);
      font-family: inherit;
      transition: background-color 0.15s, border-color 0.15s, color 0.15s, transform 0.12s;
    }
    .af-csat-btn:hover:not(:disabled) {
      border-color: var(--af-text-sub);
      color: var(--af-text);
      background: var(--af-muted-bg);
    }
    .af-csat-btn:active:not(:disabled) {
      transform: scale(0.94);
    }
    .af-csat-btn:disabled {
      cursor: default;
    }
    .af-csat-btn.selected {
      background: var(--af-csat-sel-bg, rgba(21, 17, 43, 0.08));
      border-color: var(--af-csat-sel-border, rgba(21, 17, 43, 0.26));
      color: var(--af-text);
    }
    .af-csat-btn.selected svg {
      fill: currentColor;
    }
    .af-csat-btn.dimmed {
      opacity: 0.32;
      pointer-events: none;
    }
    .af-handoff-link {
      background: transparent;
      border: none;
      color: var(--af-accent);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      padding: 0;
      margin-left: auto;
      text-decoration: underline;
      font-family: inherit;
    }
    .af-handoff-card {
      align-self: stretch;
      background: var(--af-card-bg);
      border: 1px solid var(--af-card-border);
      border-radius: var(--af-radius-card);
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
      flex-shrink: 0;
    }
    .af-handoff-title {
      font-size: 12.5px;
      font-weight: 700;
      color: var(--af-text);
      margin: 0;
    }
    .af-handoff-sub {
      font-size: 11px;
      color: var(--af-text-muted);
      margin: 0;
    }
    .af-handoff-input {
      width: 100%;
      border: 1px solid var(--af-card-border);
      border-radius: var(--af-radius-btn);
      padding: 7px 10px;
      font-size: 12px;
      font-family: inherit;
      color: var(--af-text);
      background: var(--af-muted-bg);
      outline: none;
    }
    .af-handoff-input:focus {
      border-color: var(--af-accent);
    }
    .af-handoff-submit {
      background: var(--af-primary);
      color: var(--af-primary-ink);
      border: none;
      border-radius: var(--af-radius-btn);
      padding: 8px 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    .af-handoff-submit:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }
    .af-team-badge {
      display: inline-block;
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      background: #eef2ff;
      color: #3730a3;
      border: 1px solid #c7d2fe;
      border-radius: 999px;
      padding: 1px 6px;
      margin-bottom: 4px;
    }
    .af-icon-btn {
      background: transparent;
      border: none;
      color: var(--af-header-text);
      cursor: pointer;
      padding: 5px;
      margin: 0;
      opacity: 0.8;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 999px;
      transition: opacity 0.15s, background-color 0.15s;
    }
    .af-icon-btn:hover {
      opacity: 1;
      background: rgba(255, 255, 255, 0.14);
    }
    .af-msg-assistant a.af-md-link {
      color: var(--af-accent);
      text-decoration: underline;
      font-weight: 500;
      word-break: break-word;
    }
    .af-retry-btn {
      margin-top: 8px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 7px;
      border: 1px solid var(--af-card-border);
      background: var(--af-muted-bg);
      color: var(--af-text);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    .af-retry-btn:hover {
      border-color: var(--af-text-sub);
    }
    .af-copy-btn {
      margin-left: auto;
    }
    .af-scroll-btn {
      display: none;
      position: absolute;
      top: -38px;
      left: 50%;
      transform: translateX(-50%);
      align-items: center;
      gap: 4px;
      padding: 5px 12px;
      border-radius: 999px;
      border: 1px solid var(--af-card-border);
      background: var(--af-card-bg);
      color: var(--af-text);
      font-size: 11px;
      font-weight: 600;
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.16);
      cursor: pointer;
      font-family: inherit;
      z-index: 5;
    }
    .af-scroll-btn.show {
      display: inline-flex;
    }
    .af-footer {
      position: relative;
      align-items: flex-end;
    }
    textarea.af-input {
      resize: none;
      max-height: 100px;
      overflow-y: auto;
      line-height: 1.38;
      border-radius: 18px;
    }
    .af-unread-dot {
      display: none;
      position: absolute;
      top: -2px;
      right: -2px;
      width: 14px;
      height: 14px;
      border-radius: 999px;
      background: var(--af-accent);
      border: 2px solid #ffffff;
      box-shadow: 0 2px 6px rgba(0, 0, 0, 0.25);
    }
    .af-unread-dot.show {
      display: block;
    }
    .af-launcher {
      position: relative;
      overflow: visible;
    }
    @media (max-width: 480px) {
      :host {
        bottom: 16px;
        right: 16px;
      }
      .af-window.open {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100dvh;
        max-width: 100vw;
        max-height: 100dvh;
        margin: 0;
        border-radius: 0;
        border: none;
        z-index: 2147483647;
      }
      .af-footer {
        padding-bottom: max(12px, env(safe-area-inset-bottom));
      }
      .af-powered {
        padding-bottom: max(8px, env(safe-area-inset-bottom));
      }
      .af-launcher-wrap.hidden-mobile {
        display: none;
      }
    }
    /* ── Concierge Layout (clean minimal header, hero avatar, outlined bubbles, pill composer) ── */
    .af-header-brand {
      display: none;
      align-items: center;
      gap: 6px;
      padding-right: 8px;
      margin-right: 2px;
      border-right: 1px solid var(--af-header-border);
      max-width: 120px;
      flex-shrink: 0;
    }
    .af-header-brand img {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      object-fit: cover;
      border: 1px solid var(--af-header-border);
    }
    .af-header-brand span {
      font-size: 10px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--af-header-sub);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .af-concierge-hero {
      display: none;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 6px;
      padding: 6px 8px 10px 8px;
      flex-shrink: 0;
    }
    .af-concierge-avatar {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: var(--af-primary);
      color: var(--af-primary-ink);
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      box-shadow: 0 6px 18px rgba(21, 17, 43, 0.14);
      padding: 10px;
      box-sizing: border-box;
    }
    .af-concierge-avatar.has-img {
      background: #ffffff;
      padding: 0;
      border: 2px solid var(--af-card-border);
    }
    .af-concierge-avatar img {
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .af-concierge-title {
      font-family: var(--af-font-heading);
      font-size: 17px;
      font-weight: 600;
      color: var(--af-text);
      line-height: 1.25;
    }
    .af-concierge-tagline {
      font-size: 12px;
      color: var(--af-text-sub);
      max-width: 280px;
    }
    .af-concierge-time {
      font-size: 11px;
      color: var(--af-text-muted);
    }
    .af-terms-box {
      display: none;
      flex-direction: column;
      gap: 10px;
      flex-shrink: 0;
    }
    .af-terms-box.show {
      display: flex;
    }
    .af-terms-btn {
      align-self: center;
      background: var(--af-primary);
      color: var(--af-primary-ink);
      border: none;
      border-radius: 999px;
      padding: 9px 20px;
      font-size: 12.5px;
      font-weight: 600;
      font-family: var(--af-font-body);
      cursor: pointer;
      transition: opacity 0.15s;
    }
    .af-terms-btn:hover { opacity: 0.9; }
    .af-terms-receipt {
      display: flex;
      align-items: center;
      gap: 7px;
      padding: 9px 14px;
      border-radius: 12px;
      background: var(--af-muted-bg);
      border: 1px solid var(--af-card-border);
      color: var(--af-text-sub);
      font-size: 12px;
      font-weight: 500;
    }
    .af-terms-link {
      text-align: center;
      font-size: 11px;
      color: var(--af-text-muted);
    }
    .af-terms-link a {
      color: var(--af-text-sub);
      text-decoration: underline;
    }
    .af-window.concierge {
      position: fixed;
      top: 0;
      right: 0;
      bottom: 0;
      left: auto;
      width: 410px;
      max-width: 100vw;
      height: 100vh;
      height: 100dvh;
      max-height: 100dvh;
      margin: 0;
      border-radius: 0;
      border: none;
      border-left: 1px solid var(--af-card-border);
      box-shadow: -10px 0 36px rgba(15, 23, 42, 0.14);
      z-index: 2147483001;
      transform-origin: center right;
    }
    .af-window.concierge.left {
      right: auto;
      left: 0;
      border-left: none;
      border-right: 1px solid var(--af-card-border);
      box-shadow: 10px 0 36px rgba(15, 23, 42, 0.14);
      transform-origin: center left;
    }
    @keyframes af-drawer-in {
      from { opacity: 0.4; transform: translateX(28px); }
      to { opacity: 1; transform: translateX(0); }
    }
    @keyframes af-drawer-in-left {
      from { opacity: 0.4; transform: translateX(-28px); }
      to { opacity: 1; transform: translateX(0); }
    }
    .af-window.concierge.open {
      animation: af-drawer-in 0.22s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .af-window.concierge.left.open {
      animation: af-drawer-in-left 0.22s cubic-bezier(0.22, 1, 0.36, 1) both;
    }
    .af-window.concierge .af-header {
      padding: 12px 16px;
      min-height: 50px;
      box-sizing: border-box;
    }
    .af-window.concierge .af-header-sub {
      display: none;
    }
    .af-window.concierge #afHeaderLogo {
      width: auto !important;
      min-width: 24px;
      max-width: 56px;
      height: 24px !important;
      border-radius: 4px !important;
      background: transparent !important;
      padding: 0 !important;
    }
    .af-window.concierge #afHeaderLogo img {
      object-fit: contain !important;
      border-radius: 2px !important;
    }
    .af-window.concierge .af-header-info {
      flex: 1;
      min-width: 0;
    }
    .af-window.concierge .af-header-actions {
      flex-shrink: 0;
      gap: 4px;
    }
    .af-window.concierge .af-header-brand.has-brand {
      display: none;
    }
    .af-window.concierge .af-icon-btn,
    .af-window.concierge .af-close-btn {
      color: var(--af-concierge-tint, var(--af-primary));
      opacity: 0.85;
    }
    .af-window.concierge .af-icon-btn:hover,
    .af-window.concierge .af-close-btn:hover {
      opacity: 1;
    }
    .af-human-icon {
      display: none;
      align-items: center;
      justify-content: center;
    }
    .af-window.concierge .af-human-btn {
      width: 28px;
      height: 28px;
      padding: 0;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: transparent;
      border-color: transparent;
      color: var(--af-concierge-tint, var(--af-header-sub));
      opacity: 0.85;
    }
    .af-window.concierge .af-human-btn:hover {
      background: var(--af-header-btn-bg);
      opacity: 1;
    }
    .af-window.concierge .af-human-label {
      display: none;
    }
    .af-window.concierge .af-human-icon {
      display: inline-flex;
    }
    .af-window.concierge .af-concierge-hero {
      display: flex;
      padding: 20px 12px 14px 12px;
      gap: 8px;
    }
    .af-window.concierge .af-concierge-avatar {
      width: 56px;
      height: 56px;
      border-radius: 6px;
      box-shadow: none;
    }
    .af-window.concierge .af-concierge-avatar.has-img {
      width: auto;
      max-width: 170px;
      height: 64px;
      border-radius: 4px;
      background: transparent;
      border: none;
      padding: 0;
    }
    .af-window.concierge .af-concierge-avatar.has-img img {
      width: auto;
      max-width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .af-window.concierge .af-concierge-title {
      font-size: 18px;
      font-weight: 500;
      letter-spacing: -0.01em;
    }
    .af-window.concierge .af-concierge-brand {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--af-text-muted);
    }
    .af-window.concierge .af-concierge-brand img {
      width: 16px;
      height: 16px;
      border-radius: 3px;
      object-fit: contain;
    }
    .af-window.concierge .af-body {
      padding: 16px 18px;
      gap: 12px;
      scrollbar-width: thin;
      scrollbar-color: rgba(148, 163, 184, 0.35) transparent;
    }
    .af-window.concierge .af-body::-webkit-scrollbar {
      width: 6px;
    }
    .af-window.concierge .af-body::-webkit-scrollbar-track {
      background: transparent;
    }
    .af-window.concierge .af-body::-webkit-scrollbar-thumb {
      background: rgba(148, 163, 184, 0.38);
      border-radius: 3px;
    }
    .af-window.concierge .af-msg {
      border-radius: 4px;
      padding: 11px 14px;
      font-size: 13.5px;
      line-height: 1.5;
    }
    .af-window.concierge .af-msg-user {
      border-radius: 4px;
    }
    .af-window.concierge .af-msg-assistant {
      position: relative;
      margin-left: 34px;
      background: var(--af-concierge-fill, var(--af-card-bg));
      border: none;
      border-radius: 4px;
      box-shadow: none;
    }
    .af-window.concierge .af-msg-assistant::before {
      content: '';
      position: absolute;
      left: -34px;
      bottom: 2px;
      top: auto;
      width: 24px;
      height: 24px;
      border-radius: 4px;
      background-color: var(--af-bot-avatar-bg-color, var(--af-primary));
      background-image: var(--af-bot-avatar-bg, none);
      background-size: contain;
      background-repeat: no-repeat;
      background-position: center;
      border: none;
      box-sizing: border-box;
    }
    .af-window.concierge .af-chips {
      padding-left: 34px;
    }
    .af-window.concierge .af-chip {
      border-color: var(--af-concierge-border, var(--af-card-border));
      border-radius: 4px;
      font-size: 12px;
    }
    .af-window.concierge .af-terms-btn {
      border-radius: 4px;
    }
    .af-window.concierge .af-terms-receipt {
      border-radius: 4px;
      background: var(--af-card-bg);
      border: 1px solid var(--af-card-border);
      cursor: pointer;
      width: 100%;
      box-sizing: border-box;
      justify-content: space-between;
      font-family: var(--af-font-body);
    }
    .af-terms-receipt-details {
      font-size: 11.5px;
      color: var(--af-text-sub);
      padding: 8px 12px;
      background: var(--af-muted-bg);
      border-radius: 4px;
      line-height: 1.45;
    }
    .af-window.concierge .af-footer {
      border-top: 1px solid var(--af-card-border);
      padding: 12px 16px 8px 16px;
      display: block;
    }
    .af-window.concierge .af-composer-row {
      display: flex;
      align-items: center;
      gap: 8px;
      background: var(--af-card-bg);
      border: 1.5px solid var(--af-concierge-border, var(--af-card-border));
      border-radius: 4px;
      padding: 6px 8px 6px 12px;
      box-shadow: none;
    }
    .af-composer-row {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      width: 100%;
    }
    .af-window.concierge .af-input {
      background: transparent;
      border: none;
      padding: 5px 2px;
      box-shadow: none !important;
      border-radius: 0;
    }
    .af-window.concierge .af-send-btn {
      width: 30px;
      height: 30px;
      padding: 0;
      border-radius: 4px;
      background: transparent;
      color: var(--af-concierge-tint, var(--af-primary));
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .af-window.concierge .af-send-btn:hover:not(:disabled) {
      background: var(--af-concierge-fill, var(--af-muted-bg));
    }
    .af-window.concierge .af-powered {
      flex-direction: column;
      gap: 2px;
      padding: 2px 12px 10px 12px;
      font-size: 10.5px;
      line-height: 1.35;
    }
    .af-powered-row {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .af-powered-terms {
      color: inherit;
      text-decoration: underline;
    }
    .af-powered-sep {
      opacity: 0.5;
    }
    .af-disclaimer {
      color: var(--af-text-muted);
    }
  `;
  shadow.appendChild(style);

  var container = document.createElement('div');
  container.innerHTML = `
    <div class="af-window" id="afWindow">
      <div class="af-header">
        <div class="af-header-info">
          <div id="afHeaderLogo" style="width:28px; height:28px; border-radius:6px; background:white; padding:3px; display:flex; align-items:center; justify-content:center; box-sizing:border-box; overflow:hidden; flex-shrink:0;">
            <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:100%; height:100%;">
              <line x1="18" y1="14" x2="18" y2="50" stroke="#11131E" stroke-width="5.5" stroke-linecap="round"/>
              <path d="M18 14H34C42.8366 14 50 20.4919 50 28.5C50 36.5081 42.8366 43 34 43H18" stroke="#11131E" stroke-width="5.5" stroke-linecap="round"/>
              <line x1="32" y1="43" x2="49" y2="52" stroke="#11131E" stroke-width="5.5" stroke-linecap="round"/>
              <circle cx="18" cy="14" r="5" fill="#11131E"/>
              <circle cx="18" cy="50" r="5" fill="#11131E"/>
              <circle cx="50" cy="52" r="6" fill="#FF5A36"/>
            </svg>
          </div>
          <div style="min-width:0;">
            <div class="af-header-name" id="afAgentName">Customer Support</div>
            <div class="af-header-sub">
              <span class="af-status-dot"></span> Online &amp; Ready
            </div>
          </div>
        </div>
        <div class="af-header-actions">
          <div class="af-header-brand" id="afHeaderBrand">
            <img id="afCompanyLogo" alt="" style="display:none;" />
            <span id="afCompanyName"></span>
          </div>
          <button type="button" class="af-human-btn" id="afHumanBtn" aria-label="Get updates" title="Get updates">
            <span class="af-human-label">Get updates</span>
            <span class="af-human-icon" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>
            </span>
          </button>
          <button type="button" class="af-icon-btn" id="afResetBtn" aria-label="Start new chat" title="New chat">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
          </button>
          <button type="button" class="af-close-btn" id="afCloseBtn" aria-label="Close chat">✕</button>
        </div>
      </div>
      <div class="af-body" id="afBody" aria-live="polite">
        <div class="af-concierge-hero" id="afConciergeHero">
          <div class="af-concierge-avatar" id="afConciergeAvatar"></div>
          <div class="af-concierge-title" id="afConciergeTitle">Customer Support</div>
          <div class="af-concierge-brand" id="afConciergeBrand" style="display:none;">
            <img id="afConciergeBrandLogo" alt="" style="display:none;" />
            <span id="afConciergeBrandName"></span>
          </div>
          <div class="af-concierge-tagline" id="afConciergeTagline" style="display:none;"></div>
        </div>
        <div class="af-terms-box" id="afTermsBox"></div>
        <div class="af-msg af-msg-assistant" id="afWelcomeMsg">Hello! How can I assist you today?</div>
        <div class="af-chips" id="afStarterChips" style="display:none;"></div>
      </div>
      <div class="af-footer">
        <button type="button" class="af-scroll-btn" id="afScrollBtn" aria-label="Scroll to latest message">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
          Latest
        </button>
        <div class="af-composer-row">
          <textarea rows="1" class="af-input" id="afInput" placeholder="Ask anything..."></textarea>
          <button type="button" class="af-send-btn" id="afSendBtn">Send</button>
        </div>
      </div>
      <div class="af-powered" id="afPoweredBy">
        <span class="af-disclaimer" id="afDisclaimer" style="display:none;"></span>
        <div class="af-powered-row">
          <a id="afPoweredTerms" class="af-powered-terms" href="#" target="_blank" rel="noopener noreferrer" style="display:none;">Terms</a>
          <span class="af-powered-sep" id="afPoweredSep" style="display:none;">|</span>
          <a id="afPoweredLink" href="https://ragentric.com/?ref=widget" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:5px;color:inherit;text-decoration:none;">
            <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:12px; height:12px; opacity:0.8;">
              <line x1="18" y1="14" x2="18" y2="50" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>
              <path d="M18 14H34C42.8366 14 50 20.4919 50 28.5C50 36.5081 42.8366 43 34 43H18" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>
              <line x1="32" y1="43" x2="49" y2="52" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>
              <circle cx="18" cy="14" r="5.5" fill="currentColor"/>
              <circle cx="18" cy="50" r="5.5" fill="currentColor"/>
              <circle cx="50" cy="52" r="6.5" fill="#FF5A36"/>
            </svg>
            <span>Powered by Ragentric</span>
          </a>
        </div>
      </div>
    </div>
    <div class="af-launcher-wrap" id="afLauncherWrap">
      <div class="af-nudge" id="afNudge" role="button" tabindex="0">
        <span id="afNudgeText"></span>
        <button type="button" class="af-nudge-close" id="afNudgeClose" aria-label="Dismiss greeting">×</button>
      </div>
      <button type="button" class="af-launcher pill" id="afLauncher" aria-label="Open support chat">
        <span class="af-launcher-icon" id="afLauncherIcon">
          <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:26px; height:26px;">
            <line x1="18" y1="14" x2="18" y2="50" stroke="currentColor" stroke-width="5.5" stroke-linecap="round"/>
            <path d="M18 14H34C42.8366 14 50 20.4919 50 28.5C50 36.5081 42.8366 43 34 43H18" stroke="currentColor" stroke-width="5.5" stroke-linecap="round"/>
            <line x1="32" y1="43" x2="49" y2="52" stroke="currentColor" stroke-width="5.5" stroke-linecap="round"/>
            <circle cx="18" cy="14" r="5" fill="currentColor"/>
            <circle cx="18" cy="50" r="5" fill="currentColor"/>
            <circle cx="50" cy="52" r="6" fill="#FF5A36"/>
          </svg>
        </span>
        <span class="af-launcher-label" id="afLauncherLabel">Chat with us</span>
        <span class="af-unread-dot" id="afUnreadDot" aria-hidden="true"></span>
      </button>
    </div>
  `;
  shadow.appendChild(container);

  function $(id) {
    return shadow.getElementById ? shadow.getElementById(id) : shadow.querySelector('#' + id);
  }

  var afWindow = $('afWindow');
  var afLauncher = $('afLauncher');
  var afLauncherWrap = $('afLauncherWrap');
  var afLauncherIcon = $('afLauncherIcon');
  var afLauncherLabel = $('afLauncherLabel');
  var afNudge = $('afNudge');
  var afNudgeText = $('afNudgeText');
  var afNudgeClose = $('afNudgeClose');
  var afStarterChips = $('afStarterChips');
  var afCloseBtn = $('afCloseBtn');
  var afHumanBtn = $('afHumanBtn');
  var afBody = $('afBody');
  var afInput = $('afInput');
  var afSendBtn = $('afSendBtn');
  var afAgentName = $('afAgentName');
  var afWelcomeMsg = $('afWelcomeMsg');
  var afHeaderLogo = $('afHeaderLogo');
  var afHeaderBrand = $('afHeaderBrand');
  var afCompanyLogo = $('afCompanyLogo');
  var afCompanyName = $('afCompanyName');
  var afConciergeHero = $('afConciergeHero');
  var afConciergeAvatar = $('afConciergeAvatar');
  var afConciergeTitle = $('afConciergeTitle');
  var afConciergeBrand = $('afConciergeBrand');
  var afConciergeBrandLogo = $('afConciergeBrandLogo');
  var afConciergeBrandName = $('afConciergeBrandName');
  var afConciergeTagline = $('afConciergeTagline');
  var afTermsBox = $('afTermsBox');
  var afPoweredBy = $('afPoweredBy');
  var afPoweredLink = $('afPoweredLink');
  var afPoweredTerms = $('afPoweredTerms');
  var afPoweredSep = $('afPoweredSep');
  var afDisclaimer = $('afDisclaimer');
  var termsExpanded = false;
  var defaultHeaderLogoHtml = afHeaderLogo ? afHeaderLogo.innerHTML : '';
  var defaultLauncherIconHtml = afLauncherIcon ? afLauncherIcon.innerHTML : '';
  var nudgeDismissed = false;
  var nudgeTimer = null;

  function formatNowLabel(withTime) {
    try {
      return new Intl.DateTimeFormat(
        undefined,
        withTime
          ? { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }
          : { month: 'short', day: 'numeric', year: 'numeric' }
      ).format(new Date());
    } catch (e) {
      return new Date().toLocaleDateString();
    }
  }

  function setSendBtnState(mode) {
    if (!afSendBtn) return;
    if (isConciergeLayout) {
      if (mode === 'stop') {
        afSendBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>';
      } else if (mode === 'busy') {
        afSendBtn.textContent = '…';
      } else {
        afSendBtn.innerHTML = isConciergeLayout
          ? '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>'
          : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
      }
    } else {
      afSendBtn.textContent = mode === 'stop' ? 'Stop' : mode === 'busy' ? '...' : 'Send';
    }
  }

  function updateFooterTrust() {
    var showDisc = Boolean(currentTheme && currentTheme.show_ai_disclaimer);
    var safeTerms = safeHttpOnly(currentTheme && currentTheme.terms_url);
    var showTermsLink = Boolean(safeTerms);
    if (afPoweredLink) afPoweredLink.style.display = showBrandingFlag ? 'inline-flex' : 'none';
    if (afPoweredTerms) {
      if (showTermsLink) {
        afPoweredTerms.href = safeTerms;
        afPoweredTerms.style.display = 'inline';
      } else {
        afPoweredTerms.style.display = 'none';
      }
    }
    if (afDisclaimer) {
      afDisclaimer.textContent = isConciergeLayout
        ? 'This is an AI-powered assistant'
        : (agentName || 'AI') + ' can make mistakes';
      afDisclaimer.style.display = showDisc ? 'inline' : 'none';
    }
    if (afPoweredSep) {
      afPoweredSep.style.display = (showBrandingFlag && showTermsLink) ? 'inline' : 'none';
    }
    if (afPoweredBy) {
      afPoweredBy.style.display = (showBrandingFlag || showDisc || showTermsLink) ? 'flex' : 'none';
    }
  }

  function updateTermsGate() {
    var requireTerms = Boolean(currentTheme && currentTheme.require_terms);
    var pending = requireTerms && !termsAcceptedDate;
    var safeTerms = safeHttpOnly(currentTheme && currentTheme.terms_url);
    var termsText = (currentTheme && currentTheme.terms_label || '').trim() ||
      ("Hi! I'm " + (agentName || 'your assistant') + ". Before I can assist you, please accept our Terms of Use.");
    if (afTermsBox) {
      afTermsBox.innerHTML = '';
      if (!requireTerms) {
        afTermsBox.classList.remove('show');
      } else {
        afTermsBox.classList.add('show');
        var msgEl = document.createElement('div');
        msgEl.className = 'af-msg af-msg-assistant';
        msgEl.textContent = termsText;
        afTermsBox.appendChild(msgEl);

        if (termsAcceptedDate) {
          var receipt = document.createElement('button');
          receipt.type = 'button';
          receipt.className = 'af-terms-receipt';
          var leftSpan = document.createElement('span');
          leftSpan.textContent = '✓ Terms accepted on ' + termsAcceptedDate;
          var chev = document.createElement('span');
          chev.textContent = termsExpanded ? '▴' : '▾';
          chev.style.opacity = '0.7';
          receipt.appendChild(leftSpan);
          receipt.appendChild(chev);
          receipt.addEventListener('click', function () {
            termsExpanded = !termsExpanded;
            updateTermsGate();
          });
          afTermsBox.appendChild(receipt);

          if (termsExpanded) {
            var details = document.createElement('div');
            details.className = 'af-terms-receipt-details';
            details.textContent = termsText + ' ';
            if (safeTerms) {
              var inlineLink = document.createElement('a');
              inlineLink.href = safeTerms;
              inlineLink.target = '_blank';
              inlineLink.rel = 'noopener noreferrer';
              inlineLink.textContent = 'Review Terms';
              inlineLink.style.textDecoration = 'underline';
              inlineLink.style.color = 'inherit';
              details.appendChild(inlineLink);
            }
            afTermsBox.appendChild(details);
          }
        } else {
          var acceptBtn = document.createElement('button');
          acceptBtn.type = 'button';
          acceptBtn.className = 'af-terms-btn';
          acceptBtn.textContent = 'Accept Terms of Use';
          acceptBtn.addEventListener('click', function () {
            termsAcceptedDate = formatNowLabel(false);
            termsExpanded = false;
            try {
              sessionStorage.setItem('ragentric_terms_' + publicAgentId, termsAcceptedDate);
            } catch (e) {}
            updateTermsGate();
            if (afInput) afInput.focus();
          });
          afTermsBox.appendChild(acceptBtn);

          if (safeTerms) {
            var linkRow = document.createElement('div');
            linkRow.className = 'af-terms-link';
            linkRow.appendChild(document.createTextNode('To review terms, '));
            var a = document.createElement('a');
            a.href = safeTerms;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = 'click here';
            linkRow.appendChild(a);
            linkRow.appendChild(document.createTextNode('.'));
            afTermsBox.appendChild(linkRow);
          }
        }
      }
    }
    if (afWelcomeMsg) afWelcomeMsg.style.display = pending ? 'none' : '';
    if (afStarterChips && pending) afStarterChips.style.display = 'none';
    if (afStarterChips && !pending && afStarterChips.children.length > 0 && afBody.querySelectorAll('.af-msg-user').length === 0) {
      afStarterChips.style.display = 'flex';
    }
    if (afInput) {
      var firstPrompt = (currentTheme && Array.isArray(currentTheme.starter_prompts) && currentTheme.starter_prompts[0])
        ? String(currentTheme.starter_prompts[0]).trim()
        : '';
      afInput.disabled = pending;
      afInput.placeholder = pending
        ? 'Accept Terms to continue...'
        : (isConciergeLayout && firstPrompt
            ? "Try '" + firstPrompt.slice(0, 28) + "'"
            : (isConciergeLayout ? 'Type a message...' : 'Ask anything...'));
    }
    if (afSendBtn) afSendBtn.disabled = pending;
  }

  function applyCompanyIdentity(name, logo) {
    if (typeof name === 'string') companyName = name.trim();
    if (typeof logo === 'string') companyLogoUrl = logo.trim();
    var safeC = safeCssImgUrl(companyLogoUrl);
    if (afHeaderBrand) {
      if (companyName) {
        afHeaderBrand.classList.add('has-brand');
        if (afCompanyName) afCompanyName.textContent = companyName;
        if (afCompanyLogo) {
          if (safeC) {
            afCompanyLogo.src = safeC;
            afCompanyLogo.style.display = 'block';
          } else {
            afCompanyLogo.style.display = 'none';
          }
        }
      } else {
        afHeaderBrand.classList.remove('has-brand');
      }
    }
    if (afConciergeBrand) {
      if (companyName) {
        afConciergeBrand.style.display = 'inline-flex';
        if (afConciergeBrandName) afConciergeBrandName.textContent = companyName;
        if (afConciergeBrandLogo) {
          if (safeC) {
            afConciergeBrandLogo.src = safeC;
            afConciergeBrandLogo.style.display = 'block';
          } else {
            afConciergeBrandLogo.style.display = 'none';
          }
        }
      } else {
        afConciergeBrand.style.display = 'none';
      }
    }
  }

  function applyWidgetLogo(logoUrl) {
    activeLogoUrl = logoUrl || '';
    var safeBg = safeCssImgUrl(activeLogoUrl);
    host.style.setProperty('--af-bot-avatar-bg', safeBg ? 'url("' + safeBg + '")' : 'none');
    host.style.setProperty('--af-bot-avatar-bg-color', safeBg ? 'transparent' : 'var(--af-primary)');
    if (afConciergeAvatar) {
      if (logoUrl) {
        var cImg = document.createElement('img');
        cImg.src = logoUrl;
        cImg.alt = agentName || 'Assistant';
        afConciergeAvatar.classList.add('has-img');
        afConciergeAvatar.innerHTML = '';
        afConciergeAvatar.appendChild(cImg);
      } else {
        afConciergeAvatar.classList.remove('has-img');
        afConciergeAvatar.innerHTML = defaultHeaderLogoHtml;
      }
    }
    if (!logoUrl) {
      if (afHeaderLogo) afHeaderLogo.innerHTML = defaultHeaderLogoHtml;
      if (afLauncherIcon) afLauncherIcon.innerHTML = defaultLauncherIconHtml;
      return;
    }

    if (afHeaderLogo) {
      var headerImg = document.createElement('img');
      headerImg.src = logoUrl;
      headerImg.alt = agentName || 'Widget Logo';
      headerImg.style.width = '100%';
      headerImg.style.height = '100%';
      headerImg.style.objectFit = 'cover';
      headerImg.style.borderRadius = '4px';
      headerImg.onerror = function () {
        afHeaderLogo.innerHTML = defaultHeaderLogoHtml;
      };
      afHeaderLogo.innerHTML = '';
      afHeaderLogo.appendChild(headerImg);
    }

    if (afLauncherIcon) {
      var launcherImg = document.createElement('img');
      launcherImg.src = logoUrl;
      launcherImg.alt = agentName || 'Open support chat';
      launcherImg.style.width = '100%';
      launcherImg.style.height = '100%';
      launcherImg.style.objectFit = 'cover';
      launcherImg.style.borderRadius = '50%';
      launcherImg.onerror = function () {
        afLauncherIcon.innerHTML = defaultLauncherIconHtml;
      };
      afLauncherIcon.innerHTML = '';
      afLauncherIcon.appendChild(launcherImg);
    }
  }

  function applyTheme(rawTheme) {
    if (!rawTheme || typeof rawTheme !== 'object') return;
    hasCustomTheme = true;
    var primary = validAccent ? normalizeHex(validAccent, '#15112B') : normalizeHex(rawTheme.primary_color, '#15112B');
    var accent = validAccent ? normalizeHex(validAccent, '#FF6B4A') : normalizeHex(rawTheme.accent_color, '#FF6B4A');
    var isDark = rawTheme.surface_mode === 'dark';
    var isConcierge = rawTheme.layout_style === 'concierge';
    isConciergeLayout = isConcierge;
    var corner = rawTheme.corner_style || 'rounded';
    var font = rawTheme.font_style || 'modern';
    var headerStyle = isConcierge ? 'minimal' : (rawTheme.header_style || 'gradient');
    var launcherStyle = rawTheme.launcher_style === 'circle' ? 'circle' : 'pill';
    var position = customPosAttr === 'bottom-left' || customPosAttr === 'bottom-right'
      ? customPosAttr
      : (rawTheme.position === 'bottom-left' ? 'bottom-left' : 'bottom-right');

    currentTheme = rawTheme;
    var onPrimary = getContrastInk(primary);
    var onAccent = getContrastInk(accent);
    var rawTint = (!isDark && relLum(primary) > 0.72)
      ? (relLum(accent) <= 0.72 ? accent : '#334155')
      : (isDark && relLum(primary) < 0.08 ? (relLum(accent) >= 0.12 ? accent : '#94A3B8') : primary);
    var conciergeBorder = isDark ? hexToRgba(rawTint, 0.45) : hexToRgba(rawTint, 0.35);
    var conciergeFill = isDark ? hexToRgba(rawTint, 0.16) : hexToRgba(rawTint, 0.10);
    host.style.setProperty('--af-concierge-tint', rawTint);
    if (afWindow) afWindow.classList.toggle('concierge', isConcierge);
    if (afConciergeTitle) afConciergeTitle.textContent = agentName || 'Customer Support';
    if (afConciergeTagline) {
      var tg = (rawTheme.tagline || '').trim();
      afConciergeTagline.textContent = tg;
      afConciergeTagline.style.display = tg ? 'block' : 'none';
    }

    var headerBg = primary;
    var headerText = onPrimary;
    var headerSub = onPrimary === '#FFFFFF' ? 'rgba(255,255,255,0.8)' : 'rgba(21,17,43,0.72)';
    var headerBorder = 'transparent';
    var headerBtnBg = onPrimary === '#FFFFFF' ? 'rgba(255,255,255,0.16)' : 'rgba(21,17,43,0.08)';
    var headerBtnBorder = onPrimary === '#FFFFFF' ? 'rgba(255,255,255,0.28)' : 'rgba(21,17,43,0.16)';

    if (headerStyle === 'gradient') {
      headerBg = 'linear-gradient(135deg, ' + primary + ' 0%, ' + mixHex(primary, accent, 0.42) + ' 100%)';
    } else if (headerStyle === 'minimal') {
      headerBg = isDark ? '#111827' : '#ffffff';
      headerText = isDark ? '#f8fafc' : '#15112b';
      headerSub = isDark ? '#94a3b8' : '#64748b';
      headerBorder = isDark ? 'rgba(255,255,255,0.10)' : '#e5e7eb';
      headerBtnBg = isDark ? 'rgba(255,255,255,0.08)' : '#f4f4f5';
      headerBtnBorder = isDark ? 'rgba(255,255,255,0.14)' : '#e4e4e7';
    }

    var rWin = corner === 'sharp' ? '10px' : (corner === 'pill' ? '28px' : '20px');
    var rCard = corner === 'sharp' ? '8px' : (corner === 'pill' ? '20px' : '14px');
    var rBubble = corner === 'sharp' ? '8px' : (corner === 'pill' ? '20px' : '16px');
    var rInput = corner === 'sharp' ? '8px' : '999px';
    var rBtn = corner === 'sharp' ? '6px' : (corner === 'pill' ? '999px' : '10px');

    var fontMap = {
      modern: {
        family: '"Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        spec: 'Outfit:wght@400;500;600;700'
      },
      inter: {
        family: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        spec: 'Inter:wght@400;500;600;700'
      },
      jakarta: {
        family: '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        spec: 'Plus+Jakarta+Sans:wght@400;500;600;700'
      },
      editorial: {
        family: '"Lora", Georgia, "Iowan Old Style", serif',
        spec: 'Lora:wght@400;500;600;700'
      },
      playful: {
        family: '"Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        spec: 'Space+Grotesk:wght@400;500;600;700'
      },
      tech: {
        family: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
        spec: 'JetBrains+Mono:wght@400;500;600;700'
      }
    };
    var chosenFont = fontMap[font] || fontMap.modern;
    var fontLinkId = 'ragentric-gfont-' + (fontMap[font] ? font : 'modern');
    if (document.head && !document.getElementById(fontLinkId)) {
      var fontLink = document.createElement('link');
      fontLink.id = fontLinkId;
      fontLink.rel = 'stylesheet';
      fontLink.href = 'https://fonts.googleapis.com/css2?family=' + chosenFont.spec + '&display=swap';
      document.head.appendChild(fontLink);
    }
    var fontBody = chosenFont.family;
    var fontHeading = chosenFont.family;

    host.style.setProperty('--af-primary', primary);
    host.style.setProperty('--af-primary-ink', onPrimary);
    host.style.setProperty('--af-accent', accent);
    host.style.setProperty('--af-accent-ink', onAccent);
    host.style.setProperty('--af-primary-shadow', hexToRgba(primary, 0.34));
    host.style.setProperty('--af-primary-ring', hexToRgba(accent, 0.22));
    host.style.setProperty('--af-header-bg', headerBg);
    host.style.setProperty('--af-header-text', headerText);
    host.style.setProperty('--af-header-sub', headerSub);
    host.style.setProperty('--af-header-border', headerBorder);
    host.style.setProperty('--af-header-btn-bg', headerBtnBg);
    host.style.setProperty('--af-header-btn-border', headerBtnBorder);
    host.style.setProperty('--af-shell-bg', isDark ? '#0b1120' : '#ffffff');
    host.style.setProperty('--af-body-bg', isConcierge ? (isDark ? '#0b1120' : '#ffffff') : (isDark ? '#0f172a' : '#f8f9fc'));
    host.style.setProperty('--af-concierge-border', conciergeBorder);
    host.style.setProperty('--af-concierge-fill', conciergeFill);
    host.style.setProperty('--af-card-bg', isDark ? '#162033' : '#ffffff');
    host.style.setProperty('--af-card-border', isDark ? 'rgba(255,255,255,0.10)' : '#e5e7eb');
    host.style.setProperty('--af-muted-bg', isDark ? 'rgba(255,255,255,0.06)' : '#f1f5f9');
    host.style.setProperty('--af-text', isDark ? '#f8fafc' : '#15112b');
    host.style.setProperty('--af-text-sub', isDark ? '#cbd5e1' : '#475569');
    host.style.setProperty('--af-text-muted', isDark ? '#94a3b8' : '#8a879d');
    host.style.setProperty('--af-radius-win', rWin);
    host.style.setProperty('--af-radius-card', rCard);
    host.style.setProperty('--af-radius-bubble', rBubble);
    host.style.setProperty('--af-radius-input', rInput);
    host.style.setProperty('--af-radius-btn', rBtn);
    host.style.setProperty('--af-font-body', fontBody);
    host.style.setProperty('--af-font-heading', fontHeading);
    host.style.setProperty('--af-csat-sel-bg', isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(21, 17, 43, 0.08)');
    host.style.setProperty('--af-csat-sel-border', isDark ? 'rgba(255, 255, 255, 0.28)' : 'rgba(21, 17, 43, 0.26)');

    // Position left vs right
    if (position === 'bottom-left') {
      host.style.right = 'auto';
      host.style.left = '24px';
      if (afLauncherWrap) afLauncherWrap.classList.add('left');
      if (afWindow) afWindow.classList.add('left');
    } else {
      host.style.left = 'auto';
      host.style.right = '24px';
      if (afLauncherWrap) afLauncherWrap.classList.remove('left');
      if (afWindow) afWindow.classList.remove('left');
    }

    // Launcher shape & label
    if (afLauncher) {
      afLauncher.classList.toggle('pill', launcherStyle === 'pill');
      afLauncher.classList.toggle('circle', launcherStyle === 'circle');
    }
    if (afLauncherLabel) {
      afLauncherLabel.textContent = (rawTheme.launcher_label || 'Chat with us').slice(0, 24);
    }

    // Starter prompt chips
    if (afStarterChips) {
      var prompts = Array.isArray(rawTheme.starter_prompts) ? rawTheme.starter_prompts.slice(0, 4) : [];
      afStarterChips.innerHTML = '';
      if (prompts.length > 0 && afBody.querySelectorAll('.af-msg-user').length === 0) {
        prompts.forEach(function (promptText) {
          var clean = String(promptText || '').trim();
          if (!clean) return;
          var chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'af-chip';
          chip.textContent = clean;
          chip.addEventListener('click', function () {
            afStarterChips.style.display = 'none';
            afInput.value = clean;
            sendMessage();
          });
          afStarterChips.appendChild(chip);
        });
        afStarterChips.style.display = 'flex';
      } else {
        afStarterChips.style.display = 'none';
      }
    }

    // Optional greeting nudge bubble
    if (nudgeTimer) { clearTimeout(nudgeTimer); nudgeTimer = null; }
    var nudgeMsg = (rawTheme.nudge_message || '').trim();
    if (nudgeMsg && !nudgeDismissed && !isOpen && afNudge && afNudgeText) {
      afNudgeText.textContent = nudgeMsg;
      nudgeTimer = setTimeout(function () {
        if (!isOpen && !nudgeDismissed) afNudge.classList.add('show');
      }, 1800);
    } else if (afNudge) {
      afNudge.classList.remove('show');
    }

    setSendBtnState(isSending ? 'stop' : 'send');
    updateFooterTrust();
    updateTermsGate();
  }

  if (customLogoAttr) {
    applyWidgetLogo(customLogoAttr);
  }
  applyTheme(currentTheme);

  // Fetch widget branding/config immediately so launcher shows custom theme & logo on load
  fetch(apiBase + '/api/v1/widget/config/' + encodeURIComponent(publicAgentId))
    .then(function (res) {
      if (!res.ok) return null;
      return res.json();
    })
    .then(function (data) {
      if (!data) return;
      if (data.agent_name) {
        agentName = data.agent_name;
        afAgentName.textContent = data.agent_name;
        if (afConciergeTitle) afConciergeTitle.textContent = data.agent_name;
      }
      applyCompanyIdentity(data.company_name || '', data.company_logo || '');
      if (data.welcome_message) {
        afWelcomeMsg.textContent = data.welcome_message;
      }
      if (data.add_to_cart_mode) {
        addToCartMode = data.add_to_cart_mode;
      }
      if (!customLogoAttr && data.widget_logo) {
        applyWidgetLogo(data.widget_logo);
      }
      if (typeof data.show_branding === 'boolean') {
        showBrandingFlag = data.show_branding;
      }
      if (data.theme) {
        applyTheme(data.theme);
      } else {
        updateFooterTrust();
      }
    })
    .catch(function () {});

  function toggleChat() {
    isOpen = !isOpen;
    afWindow.classList.toggle('open', isOpen);
    if (afLauncherWrap) {
      afLauncherWrap.classList.toggle('hidden-mobile', isOpen);
      if (isConciergeLayout) {
        afLauncherWrap.style.display = isOpen ? 'none' : '';
      } else {
        afLauncherWrap.style.display = '';
      }
    }
    if (isOpen) {
      unreadCount = 0;
      var dotEl = $('afUnreadDot');
      if (dotEl) dotEl.classList.remove('show');
      if (afNudge) {
        afNudge.classList.remove('show');
        nudgeDismissed = true;
      }
      if (!sessionToken) {
        initSession();
      }
      setTimeout(function () { afInput.focus(); }, 100);
    }
  }

  afLauncher.addEventListener('click', toggleChat);
  afCloseBtn.addEventListener('click', toggleChat);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && isOpen) {
      toggleChat();
    }
  });
  var afResetBtn = $('afResetBtn');
  var afScrollBtn = $('afScrollBtn');
  if (afResetBtn) {
    afResetBtn.addEventListener('click', function () {
      if (activeStreamCtrl) { try { activeStreamCtrl.abort(); } catch (e) {} activeStreamCtrl = null; }
      stopTakeoverPolling();
      clearStoredState();
      storedHistory = [];
      sessionToken = null;
      sessionId = null;
      lastHumanMsgId = null;
      seenHumanIds = {};
      termsAcceptedDate = null;
      try { sessionStorage.removeItem('ragentric_terms_' + publicAgentId); } catch (e) {}
      var heroClone = afConciergeHero;
      var termsClone = afTermsBox;
      var welcomeClone = afWelcomeMsg;
      var chipsClone = afStarterChips;
      afBody.innerHTML = '';
      if (heroClone) afBody.appendChild(heroClone);
      if (termsClone) afBody.appendChild(termsClone);
      afBody.appendChild(welcomeClone);
      if (chipsClone) {
        afBody.appendChild(chipsClone);
        if (chipsClone.children.length > 0) chipsClone.style.display = 'flex';
      }
      updateTermsGate();
      initSession();
    });
  }
  if (afBody && afScrollBtn) {
    afBody.addEventListener('scroll', function () {
      var dist = afBody.scrollHeight - afBody.scrollTop - afBody.clientHeight;
      afScrollBtn.classList.toggle('show', dist > 100);
    });
    afScrollBtn.addEventListener('click', function () {
      afScrollBtn.classList.remove('show');
      scrollToBottom();
    });
  }
  if (afNudge) {
    afNudge.addEventListener('click', function (e) {
      if (e.target === afNudgeClose) return;
      if (!isOpen) toggleChat();
    });
  }
  if (afNudgeClose) {
    afNudgeClose.addEventListener('click', function (e) {
      e.stopPropagation();
      nudgeDismissed = true;
      if (afNudge) afNudge.classList.remove('show');
    });
  }
  if (afHumanBtn) {
    afHumanBtn.addEventListener('click', function () {
      if (!sessionToken) {
        initSession().then(function () { renderHandoffForm('user_requested', true); });
      } else {
        renderHandoffForm('user_requested', true);
      }
    });
  }

  function trackWidgetEvent(eventType, details) {
    if (!sessionToken || !eventType) return;
    var d = details || {};
    fetch(apiBase + '/api/v1/widget/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_token: sessionToken,
        event_type: eventType,
        product_id: d.product_id || null,
        variant_id: d.variant_id || null,
        revenue_amount: Number(d.revenue_amount || 0),
        currency: d.currency || '₹',
        metadata: d.metadata || {}
      })
    }).catch(function () {});
  }

  function trackConversion(amount, currency, metadata) {
    trackWidgetEvent('conversion', {
      revenue_amount: Number(amount || 0),
      currency: currency || '₹',
      metadata: metadata || {}
    });
  }

  window.RagentricWidget = {
    trackConversion: trackConversion,
    open: function () { if (!isOpen) toggleChat(); },
    requestHuman: function (reason) {
      if (!isOpen) toggleChat();
      renderHandoffForm(reason || 'user_requested', true);
    }
  };
  window.addEventListener('ragentric:conversion', function (e) {
    var det = (e && e.detail) || {};
    trackConversion(det.amount || det.revenue || 0, det.currency || '₹', det.metadata || det);
  });

  function stopTakeoverPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startTakeoverPolling() {
    if (pollTimer || !sessionToken) return;
    pollTimer = setInterval(function () {
      if (!sessionToken || document.hidden) return;
      var url = apiBase + '/api/v1/widget/messages/poll?session_token=' + encodeURIComponent(sessionToken);
      if (lastHumanMsgId) url += '&after_id=' + encodeURIComponent(lastHumanMsgId);
      fetch(url)
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (data) {
          if (!data) return;
          if (Array.isArray(data.messages)) {
            data.messages.forEach(function (m) {
              if (!m || !m.id || seenHumanIds[m.id]) return;
              seenHumanIds[m.id] = true;
              lastHumanMsgId = m.id;
              var bubble = document.createElement('div');
              bubble.className = 'af-msg af-msg-assistant';
              var badge = document.createElement('div');
              badge.className = 'af-team-badge';
              badge.textContent = 'Team';
              bubble.appendChild(badge);
              var bodyDiv = document.createElement('div');
              bodyDiv.innerHTML = formatWidgetMarkdown(m.content || '');
              bubble.appendChild(bodyDiv);
              afBody.appendChild(bubble);
              pushHistory('assistant', m.content || '', null);
              if (!isOpen) {
                unreadCount += 1;
                var dotEl = $('afUnreadDot');
                if (dotEl && unreadCount > 0) dotEl.classList.add('show');
              } else {
                scrollToBottom();
              }
            });
          }
          if (data.handoff_status === 'resolved' && !data.human_takeover) {
            stopTakeoverPolling();
          }
        })
        .catch(function () {});
    }, 4000);
  }

  function _handoffSubtitle(reason) {
    if (reason === 'negative_sentiment') {
      return 'Sorry this missed the mark — leave your details and a teammate will step in.';
    }
    if (reason === 'low_confidence') {
      return 'Want a verified answer from our team? Leave your email or phone below.';
    }
    return 'Leave your details below to get updates and follow-ups from our team.';
  }

  function renderHandoffForm(reason, shouldFocus) {
    var existing = shadow.querySelector && shadow.querySelector('.af-handoff-card[data-active="1"]');
    if (existing) {
      var existingSub = existing.querySelector('.af-handoff-sub');
      if (existingSub) existingSub.textContent = _handoffSubtitle(reason);
      // Always bring the active form to the bottom so clicking "Get updates" shows it immediately
      afBody.appendChild(existing);
      scrollToBottom();
      if (shouldFocus) {
        var firstInput = existing.querySelector('.af-handoff-input');
        if (firstInput) setTimeout(function () { firstInput.focus(); }, 60);
      }
      return;
    }
    var card = document.createElement('div');
    card.className = 'af-handoff-card';
    card.setAttribute('data-active', '1');

    var title = document.createElement('p');
    title.className = 'af-handoff-title';
    title.textContent = 'Fill form to get updates';
    card.appendChild(title);

    var sub = document.createElement('p');
    sub.className = 'af-handoff-sub';
    sub.textContent = _handoffSubtitle(reason);
    card.appendChild(sub);

    var nameInput = document.createElement('input');
    nameInput.className = 'af-handoff-input';
    nameInput.type = 'text';
    nameInput.placeholder = 'Your name';

    var emailInput = document.createElement('input');
    emailInput.className = 'af-handoff-input';
    emailInput.type = 'email';
    emailInput.placeholder = 'Email address';

    var phoneInput = document.createElement('input');
    phoneInput.className = 'af-handoff-input';
    phoneInput.type = 'tel';
    phoneInput.placeholder = 'Phone / WhatsApp (optional)';

    var noteInput = document.createElement('input');
    noteInput.className = 'af-handoff-input';
    noteInput.type = 'text';
    noteInput.placeholder = 'How can we help? (optional)';

    var statusEl = document.createElement('div');
    statusEl.style.fontSize = '11px';
    statusEl.style.color = '#b91c1c';
    statusEl.style.display = 'none';

    var submitBtn = document.createElement('button');
    submitBtn.type = 'button';
    submitBtn.className = 'af-handoff-submit';
    submitBtn.textContent = 'Get Updates';

    submitBtn.addEventListener('click', function () {
      var email = emailInput.value.trim();
      var phone = phoneInput.value.trim();
      if (!email && !phone) {
        statusEl.textContent = 'Please provide an email address or phone number.';
        statusEl.style.display = 'block';
        return;
      }
      statusEl.style.display = 'none';
      submitBtn.disabled = true;
      submitBtn.textContent = 'Sending...';
      fetch(apiBase + '/api/v1/widget/handoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_token: sessionToken,
          name: nameInput.value.trim() || null,
          email: email || null,
          phone: phone || null,
          note: noteInput.value.trim() || null,
          reason: reason || 'user_requested'
        })
      })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error((j && j.detail) || 'Could not submit request.');
          return j;
        });
      })
      .then(function (j) {
        card.setAttribute('data-active', '0');
        card.innerHTML = '';
        var okMsg = document.createElement('p');
        okMsg.className = 'af-handoff-title';
        okMsg.style.color = '#047857';
        okMsg.textContent = '✓ ' + (j.message || 'Thanks! Our team will reach out shortly.');
        card.appendChild(okMsg);
        startTakeoverPolling();
      })
      .catch(function (err) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Get Updates';
        statusEl.textContent = (err && err.message) || 'Failed to send request.';
        statusEl.style.display = 'block';
      });
    });

    card.appendChild(nameInput);
    card.appendChild(emailInput);
    card.appendChild(phoneInput);
    card.appendChild(noteInput);
    card.appendChild(statusEl);
    card.appendChild(submitBtn);
    afBody.appendChild(card);
    scrollToBottom();
    if (shouldFocus) {
      setTimeout(function () { nameInput.focus(); }, 60);
    }
  }

  function attachCsatRow(bubble, messageId) {
    if (!bubble || bubble.querySelector('.af-csat-row')) return;
    var row = document.createElement('div');
    row.className = 'af-csat-row';

    var lbl = document.createElement('span');
    lbl.textContent = 'Helpful?';
    row.appendChild(lbl);

    var upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'af-csat-btn';
    upBtn.setAttribute('aria-label', 'Helpful');
    upBtn.setAttribute('title', 'Helpful');
    upBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>';

    var downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'af-csat-btn';
    downBtn.setAttribute('aria-label', 'Not helpful');
    downBtn.setAttribute('title', 'Not helpful');
    downBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>';

    var hasRated = false;
    function sendRating(rating) {
      if (hasRated) return;
      hasRated = true;
      upBtn.disabled = true;
      downBtn.disabled = true;
      upBtn.setAttribute('aria-pressed', rating === 1 ? 'true' : 'false');
      downBtn.setAttribute('aria-pressed', rating === -1 ? 'true' : 'false');
      upBtn.className = 'af-csat-btn ' + (rating === 1 ? 'selected' : 'dimmed');
      downBtn.className = 'af-csat-btn ' + (rating === -1 ? 'selected' : 'dimmed');
      fetch(apiBase + '/api/v1/widget/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_token: sessionToken,
          message_id: messageId || null,
          rating: rating
        })
      }).then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (d && d.offer_handoff && !row.querySelector('.af-handoff-link')) {
            var link = document.createElement('button');
            link.type = 'button';
            link.className = 'af-handoff-link';
            link.textContent = 'Get updates →';
            link.addEventListener('click', function () {
              renderHandoffForm('negative_sentiment');
            });
            row.appendChild(link);
            scrollToBottom();
          }
        })
        .catch(function () {});
    }

    var copySvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
    var checkSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'af-csat-btn af-copy-btn';
    copyBtn.setAttribute('aria-label', 'Copy reply');
    copyBtn.setAttribute('title', 'Copy reply');
    copyBtn.innerHTML = copySvg;
    copyBtn.addEventListener('click', function () {
      var rawCopy = bubble.getAttribute('data-raw-text') || bubble.innerText || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(rawCopy).then(function () {
          copyBtn.innerHTML = checkSvg;
          setTimeout(function () { copyBtn.innerHTML = copySvg; }, 1500);
        }).catch(function () {});
      }
    });

    upBtn.addEventListener('click', function () { sendRating(1); });
    downBtn.addEventListener('click', function () { sendRating(-1); });
    row.appendChild(upBtn);
    row.appendChild(downBtn);
    row.appendChild(copyBtn);
    bubble.appendChild(row);
  }

  function sanitizeAndCloseMarkdown(raw) {
    var text = String(raw || '');
    var boldTokens = text.match(/\*\*/g);
    if (boldTokens && boldTokens.length % 2 !== 0) {
      text += '**';
    }
    return text;
  }

  function isSafeMediaUrl(url) {
    if (!url || typeof url !== 'string') return false;
    var trimmed = url.trim();
    if (/^https:\/\//i.test(trimmed)) return true;
    if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(trimmed)) return true;
    return false;
  }

  function isSafeNavUrl(url) {
    if (!url || typeof url !== 'string') return false;
    var trimmed = url.trim();
    return /^https?:\/\//i.test(trimmed) || (trimmed.charAt(0) === '/' && trimmed.charAt(1) !== '/');
  }

  function renderInlineMarkdown(escapedLine) {
    return escapedLine
      .replace(/!\[([^\]]*)\]\((https:\/\/[^\s)]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/[^\s)]+)\)/g, function (_m, alt, src) {
        return '<img src="' + src + '" alt="' + (alt || 'Image') + '" loading="lazy" referrerpolicy="no-referrer" />';
      })
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_m, label, href) {
        return '<a class="af-md-link" href="' + href + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
      })
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function isTableRow(line) {
    return /^\|.+\|$/.test(line.trim());
  }

  function isTableSeparator(line) {
    return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
  }

  function splitTableCells(line) {
    return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) {
      return renderInlineMarkdown(c.trim());
    });
  }

  function formatWidgetMarkdown(text) {
    if (!text) return '';
    var normalized = sanitizeAndCloseMarkdown(text)
      .replace(/\r\n/g, '\n')
      // Break inline bullet items onto separate lines cleanly
      .replace(/([:.!?])\s+[-•]\s+/g, '$1\n- ')
      .replace(/\s+[-•]\s+(?=\*\*|[A-Z0-9])/g, '\n- ');

    var escaped = normalized
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

    var lines = escaped.split('\n');
    var html = '';
    var listTag = null;

    function closeList() {
      if (listTag) {
        html += '</' + listTag + '>';
        listTag = null;
      }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) {
        closeList();
        continue;
      }
      // Markdown pipe table
      if (isTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        closeList();
        var headers = splitTableCells(line);
        html += '<div class="af-table-wrap"><table><thead><tr>';
        for (var h = 0; h < headers.length; h++) {
          html += '<th>' + headers[h] + '</th>';
        }
        html += '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && isTableRow(lines[i])) {
          var cells = splitTableCells(lines[i]);
          html += '<tr>';
          for (var c = 0; c < cells.length; c++) {
            html += '<td>' + cells[c] + '</td>';
          }
          html += '</tr>';
          i++;
        }
        i--;
        html += '</tbody></table></div>';
        continue;
      }

      if (/^[-*•]\s+/.test(line)) {
        if (listTag !== 'ul') { closeList(); html += '<ul>'; listTag = 'ul'; }
        html += '<li>' + renderInlineMarkdown(line.replace(/^[-*•]\s+/, '')) + '</li>';
      } else if (/^\d+\.\s+/.test(line)) {
        if (listTag !== 'ol') { closeList(); html += '<ol>'; listTag = 'ol'; }
        html += '<li>' + renderInlineMarkdown(line.replace(/^\d+\.\s+/, '')) + '</li>';
      } else {
        closeList();
        if (/^#{1,3}\s+/.test(line)) {
          html += '<p><strong>' + renderInlineMarkdown(line.replace(/^#{1,3}\s+/, '')) + '</strong></p>';
        } else {
          html += '<p>' + renderInlineMarkdown(line) + '</p>';
        }
      }
    }
    closeList();
    return html || escaped;
  }

  function scrollToBottom() {
    afBody.scrollTop = afBody.scrollHeight;
  }

  function appendMessage(role, text) {
    var msg = document.createElement('div');
    msg.className = 'af-msg ' + (role === 'user' ? 'af-msg-user' : 'af-msg-assistant');
    if (role === 'user') {
      msg.textContent = text;
    } else {
      msg.innerHTML = formatWidgetMarkdown(text);
    }
    afBody.appendChild(msg);
    scrollToBottom();
    return msg;
  }

  function initSession() {
    return fetch(apiBase + '/api/v1/widget/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        public_agent_id: publicAgentId,
        origin: window.location.origin
      })
    })
    .then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (errJson) {
          throw new Error((errJson && errJson.detail) || 'Failed to initialize session');
        });
      }
      return res.json();
    })
    .then(function (data) {
      sessionToken = data.session_token;
      sessionId = data.session_id;
      if (data.agent_name) {
        agentName = data.agent_name;
        afAgentName.textContent = data.agent_name;
        if (afConciergeTitle) afConciergeTitle.textContent = data.agent_name;
      }
      applyCompanyIdentity(data.company_name || '', data.company_logo || '');
      if (data.add_to_cart_mode) {
        addToCartMode = data.add_to_cart_mode;
      }
      if (!customLogoAttr && data.widget_logo) {
        applyWidgetLogo(data.widget_logo);
      }
      if (typeof data.show_branding === 'boolean') {
        showBrandingFlag = data.show_branding;
      }
      if (data.theme && !hasCustomTheme) {
        applyTheme(data.theme);
      } else {
        updateFooterTrust();
      }
      if (data.welcome_message) {
        afWelcomeMsg.textContent = data.welcome_message;
      }
      return data;
    })
    .catch(function (err) {
      if (err && err.message) {
        console.warn('[Ragentric Widget]', err.message);
      }
      afWelcomeMsg.textContent = "We couldn't connect to the support service right now.";
      return null;
    });
  }

  function formatCurrencyAmount(val, currency) {
    if (val === null || val === undefined || isNaN(Number(val))) return '';
    var num = Number(val);
    var cur = currency || '₹';
    return cur + (Number.isInteger(num) ? num.toLocaleString() : num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  }

  function renderProductCarousel(items) {
    if (!Array.isArray(items) || !items.length) return;
    var carousel = document.createElement('div');
    carousel.className = 'af-carousel';

    items.forEach(function (prod) {
      trackWidgetEvent('product_card_viewed', {
        product_id: prod.id,
        currency: prod.currency || '₹',
        metadata: { title: prod.title || '' }
      });
      var card = document.createElement('div');
      card.className = 'af-product-card';

      var variants = Array.isArray(prod.variants) ? prod.variants : [];
      var selectedVariant = null;
      for (var vi = 0; vi < variants.length; vi++) {
        if (variants[vi] && variants[vi].in_stock !== false) {
          selectedVariant = variants[vi];
          break;
        }
      }
      if (!selectedVariant && variants.length > 0) selectedVariant = variants[0];

      var imgWrap = document.createElement('div');
      imgWrap.className = 'af-product-img-wrap';
      var showFallbackIcon = function () {
        var ph = document.createElement('span');
        ph.textContent = '🛍️';
        ph.style.fontSize = '28px';
        imgWrap.appendChild(ph);
      };
      if (prod.image_url && isSafeMediaUrl(prod.image_url)) {
        var img = document.createElement('img');
        img.src = prod.image_url;
        img.alt = prod.title || 'Product';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.onerror = function () {
          if (img.parentNode) img.parentNode.removeChild(img);
          showFallbackIcon();
        };
        imgWrap.appendChild(img);
      } else {
        showFallbackIcon();
      }

      var stockBadge = document.createElement('span');
      var curInStock = selectedVariant ? (selectedVariant.in_stock !== false) : (prod.in_stock !== false);
      var isBooleanStock = prod.stock_accuracy === 'boolean_only';
      stockBadge.className = 'af-stock-badge ' + (curInStock ? 'af-stock-in' : 'af-stock-out');
      stockBadge.textContent = curInStock ? (isBooleanStock ? 'Available' : 'In Stock') : (isBooleanStock ? 'Unavailable' : 'Out of Stock');
      imgWrap.appendChild(stockBadge);
      card.appendChild(imgWrap);

      var body = document.createElement('div');
      body.className = 'af-product-body';

      var titleEl = document.createElement('div');
      titleEl.className = 'af-product-title';
      titleEl.textContent = prod.title || 'Product';
      body.appendChild(titleEl);

      var priceRow = document.createElement('div');
      priceRow.className = 'af-product-price-row';

      var prices = document.createElement('div');
      prices.className = 'af-product-prices';

      var curPriceVal = (selectedVariant && selectedVariant.price != null) ? selectedVariant.price : prod.price;
      var curCmpVal = (selectedVariant && selectedVariant.compare_at_price != null) ? selectedVariant.compare_at_price : prod.compare_at_price;

      var priceEl = document.createElement('span');
      priceEl.className = 'af-product-price';
      priceEl.textContent = formatCurrencyAmount(curPriceVal, prod.currency);
      prices.appendChild(priceEl);

      var cmpEl = document.createElement('span');
      cmpEl.className = 'af-product-compare';
      if (curCmpVal && Number(curCmpVal) > Number(curPriceVal)) {
        cmpEl.textContent = formatCurrencyAmount(curCmpVal, prod.currency);
      } else {
        cmpEl.style.display = 'none';
      }
      prices.appendChild(cmpEl);
      priceRow.appendChild(prices);

      var toastTimer = null;
      function showCartToast(msgText, isErr, showCartLink) {
        var prev = card.querySelector('.af-cart-toast');
        if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
        if (toastTimer) clearTimeout(toastTimer);
        var toast = document.createElement('div');
        toast.className = 'af-cart-toast' + (isErr ? ' err' : '');
        var span = document.createElement('span');
        span.textContent = msgText;
        toast.appendChild(span);
        if (showCartLink) {
          var link = document.createElement('a');
          link.href = '/cart';
          link.target = '_top';
          link.textContent = 'View Cart →';
          toast.appendChild(link);
        }
        body.appendChild(toast);
        scrollToBottom();
        toastTimer = setTimeout(function () {
          if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 4500);
      }

      var addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'af-add-btn';
      addBtn.disabled = !curInStock;
      addBtn.textContent = curInStock ? 'ADD' : 'Sold Out';
      addBtn.addEventListener('click', function () {
        if (addBtn.disabled) return;
        var prevLabel = addBtn.textContent;

        if (addToCartMode === 'shopify_ajax') {
          if (!selectedVariant || !/^\d+$/.test(String(selectedVariant.id))) {
            if (isSafeNavUrl(prod.product_url)) {
              window.open(prod.product_url, '_blank', 'noopener,noreferrer');
            } else {
              showCartToast('Select a valid option on the product page.', true, false);
            }
            return;
          }
          addBtn.disabled = true;
          addBtn.textContent = '...';
          fetch('/cart/add.js', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ id: Number(selectedVariant.id), quantity: 1 })
          })
          .then(function (resp) {
            return resp.json().catch(function () { return {}; }).then(function (bodyJson) {
              if (!resp.ok) {
                var errMsg = (bodyJson && (bodyJson.description || bodyJson.message)) || ('Could not add (' + resp.status + ')');
                throw new Error(errMsg);
              }
              return bodyJson;
            });
          })
          .then(function (cartItem) {
            trackWidgetEvent('add_to_cart_clicked', {
              product_id: prod.id,
              variant_id: selectedVariant ? String(selectedVariant.id) : null,
              currency: prod.currency || '₹',
              metadata: {
                price: Number((selectedVariant && selectedVariant.price != null) ? selectedVariant.price : (prod.price || 0)),
                mode: 'shopify_ajax'
              }
            });
            window.dispatchEvent(new CustomEvent('ragentric:add-to-cart', {
              detail: { product: prod, variant: selectedVariant, cartItem: cartItem }
            }));
            window.dispatchEvent(new CustomEvent('ragentric:cart-updated', { detail: cartItem }));
            document.dispatchEvent(new CustomEvent('cart:refresh', { bubbles: true }));
            document.dispatchEvent(new CustomEvent('cart:change', { bubbles: true, detail: cartItem }));
            addBtn.disabled = false;
            addBtn.textContent = 'Added ✓';
            showCartToast('Added to cart', false, true);
            setTimeout(function () { addBtn.textContent = prevLabel; }, 1600);
          })
          .catch(function (err) {
            window.dispatchEvent(new CustomEvent('ragentric:add-to-cart-error', {
              detail: { product: prod, variant: selectedVariant, error: err && err.message ? err.message : 'Cart error' }
            }));
            addBtn.disabled = false;
            addBtn.classList.add('err');
            addBtn.textContent = 'Unavailable';
            showCartToast((err && err.message) ? err.message : 'Item cannot be added right now.', true, false);
            setTimeout(function () {
              addBtn.classList.remove('err');
              addBtn.textContent = prevLabel;
            }, 2200);
          });
          return;
        }

        trackWidgetEvent('add_to_cart_clicked', {
          product_id: prod.id,
          variant_id: selectedVariant ? String(selectedVariant.id) : null,
          currency: prod.currency || '₹',
          metadata: {
            price: Number((selectedVariant && selectedVariant.price != null) ? selectedVariant.price : (prod.price || 0)),
            mode: addToCartMode
          }
        });
        window.dispatchEvent(new CustomEvent('ragentric:add-to-cart', {
          detail: { product: prod, variant: selectedVariant }
        }));
        if (addToCartMode === 'product_link' && isSafeNavUrl(prod.product_url)) {
          window.open(prod.product_url, '_blank', 'noopener,noreferrer');
        }
        addBtn.textContent = 'Added ✓';
        setTimeout(function () { addBtn.textContent = prevLabel; }, 1600);
      });
      priceRow.appendChild(addBtn);
      body.appendChild(priceRow);

      if (variants.length > 0 || prod.product_url) {
        var pillsWrap = document.createElement('div');
        pillsWrap.className = 'af-variant-pills';

        variants.slice(0, 8).forEach(function (v) {
          var pill = document.createElement('button');
          pill.type = 'button';
          var vStock = v.in_stock !== false;
          pill.className = 'af-variant-pill' + (selectedVariant && v.id === selectedVariant.id ? ' active' : '') + (!vStock ? ' oos' : '');
          pill.textContent = v.label || 'Option';
          pill.addEventListener('click', function () {
            selectedVariant = v;
            trackWidgetEvent('variant_clicked', {
              product_id: prod.id,
              variant_id: v.id ? String(v.id) : null,
              currency: prod.currency || '₹',
              metadata: { label: v.label || '' }
            });
            var allPills = pillsWrap.querySelectorAll('.af-variant-pill');
            for (var k = 0; k < allPills.length; k++) allPills[k].classList.remove('active');
            pill.classList.add('active');

            var nextPrice = (v.price != null) ? v.price : prod.price;
            var nextCmp = (v.compare_at_price != null) ? v.compare_at_price : prod.compare_at_price;
            priceEl.textContent = formatCurrencyAmount(nextPrice, prod.currency);
            if (nextCmp && Number(nextCmp) > Number(nextPrice)) {
              cmpEl.textContent = formatCurrencyAmount(nextCmp, prod.currency);
              cmpEl.style.display = '';
            } else {
              cmpEl.style.display = 'none';
            }
            var ok = v.in_stock !== false;
            stockBadge.className = 'af-stock-badge ' + (ok ? 'af-stock-in' : 'af-stock-out');
            stockBadge.textContent = ok ? (isBooleanStock ? 'Available' : 'In Stock') : (isBooleanStock ? 'Unavailable' : 'Out of Stock');
            addBtn.disabled = !ok;
            addBtn.textContent = ok ? 'ADD' : 'Sold Out';
          });
          pillsWrap.appendChild(pill);
        });

        var varBtn = document.createElement('button');
        varBtn.type = 'button';
        varBtn.className = 'af-variants-btn';
        varBtn.textContent = variants.length > 0 ? ('More Variants (' + variants.length + ')') : 'View Product';
        varBtn.addEventListener('click', function () {
          if (variants.length > 0) {
            pillsWrap.classList.toggle('open');
            scrollToBottom();
          } else if (isSafeNavUrl(prod.product_url)) {
            window.open(prod.product_url, '_blank', 'noopener,noreferrer');
          }
        });

        body.appendChild(pillsWrap);
        body.appendChild(varBtn);
      }

      card.appendChild(body);
      carousel.appendChild(card);
    });

    afBody.appendChild(carousel);
    scrollToBottom();
  }

  function fallbackNonStreaming(text, typingEl, botBubble) {
    return fetch(apiBase + '/api/v1/widget/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: text,
        session_token: sessionToken
      })
    })
    .then(function (res) {
      if (!res.ok) throw new Error('Response error');
      return res.json();
    })
    .then(function (data) {
      if (typingEl && typingEl.parentNode) typingEl.remove();
      if (!botBubble) {
        botBubble = appendMessage('assistant', data.message);
      } else {
        botBubble.innerHTML = formatWidgetMarkdown(data.message);
        scrollToBottom();
      }
      if (data.products && data.products.length) {
        renderProductCarousel(data.products);
      }
      if (botBubble && !data.human_takeover) {
        attachCsatRow(botBubble, data.message_id || null);
      }
      if (data.human_takeover) {
        startTakeoverPolling();
      } else if (data.offer_handoff && data.handoff_reason !== 'low_confidence') {
        renderHandoffForm(data.handoff_reason || 'user_requested');
      }
    });
  }

  // Restore prior conversation on load if still fresh
  (function restoreSavedSession() {
    var saved = loadStoredState();
    if (!saved || !saved.sessionToken) return;
    sessionToken = saved.sessionToken;
    sessionId = saved.sessionId || null;
    if (Array.isArray(saved.history) && saved.history.length > 0) {
      storedHistory = saved.history;
      if (afStarterChips) afStarterChips.style.display = 'none';
      saved.history.forEach(function (entry) {
        if (!entry || !entry.text) return;
        var el = appendMessage(entry.role === 'user' ? 'user' : 'assistant', entry.text);
        if (entry.role !== 'user') {
          el.setAttribute('data-raw-text', entry.text);
          attachCsatRow(el, entry.messageId || null);
        }
      });
    }
  })();

  function sendMessage(overrideText) {
    if (isSending && overrideText === undefined) {
      if (activeStreamCtrl) {
        try { activeStreamCtrl.abort(); } catch (e) {}
        activeStreamCtrl = null;
      }
      return;
    }
    if (currentTheme && currentTheme.require_terms && !termsAcceptedDate) return;
    var text = typeof overrideText === 'string' ? overrideText.trim() : afInput.value.trim();
    if (!text || isSending) return;
    if (!sessionToken) {
      isSending = true;
      setSendBtnState('busy');
      initSession().then(function (ok) {
        isSending = false;
        setSendBtnState('send');
        if (ok && sessionToken) {
          sendMessage(text);
        }
      });
      return;
    }

    if (afStarterChips) {
      afStarterChips.style.display = 'none';
    }
    appendMessage('user', text);
    pushHistory('user', text, null);
    afInput.value = '';
    afInput.style.height = 'auto';
    isSending = true;
    afSendBtn.disabled = false;
    setSendBtnState('stop');

    var typing = document.createElement('div');
    typing.className = 'af-typing';
    typing.innerHTML = '<span>Thinking</span><span class="af-dots"><span></span><span></span><span></span></span>';
    afBody.appendChild(typing);
    scrollToBottom();

    var botBubble = null;
    var fullText = '';
    var pendingProducts = null;
    var carouselRendered = false;
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeStreamCtrl = controller;

    fetch(apiBase + '/api/v1/widget/messages/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream'
      },
      body: JSON.stringify({
        message: text,
        session_token: sessionToken
      }),
      signal: controller ? controller.signal : undefined
    })
    .then(function (res) {
      if (res.status === 401) {
        // Refresh expired widget session and retry once
        return initSession().then(function (refreshed) {
          if (!refreshed || !sessionToken) throw new Error('Session expired');
          return fetch(apiBase + '/api/v1/widget/messages/stream', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream'
            },
            body: JSON.stringify({
              message: text,
              session_token: sessionToken
            }),
            signal: controller ? controller.signal : undefined
          });
        });
      }
      return res;
    })
    .then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (errJson) {
          throw new Error((errJson && errJson.detail) || 'Response error');
        });
      }
      if (!res.body || !res.body.getReader) {
        return fallbackNonStreaming(text, typing, botBubble);
      }

      var reader = res.body.getReader();
      var decoder = new TextDecoder('utf-8');
      var buffer = '';

      function ensureBubble() {
        if (!botBubble) {
          if (typing && typing.parentNode) typing.remove();
          botBubble = document.createElement('div');
          botBubble.className = 'af-msg af-msg-assistant';
          afBody.appendChild(botBubble);
        }
        return botBubble;
      }

      function processLine(line) {
        var trimmed = line.trim();
        if (!trimmed || trimmed.charAt(0) === ':') return;
        if (trimmed.indexOf('data: ') !== 0) return;
        var payload;
        try {
          payload = JSON.parse(trimmed.slice(6));
        } catch (e) {
          return;
        }
        if (payload.type === 'delta' && payload.text) {
          fullText += payload.text;
          var bubble = ensureBubble();
          bubble.innerHTML = formatWidgetMarkdown(fullText);
          scrollToBottom();
        } else if (payload.type === 'replace') {
          fullText = payload.text || '';
          pendingProducts = [];
          var repBubble = ensureBubble();
          repBubble.innerHTML = formatWidgetMarkdown(fullText);
          scrollToBottom();
        } else if (payload.type === 'products' && Array.isArray(payload.items) && payload.items.length) {
          pendingProducts = payload.items;
          if (botBubble && !carouselRendered) {
            carouselRendered = true;
            renderProductCarousel(pendingProducts);
          }
        } else if (payload.type === 'error') {
          var errBubble = ensureBubble();
          errBubble.textContent = payload.message || 'Something went wrong. Please try again.';
          scrollToBottom();
        } else if (payload.type === 'done') {
          if (typing && typing.parentNode) typing.remove();
          if (botBubble && fullText) {
            botBubble.setAttribute('data-raw-text', fullText);
            botBubble.innerHTML = formatWidgetMarkdown(fullText);
            if (!payload.human_takeover) {
              attachCsatRow(botBubble, payload.message_id || null);
            }
            pushHistory('assistant', fullText, payload.message_id || null);
            scrollToBottom();
          }
          if (pendingProducts && pendingProducts.length && !carouselRendered) {
            carouselRendered = true;
            renderProductCarousel(pendingProducts);
          }
          if (payload.human_takeover) {
            startTakeoverPolling();
          } else if (payload.offer_handoff && payload.handoff_reason !== 'low_confidence') {
            renderHandoffForm(payload.handoff_reason || 'user_requested');
          }
        }
      }

      function pump() {
        return reader.read().then(function (result) {
          if (result.done) {
            if (buffer) processLine(buffer);
            if (typing && typing.parentNode) typing.remove();
            return;
          }
          buffer += decoder.decode(result.value, { stream: true });
          var lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (var i = 0; i < lines.length; i++) {
            processLine(lines[i]);
          }
          return pump();
        });
      }

      return pump();
    })
    .catch(function (err) {
      if (typing && typing.parentNode) typing.remove();
      if (err && err.name === 'AbortError') return;
      if (!botBubble || !fullText) {
        var errMsgBubble = appendMessage(
          'assistant',
          (err && err.message && err.message !== 'Response error')
            ? err.message
            : 'Something went wrong while connecting to the assistant. Please try again.'
        );
        var retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'af-retry-btn';
        retryBtn.textContent = '↻ Retry';
        retryBtn.addEventListener('click', function () {
          if (retryBtn.parentNode) retryBtn.parentNode.removeChild(retryBtn);
          sendMessage(text);
        });
        errMsgBubble.appendChild(retryBtn);
      }
    })
    .finally(function () {
      activeStreamCtrl = null;
      isSending = false;
      afSendBtn.disabled = Boolean(currentTheme && currentTheme.require_terms && !termsAcceptedDate);
      setSendBtnState('send');
      afInput.focus();
    });
  }

  afSendBtn.addEventListener('click', function () { sendMessage(); });
  afInput.addEventListener('input', function () {
    afInput.style.height = 'auto';
    afInput.style.height = Math.min(afInput.scrollHeight, 100) + 'px';
  });
  afInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

})();
