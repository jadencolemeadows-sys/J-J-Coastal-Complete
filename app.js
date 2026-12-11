/* J&J Coastal Complete: makes the site installable as an app.
   Registers the offline helper (sw.js) and offers a small, dismissible
   "Get the app" tip on phones. The /app/ page explains how to install. */
(function () {
  var html = document.documentElement;
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  if (standalone) html.classList.add('is-app');

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  }

  var KEY = 'jjAppTip';
  var DAYS = 45;
  function store(v) { try { localStorage.setItem(KEY, String(v)); } catch (e) {} }
  function dismissed() {
    try { var t = +localStorage.getItem(KEY) || 0; return t < 0 || Date.now() - t < DAYS * 864e5; } catch (e) { return false; }
  }

  var ua = navigator.userAgent || '';
  var isIOS = /iP(hone|od|ad)/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var iosSafari = isIOS && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA|FBAN|FBAV|Instagram|Line\//.test(ua);
  var onAppPage = location.pathname === '/app/' || location.pathname === '/app';
  var deferred = null;
  var tip = null;

  function $(id) { return document.getElementById(id); }
  function show(id, on) { var el = $(id); if (el) el.hidden = !on; }

  function install() {
    if (!deferred) { location.href = '/app/'; return; }
    deferred.prompt();
    deferred.userChoice.then(function (c) {
      if (c && c.outcome === 'accepted') { store(-1); hideTip(); }
      deferred = null;
      show('installbox', false);
    });
  }

  function hideTip() { if (tip) { tip.remove(); tip = null; } }

  function makeTip(mode) {
    if (tip || standalone || onAppPage || dismissed()) return;
    if (!window.matchMedia || !window.matchMedia('(max-width: 959px)').matches) return;
    tip = document.createElement('div');
    tip.className = 'apptip';
    tip.setAttribute('role', 'region');
    tip.setAttribute('aria-label', 'Get the app');
    tip.innerHTML =
      '<img src="/assets/app/icon-192.png" alt="" width="40" height="40">' +
      '<span class="t"><b>Get the J&amp;J Coastal app</b><small>' +
      (mode === 'ios' ? 'Free. Tap Share, then Add to Home Screen.' : 'Free. One tap to call or text us.') +
      '</small></span>' +
      (mode === 'ios' ? '<a class="btn light solid sm" href="/app/">How</a>' : '<button class="btn light solid sm" type="button">Install</button>') +
      '<button class="x" type="button" aria-label="Not now">&times;</button>';
    document.body.appendChild(tip);
    var b = tip.querySelector('button.btn');
    if (b) b.addEventListener('click', install);
    tip.querySelector('.x').addEventListener('click', function () { store(Date.now()); hideTip(); });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    show('installbox', true);
    setTimeout(function () { makeTip('prompt'); }, 6000);
  });

  window.addEventListener('appinstalled', function () {
    store(-1); hideTip(); deferred = null;
    show('installbox', false); show('installed', true);
  });

  document.addEventListener('DOMContentLoaded', function () {
    var btn = $('installbtn');
    if (btn) btn.addEventListener('click', install);
    if (standalone) { show('installed', true); show('howto', false); }
    if (iosSafari) setTimeout(function () { makeTip('ios'); }, 6000);
  });
})();
