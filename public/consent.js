/*! Site consent. Where the law needs a yes (Europe, the UK and a few other places) nothing is
    counted until the visitor gives one. Elsewhere Vercel Web Analytics counts unless turned off. */
(function () {
  'use strict';
  if (window.siteConsent) return;

  var script = document.currentScript;
  var data = (script && script.dataset) || {};
  var cfg = {
    site: data.site || location.hostname.replace(/^www\./, ''),
    privacy: data.privacy || '/privacy',
    kids: data.audience === 'kids',
    float: data.float || '', // 'left' or 'right' shows a floating "Privacy choices" button
    vercel: data.vercel !== 'off' // whether this script loads Vercel Web Analytics
  };

  var KEY = 'site-consent';
  var VERSION = 1;
  var MAX_AGE = 180 * 24 * 60 * 60 * 1000; // ask again after six months
  var framed = false;
  try { framed = window.top !== window.self; } catch (e) { framed = true; }

  function read() {
    try {
      var saved = JSON.parse(window.localStorage.getItem(KEY));
      if (saved && saved.v === VERSION && Date.now() - saved.at < MAX_AGE) return saved.analytics === true;
    } catch (e) { /* storage blocked or unreadable: treat as no choice */ }
    return null;
  }

  // Where a visitor must say yes before being counted, judged by the device's time zone.
  // Nothing is sent anywhere to work this out. An unknown zone counts as "must ask".
  var ASK_ZONES = new RegExp('^(' + [
    'Europe/.*', 'Arctic/.*', 'Atlantic/(Azores|Canary|Faroe|Faeroe|Madeira|Reykjavik)',
    'Africa/(Ceuta|Lagos)', 'Asia/(Nicosia|Famagusta)', // EU, EEA, UK and neighbours; Nigeria
    'America/(Cayenne|Guadeloupe|Marigot|Martinique)', 'Indian/(Mayotte|Reunion)', // EU territories
    'America/(Toronto|Montreal)', // Quebec shares its zone with Ontario
    'America/(Araguaina|Bahia|Belem|Boa_Vista|Campo_Grande|Cuiaba|Eirunepe|Fortaleza|Maceio|Manaus|Noronha|Porto_Velho|Recife|Rio_Branco|Santarem|Sao_Paulo)', 'Brazil/.*',
    'Asia/(Shanghai|Urumqi|Chongqing|Harbin|Seoul|Kolkata|Calcutta|Riyadh|Bangkok|Ho_Chi_Minh|Saigon)'
  ].join('|') + ')$');

  function mustAsk() {
    var zone = '';
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* unknown */ }
    if (!zone || zone.indexOf('/') < 0 || zone.indexOf('Etc/') === 0) return true;
    return ASK_ZONES.test(zone);
  }

  var ask = mustAsk();
  var choice = read(); // true, false, or null when not asked yet

  // Page counting only. Everything else on a site still waits for an explicit yes.
  function counting() {
    return choice === true || (choice === null && !ask && !navigator.globalPrivacyControl);
  }
  var listeners = [];

  // Vercel's script reads window.vaq on load. Take over the beforeSend filter so that
  // a withdrawn choice always wins, and keep any address filter the site registered.
  var siteFilter = null;
  (window.vaq || []).forEach(function (args) {
    if (args[0] === 'beforeSend') siteFilter = args[1];
  });
  window.vaq = [];
  window.va = function () {
    // Events sent before consent are dropped, not queued.
    if (arguments[0] === 'beforeSend') siteFilter = arguments[1];
  };

  function filter(event) {
    if (!counting()) return null;
    if (siteFilter) return siteFilter(event);
    var url = new URL(event.url, location.origin);
    url.search = '';
    url.hash = '';
    var copy = {};
    for (var k in event) copy[k] = event[k];
    copy.url = url.toString();
    return copy;
  }

  var counterLoaded = false;
  var tagsLoaded = false;
  function activate() {
    if (cfg.vercel && !counterLoaded && counting()) {
      counterLoaded = true;
      window.vaq = [['beforeSend', filter]];
      var s = document.createElement('script');
      s.src = '/_vercel/insights/script.js';
      s.defer = true;
      document.head.appendChild(s);
    }
    if (tagsLoaded || choice !== true) return;
    tagsLoaded = true;
    // Other tags the site holds back: <script type="text/plain" data-consent="analytics" ...>
    Array.prototype.forEach.call(document.querySelectorAll('script[type="text/plain"][data-consent="analytics"]'), function (old) {
      var el = document.createElement('script');
      Array.prototype.forEach.call(old.attributes, function (a) {
        if (a.name !== 'type' && a.name !== 'data-consent') el.setAttribute(a.name === 'data-src' ? 'src' : a.name, a.value);
      });
      el.text = old.text;
      old.parentNode.replaceChild(el, old);
    });
  }

  function announce() {
    listeners.forEach(function (fn) { fn(choice === true); });
    window.dispatchEvent(new CustomEvent('siteconsent', { detail: { analytics: choice === true } }));
  }

  function save(value) {
    choice = value;
    try { window.localStorage.setItem(KEY, JSON.stringify({ v: VERSION, analytics: value, at: Date.now() })); } catch (e) { /* kept for this page only */ }
    activate();
    announce();
  }

  var CSS = [
    ':host{all:initial;--_bg:var(--consent-bg,#fff);--_fg:var(--consent-fg,#17181b);--_muted:var(--consent-muted,#4b4e57);',
    '--_accent:var(--consent-accent,#17181b);--_accent-fg:var(--consent-accent-fg,#fff);--_border:var(--consent-border,#d5d7dd);}',
    '*{box-sizing:border-box;margin:0;padding:0;font-family:var(--consent-font,system-ui,-apple-system,"Segoe UI",sans-serif);}',
    '.card{position:fixed;z-index:2147483000;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));',
    'max-width:400px;max-height:calc(100vh - 24px);overflow:auto;padding:18px;background:var(--_bg);color:var(--_fg);',
    'border:var(--consent-border-width,1px) solid var(--_border);border-radius:var(--consent-radius,12px);',
    'box-shadow:var(--consent-shadow,0 12px 32px rgba(0,0,0,.22));text-align:left;line-height:1.45;letter-spacing:normal;text-transform:none;}',
    'h2{font-size:16px;font-weight:700;margin-bottom:8px;font-family:var(--consent-heading-font,var(--consent-font,system-ui,sans-serif));}',
    'p{font-size:14px;color:var(--_muted);margin-bottom:10px;}',
    'a{color:var(--_fg);text-decoration:underline;}',
    '.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;}',
    '.row button{flex:1 1 120px;min-height:44px;padding:10px 14px;font-size:14px;font-weight:700;cursor:pointer;',
    'background:var(--_accent);color:var(--_accent-fg);border:var(--consent-border-width,1px) solid var(--consent-button-border,var(--_accent));',
    'border-radius:var(--consent-button-radius,8px);}',
    'button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid var(--consent-focus,#3b82f6);outline-offset:2px;}',
    'label{display:block;font-size:14px;margin-bottom:6px;color:var(--_fg);}',
    'input{width:100%;min-height:44px;padding:8px 10px;font-size:16px;background:var(--_bg);color:var(--_fg);border:1px solid var(--_border);border-radius:8px;}',
    '.float{position:fixed;z-index:2147482999;bottom:calc(8px + env(safe-area-inset-bottom,0px));min-height:32px;padding:6px 10px;font-size:12px;cursor:pointer;',
    'background:var(--_bg);color:var(--_fg);border:1px solid var(--_border);border-radius:var(--consent-button-radius,8px);}',
    '.float.left{left:8px;}.float.right{right:8px;}',
    '[hidden]{display:none!important;}',
    '@media print{.card,.float{display:none!important;}}'
  ].join('');

  var DARK = '@media (prefers-color-scheme:dark){:host{--_bg:var(--consent-bg,#1b1c20);--_fg:var(--consent-fg,#f4f4f5);' +
    '--_muted:var(--consent-muted,#c3c5cc);--_accent:var(--consent-accent,#f4f4f5);--_accent-fg:var(--consent-accent-fg,#17181b);' +
    '--_border:var(--consent-border,#3a3c44);}}';

  var root, card, floatButton, returnFocus, reopened = false;

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    if (text) node.textContent = text;
    return node;
  }

  function build() {
    if (root) return;
    var host = el('div', { 'data-site-consent': '' });
    root = host.attachShadow({ mode: 'open' });
    var css = CSS + (data.theme === 'light' ? '' : DARK);
    try {
      var sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
    } catch (e) {
      root.appendChild(el('style', {}, css));
    }
    document.body.appendChild(host);
    if (cfg.float) {
      floatButton = el('button', { type: 'button', 'class': 'float ' + (cfg.float === 'right' ? 'right' : 'left') }, 'Privacy choices');
      floatButton.addEventListener('click', open);
      root.appendChild(floatButton);
    }
  }

  function close() {
    if (card) { card.remove(); card = null; }
    if (floatButton) floatButton.hidden = false;
    if (reopened && returnFocus && returnFocus.focus) returnFocus.focus();
    reopened = false;
  }

  function button(label, fn) {
    var b = el('button', { type: 'button' }, label);
    b.addEventListener('click', fn);
    return b;
  }

  function show() {
    build();
    if (card) card.remove();
    if (floatButton) floatButton.hidden = true;
    card = el('div', { 'class': 'card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'sc-title', 'aria-describedby': 'sc-body' });
    var title = ask ? (cfg.kids ? 'Grown-ups: can we count visits?' : 'Can we count your visit?') : 'Visit counting';
    card.appendChild(el('h2', { id: 'sc-title' }, title));
    var body = el('div', { id: 'sc-body' });
    if (cfg.kids) body.appendChild(el('p', {}, 'Kids, please ask a grown-up to answer this.'));
    var what = ' It sets no cookies. It records the page, the site you came from, your rough location, and your device and browser type.';
    body.appendChild(el('p', {}, ask
      ? 'If you say yes, ' + cfg.site + ' counts page views with Vercel Web Analytics.' + what + ' Nothing is counted unless you say yes.'
      : cfg.site + ' counts page views with Vercel Web Analytics.' + what + ' You can turn counting off here.'));
    if (reopened) body.appendChild(el('p', {}, counting() ? 'Right now: counting is on.' : 'Right now: counting is off.'));
    var link = el('p', {});
    link.appendChild(el('a', { href: cfg.privacy }, 'Privacy details'));
    body.appendChild(link);
    card.appendChild(body);

    var row = el('div', { 'class': 'row' });
    var reject = button(!ask ? (counting() ? 'Turn off' : 'Keep off') : cfg.kids ? 'No thanks' : 'Reject', function () { save(false); close(); });
    var accept = button(!ask ? (counting() ? 'Keep on' : 'Turn on') : cfg.kids ? 'Grown-up: allow' : 'Accept', function () {
      if (!ask && counting()) return close(); // already on: nothing to store
      // Kids' sites check for a grown-up before switching counting on.
      if (cfg.kids) return gate(row);
      save(true); close();
    });
    row.appendChild(reject);
    row.appendChild(accept);
    card.appendChild(row);
    card.addEventListener('keydown', function (e) { if (e.key === 'Escape' && reopened) close(); });
    root.appendChild(card);
    if (reopened) reject.focus();
  }

  // A speed bump so a child does not turn counting on by tapping through.
  function gate(row) {
    var a = 6 + Math.floor(Math.random() * 4);
    var b = 6 + Math.floor(Math.random() * 4);
    var form = el('form', {});
    var label = el('label', { 'for': 'sc-sum' }, 'Grown-up check: what is ' + a + ' \u00d7 ' + b + '?');
    var input = el('input', { id: 'sc-sum', type: 'text', inputmode: 'numeric', autocomplete: 'off' });
    var note = el('p', { role: 'status' });
    var buttons = el('div', { 'class': 'row' });
    buttons.appendChild(button('No thanks', function () { save(false); close(); }));
    buttons.appendChild(el('button', { type: 'submit' }, 'Allow counting'));
    form.appendChild(label);
    form.appendChild(input);
    form.appendChild(buttons);
    form.appendChild(note);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (Number(input.value.trim()) === a * b) { save(true); close(); }
      else { note.textContent = 'That is not it. Please ask a grown-up.'; input.value = ''; }
    });
    row.replaceWith(form);
    input.focus();
  }

  function open() {
    returnFocus = document.activeElement;
    reopened = true;
    show();
  }

  window.siteConsent = {
    granted: function () { return choice === true; },
    open: open,
    onChange: function (fn) {
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
    }
  };

  // Any element with data-consent-open reopens the banner, including ones rendered later.
  document.addEventListener('click', function (e) {
    var target = e.target && e.target.closest ? e.target.closest('[data-consent-open]') : null;
    if (!target) return;
    e.preventDefault();
    open();
  });

  window.addEventListener('storage', function (e) {
    if (e.key !== KEY && e.key !== null) return;
    choice = read();
    activate();
    announce();
    if (card && choice !== null && !reopened) close();
  });

  function start() {
    activate();
    if (framed) return; // embedded pages follow the stored choice and never ask
    build();
    // Global Privacy Control is taken as a no until the visitor says otherwise.
    if (choice === null && ask && !navigator.globalPrivacyControl) show();
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
