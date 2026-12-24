// J&J CRM app (runs only for signed-in users). Plain JavaScript, no libraries.
(function () {
  'use strict';
  var view = document.getElementById('view');
  var ME = { role: 'tech' };
  var LEAD_ST = [['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost'], ['outreach', 'Cold email'], ['prospect', 'Prospect']];
  var PIPE_ST = LEAD_ST.slice(0, 5);
  var JOB_ST = [['quote', 'Quote'], ['scheduled', 'Scheduled'], ['in_progress', 'In progress'], ['done', 'Done'], ['invoiced', 'Invoiced'], ['paid', 'Paid'], ['lost', 'Lost'], ['cancelled', 'Cancelled']];
  var TRADES = ['Industrial / Millwright', 'Mobile mechanic', 'Marine', 'Handyman / home', 'Welding', 'HVAC', 'Plumbing', 'Cleaning', 'Junk removal'];
  var SOURCES = ['Phone call', 'Text', 'Email', 'Intro email', 'Website form', 'Emergency form', 'Facebook', 'Google', 'Referral', 'Walk-up', 'Other'];
  var NOTE_KIND = { email_out: 'Email sent', email_in: 'Reply', bounce: 'Bounced', auto_reply: 'Auto-reply', text_out: 'Text sent', call_out: 'Call', email_draft: 'Email written', agent_find: 'Project found', agent_draft: 'Agent draft', agent_bid: 'Bid found', agent_estimate: 'Estimate drafted' };
  function smsLink(phone, body) { return 'sms:' + tel(phone) + '?&body=' + encodeURIComponent(body); }
  function sendText(t, done) {
    location.href = smsLink(t.phone, t.body);
    api('texts/' + t.id, { method: 'POST', body: { status: 'sent' } }).then(function () { if (done) done(); }).catch(fail);
  }
  var tradeCache = null;
  function trades() {
    if (tradeCache) return Promise.resolve(tradeCache);
    return api('trades').then(function (d) {
      tradeCache = TRADES.slice(); d.trades.forEach(function (t) { if (t && tradeCache.indexOf(t) < 0) tradeCache.push(t); });
      return tradeCache;
    }).catch(function () { return TRADES; });
  }
  function tradeField(cur) {
    return '<label>Trade / division<input name="service" list="tradelist" maxlength="60" placeholder="Pick or type a new one" value="' + esc(cur) + '"></label>' +
      '<datalist id="tradelist">' + (tradeCache || TRADES).map(function (t) { return '<option value="' + esc(t) + '">'; }).join('') + '</datalist>';
  }
  function tradeFilter(cur, base) {
    return '<select class="tradefilter" data-base="' + esc(base) + '"><option value="">All trades</option>' + (tradeCache || TRADES).map(function (t) {
      return '<option value="' + esc(t) + '"' + (t === cur ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join('') + '</select>';
  }
  function hookTradeFilter() {
    var sel = view.querySelector('.tradefilter'); if (!sel) return;
    sel.addEventListener('change', function () { location.hash = sel.getAttribute('data-base') + (sel.value ? '?trade=' + encodeURIComponent(sel.value) : ''); });
  }
  function time12(t) {
    if (!t) return '';
    var h = +t.slice(0, 2), m = t.slice(3, 5);
    return (h % 12 || 12) + ':' + m + (h < 12 ? ' AM' : ' PM');
  }
  function mapsQ(loc) { return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(loc); }
  function mapsDir(loc) { return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(loc); }
  function mapsRoute(locs) {
    var dest = locs[locs.length - 1], mid = locs.slice(0, -1).slice(0, 9);
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(dest) + (mid.length ? '&waypoints=' + encodeURIComponent(mid.join('|')) : '');
  }
  function gmailSearch(c) { return 'https://mail.google.com/mail/u/0/#search/' + encodeURIComponent(c.email ? '"' + c.email + '"' : '"' + c.name + '"'); }
  function jobLoc(j) { return j.location || j.contact_address || ''; }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function label(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === v) return list[i][1]; return v || ''; }
  function today(off) {
    var d = new Date(); d.setDate(d.getDate() + (off || 0));
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function nice(d) {
    if (!d) return '';
    if (d === today()) return 'Today';
    if (d === today(1)) return 'Tomorrow';
    if (d === today(-1)) return 'Yesterday';
    var p = d.split('-'), dt = new Date(+p[0], +p[1] - 1, +p[2]);
    return dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }
  function when(ts) { // stored as UTC "YYYY-MM-DD HH:MM:SS"
    if (!ts) return '';
    var dt = new Date(ts.replace(' ', 'T') + 'Z');
    return dt.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function money(n) { n = Number(n || 0); var c = n % 1 ? 2 : 0; return '$' + n.toLocaleString(undefined, { minimumFractionDigits: c, maximumFractionDigits: c }); }
  function tel(p) { return String(p || '').replace(/[^0-9+]/g, ''); }

  var BIZ = ['J&J Coastal', 'J&J Industrial Worx'];
  function curBiz() { try { return localStorage.getItem('jjcrm_biz') || ''; } catch (e) { return ''; } }
  function bizFor(t) { return /industrial|millwright|welding|fabricat/i.test(t || '') ? 'J&J Industrial Worx' : 'J&J Coastal'; }
  function bizField(cur, trade) {
    return '<label>Business<select name="business">' + opts(BIZ, cur || bizFor(trade)) + '</select></label>';
  }
  function bizTag(b) { return b ? '<span class="biz ' + (b.indexOf('Industrial') >= 0 ? 'iw' : 'co') + '">' + esc(b.replace('J&J ', '')) + '</span>' : ''; }
  // Address suggestions from Google while typing in any address or service location box.
  var addrTimer = null, addrN = 0;
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || el.tagName !== 'INPUT' || (el.name !== 'address' && el.name !== 'location') || !el.form) return;
    if (!el.getAttribute('list')) { addrN++; var dl = document.createElement('datalist'); dl.id = 'addrs' + addrN; el.parentNode.appendChild(dl); el.setAttribute('list', dl.id); el.setAttribute('autocomplete', 'off'); }
    clearTimeout(addrTimer);
    var q = el.value.trim(); if (q.length < 4) return;
    addrTimer = setTimeout(function () {
      api('places/suggest?q=' + encodeURIComponent(q)).then(function (d) {
        var dl = document.getElementById(el.getAttribute('list')); if (!dl || el.value.trim() !== q) return;
        dl.innerHTML = (d.list || []).map(function (t) { return '<option value="' + esc(t) + '">'; }).join('');
      }).catch(function () {});
    }, 450);
  });
  function hookBizAuto(f) {
    var t = f.querySelector('[name=service]'), b = f.querySelector('[name=business]');
    if (t && b) t.addEventListener('change', function () { b.value = bizFor(t.value); });
  }
  // Speed: screens you opened in the last 10 minutes show at once from memory while a fresh copy loads
  // in the background; if anything changed, the screen quietly redraws (never while you are typing).
  // Any save clears the memory so the next screen is always up to date.
  var CACHE = {}, CACHE_N = 0, routePaths = {}, softTimer = null;
  var NOCACHE = /^(places|brain|tracker|location|messages|scan|team-map|media|bank|stripe|meta|transcribe|push|me$|calfeed|users|ping|gmail)/;
  function net(path, init) {
    return fetch('/crm/api/' + path, init).then(function (r) {
      if (r.status === 401) { location.replace('/crm/login'); throw new Error('signed out'); }
      return r.json().catch(function () { return { ok: false, error: 'Something went wrong.' }; });
    }).then(function (j) { if (!j.ok) throw new Error(j.error || 'Something went wrong.'); return j; });
  }
  function copy(j) { return JSON.parse(JSON.stringify(j)); }
  function softRefresh(path) {
    if (!routePaths[path]) return;
    clearTimeout(softTimer);
    softTimer = setTimeout(function () {
      var a = document.activeElement;
      if (a && view.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
      if (view.querySelector('form.dirty')) return;
      route(null, true);
    }, 120);
  }
  document.addEventListener('input', function (e) { var f = e.target && e.target.form; if (f) f.classList.add('dirty'); });
  function api(path, opts) {
    opts = opts || {};
    var isGet = !opts.method || opts.method === 'GET';
    if (isGet && curBiz() && /^(contacts\?|jobs\?|dashboard|emails|pipeline|calls|calendar|dispatch)/.test(path)) path += (path.indexOf('?') >= 0 ? '&' : '?') + 'business=' + encodeURIComponent(curBiz());
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: { 'X-CRM': '1' } };
    if (opts.body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    if (!isGet) return net(path, init).then(function (j) { CACHE = {}; return j; }, function (e) { CACHE = {}; throw e; });
    if (NOCACHE.test(path) || opts.fresh) return net(path, init);
    routePaths[path] = 1;
    var hit = CACHE[path], now = Date.now();
    if (hit && hit.data && now - hit.t < 600000) {
      if (now - hit.t > 15000 && !hit.p) {
        hit.p = net(path, init).then(function (j) { var js = JSON.stringify(j), same = js === hit.json; hit.data = j; hit.json = js; hit.t = Date.now(); hit.p = null; if (!same) softRefresh(path); }).catch(function () { hit.p = null; });
      }
      return Promise.resolve(copy(hit.data));
    }
    if (hit && hit.p) return hit.p.then(copy);
    if (++CACHE_N > 80) { CACHE = {}; CACHE_N = 0; }
    var p = net(path, init).then(function (j) { CACHE[path] = { data: j, json: JSON.stringify(j), t: Date.now() }; return j; });
    CACHE[path] = { p: p, t: 0 };
    p.catch(function () { if (CACHE[path] && !CACHE[path].data) delete CACHE[path]; });
    return p.then(copy);
  }
  function toast(msg, bad, ms) {
    var t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, ms || 2600);
  }
  function fail(e) { toast(e && e.message ? e.message : 'Something went wrong.', true); }
  function formData(f) { var d = {}; [].forEach.call(f.elements, function (el) { if (!el.name) return; d[el.name] = el.type === 'checkbox' ? el.checked : el.value; }); return d; }
  function opts(list, cur, blank) {
    return (blank ? '<option value="">' + esc(blank) + '</option>' : '') + list.map(function (o) {
      var v = Array.isArray(o) ? o[0] : o, l = Array.isArray(o) ? o[1] : o;
      return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(l) + '</option>';
    }).join('');
  }
  // Side menu groups; each page's own tab shows as a pill row on top of the page.
  var GROUPS = [
    ['pipeline', [['pipeline', 'Pipeline', '#/pipeline'], ['calls', 'Call list', '#/calls']]],
    ['contacts', [['leads', 'Leads', '#/leads'], ['customers', 'Customers', '#/customers'], ['all', 'Everyone', '#/all']]],
    ['jobs', [['jobs', 'Jobs', '#/jobs'], ['quotes', 'Quotes', '#/quotes'], ['plans', 'Plans', '#/plans'], ['dispatch', 'Dispatch', '#/dispatch']]],
    ['money', [['money', 'Overview', '#/money'], ['invoices', 'Invoices', '#/invoices'], ['bank', 'Bank', '#/bank'], ['reports', 'Reports', '#/reports'], ['pricebook', 'Price book', '#/pricebook']]],
    ['messages', [['texts', 'Texts', '#/texts'], ['emails', 'Emails', '#/emails'], ['projects', 'Projects and Potential Clients', '#/emails/projects']]],
    ['marketing', [['addleads', 'Find leads', '#/addleads'], ['ads', 'Facebook ads', '#/ads']]],
    ['team', [['tracker', 'Job tracker', '#/tracker'], ['time', 'Timesheets', '#/time'], ['map', 'Map and GPS', '#/map']]]
  ];
  var TECH_OK_TABS = ['home', 'jobs', 'invoices', 'settings', 'time'];
  function setTab(t) {
    if (t === 'scan') t = 'addleads';
    var g = null; GROUPS.forEach(function (x) { if (x[1].some(function (y) { return y[0] === t; })) g = x; });
    var key = g ? g[0] : t;
    [].forEach.call(document.querySelectorAll('[data-tab]'), function (a) { a.classList.toggle('on', a.getAttribute('data-tab') === key); });
    var st = document.getElementById('subtabs'); if (!st) return;
    var items = g ? g[1].filter(function (y) { return !(ME && ME.role === 'tech' && TECH_OK_TABS.indexOf(y[0]) < 0) && !(ME && ME.role !== 'owner' && y[0] === 'bank'); }) : [];
    st.hidden = items.length < 2;
    st.innerHTML = items.length < 2 ? '' : items.map(function (y) { return '<a href="' + y[2] + '"' + (y[0] === t ? ' class="on"' : '') + '>' + y[1] + '</a>'; }).join('');
  }
  function followTag(d) {
    if (!d) return '';
    var cls = d < today() ? 'late' : d === today() ? 'due' : 'later';
    return '<span class="tag ' + cls + '">' + (d < today() ? 'Overdue: ' : 'Follow up: ') + esc(nice(d)) + '</span>';
  }

  function contactRow(c) {
    return '<a class="row" href="#/contact/' + c.id + '">' +
      '<div class="row-main"><b>' + (c.urgent ? '<span class="urgent">URGENT</span> ' : '') + esc(c.name) + '</b>' +
      '<span class="sub">' + esc([c.company, c.service, c.phone].filter(Boolean).join(' · ')) + '</span>' +
      (c.details ? '<span class="sub clip">' + esc(c.details) + '</span>' : '') + '</div>' +
      '<div class="row-side">' + bizTag(c.business) + (c.kind === 'lead' ? '<span class="pill st-' + esc(c.status) + '">' + esc(label(LEAD_ST, c.status)) + '</span>' : '<span class="pill cust">Customer</span>') + followTag(c.follow_up) + '</div></a>';
  }
  function jobRow(j) {
    var when = j.scheduled_for ? nice(j.scheduled_for) + (j.start_time ? ' at ' + time12(j.start_time) : '') + (j.hours ? ' · ' + j.hours + ' hr' : '') : '';
    return '<a class="row" href="#/job/' + j.id + '">' +
      '<div class="row-main"><b>' + esc(j.title) + '</b><span class="sub">' + esc([j.contact_name, j.service].filter(Boolean).join(' · ')) + '</span>' +
      (when ? '<span class="sub">' + esc(when) + '</span>' : '') + (jobLoc(j) ? '<span class="sub clip">' + esc(jobLoc(j)) + '</span>' : '') + '</div>' +
      '<div class="row-side">' + bizTag(j.business) + '<span class="pill js-' + esc(j.status) + '">' + esc(label(JOB_ST, j.status)) + '</span>' + (j.amount != null ? '<span class="amt">' + money(j.amount) + '</span>' : '') + followTag(j.follow_up) + '</div></a>';
  }
  function section(title, inner, empty) { return '<section class="card"><h2>' + title + '</h2>' + (inner || '<p class="muted">' + empty + '</p>') + '</section>'; }

  // ---------- screens ----------
  function home() {
    setTab('home');
    return api('dashboard?today=' + today()).then(function (d) {
      if (d.tech) {
        var asked = false; try { asked = localStorage.getItem('jjcrm_geo_asked') === '1'; } catch (e) {}
        return Promise.all([api('tasks'), api('location')]).then(function (x) {
          view.innerHTML = '<div class="bar"><h1>My jobs</h1></div>' + (!x[1].consent && !asked ? geoConsentCard() : '') + section('Assigned to you', d.jobs.map(jobRow).join(''), 'No jobs assigned to you right now.') + tasksCard(x[0].tasks.filter(function (t) { return !t.done_at; }));
          hookTasks(home); hookGeoConsent(home);
        });
      }
      var follow = d.follow_contacts.map(contactRow).join('') + d.follow_jobs.map(jobRow).join('');
      view.innerHTML =
        '<div class="bigacts"><a class="bigbtn" href="#/import"><b>Upload leads</b><span>Spreadsheet or paste a list</span></a><a class="bigbtn alt" href="#/addleads"><b>Scan a county</b><span>Find businesses on the map</span></a><a class="bigbtn alt" href="#/tracker"><b>Job tracker</b><span>Map, ETA, who is on the way</span></a><a class="bigbtn alt" href="#/new/lead"><b>+ Add a lead</b><span>One person or business</span></a></div>' +
        '<div id="agentcard"></div>' +
        tasksCard(d.tasks || []) +
        '<div class="stats">' +
        '<a class="stat" href="#/leads"><b>' + d.counts.open_leads + '</b><span>Open leads</span></a>' +
        '<a class="stat" href="#/jobs/quote"><b>' + money(d.money.quoted) + '</b><span>' + d.money.quotes + ' open quotes</span></a>' +
        '<a class="stat" href="#/jobs/owed"><b>' + money(d.money.owed) + '</b><span>Owed on ' + d.money.owed_jobs + ' jobs</span></a>' +
        '<a class="stat" href="#/jobs/paid"><b>' + money(d.money.paid_month) + '</b><span>Paid this month</span></a></div>' +
        (d.texts.length ? '<section class="card"><h2>Texts ready to send</h2>' + d.texts.map(function (t, i) {
          return '<div class="textq"><div class="note-h"><span><b class="nk">' + esc(t.automation || 'Text') + '</b> to ' + esc(t.contact_name) + '</span></div><p>' + esc(t.body) + '</p><div class="acts"><button class="btn solid sm" data-send="' + i + '">Send from my phone</button><button class="btn sm" data-skip="' + t.id + '">Skip</button></div></div>';
        }).join('') + '<p class="muted small">Send opens your messages app with the text filled in. You tap send.</p></section>' : '') +
        (d.overdue && d.overdue.n || d.done_unbilled ? '<section class="card"><h2>Money to collect</h2><div class="acts">' + (d.overdue.n ? '<a class="btn solid" href="#/invoices/overdue">' + d.overdue.n + ' overdue: ' + money(d.overdue.total) + '</a>' : '') + (d.done_unbilled ? '<a class="btn" href="#/invoices/open">' + d.done_unbilled + ' finished job' + (d.done_unbilled > 1 ? 's' : '') + ' not billed</a>' : '') + '</div></section>' : '') +
        (d.reviews_due && d.reviews_due.length ? '<section class="card"><h2>Ask for a review</h2><p class="muted small">Paid in the last 3 weeks and not asked yet.</p>' + d.reviews_due.map(function (c, i) {
          return '<div class="row"><div class="row-main"><a href="#/contact/' + c.id + '"><b>' + esc(c.company && c.company !== c.name ? c.company : c.name) + '</b></a><span class="sub">Paid ' + esc(when(c.paid_at)) + '</span></div><div class="row-side">' + (c.phone ? '<button class="btn sm" data-rv="' + i + '" data-via="text">Text</button>' : '') + (c.email ? '<button class="btn sm" data-rv="' + i + '" data-via="email">Email</button>' : '') + '<button class="btn sm" data-rvskip="' + c.id + '">Skip</button></div></div>';
        }).join('') + '</section>' : '') +
        section('Follow up today', follow, 'Nothing due. You are caught up.') +
        section('New leads', d.new_leads.map(contactRow).join(''), 'No new leads right now. Requests from the website land here.') +
        section('Coming up', d.upcoming.map(jobRow).join(''), 'No jobs on the schedule yet.') +
        '<a class="leadbar" href="#/addleads">Add leads / Scrape data</a>';
      [].forEach.call(view.querySelectorAll('[data-send]'), function (b) { b.addEventListener('click', function () { sendText(d.texts[+b.getAttribute('data-send')], function () { setTimeout(home, 800); }); }); });
      [].forEach.call(view.querySelectorAll('[data-skip]'), function (b) { b.addEventListener('click', function () { api('texts/' + b.getAttribute('data-skip'), { method: 'POST', body: { status: 'skipped' } }).then(home).catch(fail); }); });
      fillAgentCard();
      hookTasks(home);
      [].forEach.call(view.querySelectorAll('[data-rv]'), function (b) { b.addEventListener('click', function () {
        api('settings').then(function (st) {
          if (!st.review_link) { toast('Add your Google review link in Settings first.', true); location.hash = '#/settings'; return; }
          return askReview(d.reviews_due[+b.getAttribute('data-rv')], b.getAttribute('data-via'), st.review_link, home);
        }).catch(fail); }); });
      [].forEach.call(view.querySelectorAll('[data-rvskip]'), function (b) { b.addEventListener('click', function () { api('contacts/' + b.getAttribute('data-rvskip') + '/review', { method: 'POST', body: { via: 'skip' } }).then(home).catch(fail); }); });
    });
  }

  function contacts(kind, status, q, trade) {
    setTab(kind === 'customer' ? 'customers' : kind === 'lead' ? 'leads' : 'all');
    var qs = 'contacts?kind=' + kind + (status ? '&status=' + status : '') + (q ? '&q=' + encodeURIComponent(q) : '') + (trade ? '&service=' + encodeURIComponent(trade) : '');
    return Promise.all([api(qs), trades()]).then(function (r) { var d = r[0];
      var chips = kind === 'lead' ? '<div class="chips">' + [['', 'Open'], ['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost'], ['prospect', 'Prospects'], ['all', 'All']].map(function (s) {
        return '<a class="chip' + ((status || '') === s[0] ? ' on' : '') + '" href="#/leads' + (s[0] ? '/' + s[0] : '') + '">' + s[1] + '</a>';
      }).join('') + '</div>' : '';
      var tabs = '';
      view.innerHTML = '<div class="bar"><h1>' + (kind === 'lead' ? 'Leads' : kind === 'customer' ? 'Customers' : 'Everyone') + '</h1><a class="btn solid sm" href="#/new/' + (kind || 'lead') + '">+ New ' + (kind === 'customer' ? 'customer' : 'lead') + '</a></div>' + tabs +
        '<form class="search"><input type="search" name="q" placeholder="Search name, phone, email, address" value="' + esc(q || '') + '">' + tradeFilter(trade, kind === 'lead' ? '#/leads' + (status ? '/' + status : '') : kind === 'customer' ? '#/customers' : '#/all') + '</form>' + chips +
        (kind === 'lead' && !status ? '<p class="muted small pad">Customers are under Customers. Cold emails and prospects show under Prospects or Everyone.</p>' : '') +
        '<p class="muted pad small">' + d.contacts.length + (d.contacts.length === 500 ? '+' : '') + ' shown</p>' +
        '<section class="card list">' + (d.contacts.map(contactRow).join('') || '<p class="muted">Nobody here yet.</p>') + '</section>';
      view.querySelector('.search').addEventListener('submit', function (e) {
        e.preventDefault(); var v = e.target.q.value.trim();
        contacts(kind, status, v, trade).catch(fail);
      });
      hookTradeFilter();
    });
  }

  function contactForm(c, kind) {
    c = c || { kind: kind || 'lead', status: 'new' };
    return '<form class="card form" id="cform">' +
      '<label>Name<input name="name" required maxlength="120" value="' + esc(c.name) + '"></label>' +
      '<label>Company (optional)<input name="company" maxlength="120" value="' + esc(c.company) + '"></label>' +
      '<div class="two"><label>Phone<input name="phone" type="tel" inputmode="tel" maxlength="40" value="' + esc(c.phone) + '"></label>' +
      '<label>Email<input name="email" type="email" maxlength="160" value="' + esc(c.email) + '"></label></div>' +
      '<label>Address or location<input name="address" maxlength="240" value="' + esc(c.address) + '"></label>' +
      '<div class="two">' + tradeField(c.service) + bizField(c.business, c.service) + '</div><div class="two">' +
      '<label>Came from<select name="source">' + opts(SOURCES.indexOf(c.source) < 0 && c.source ? SOURCES.concat([c.source]) : SOURCES, c.source, 'Pick one') + '</select></label></div>' +
      '<div class="two"><label>Type<select name="kind">' + opts([['lead', 'Lead'], ['customer', 'Customer']], c.kind) + '</select></label>' +
      '<label>Lead status<select name="status">' + opts(LEAD_ST, c.status) + '</select></label></div>' +
      '<label>What they need<textarea name="details" rows="3" maxlength="2000">' + esc(c.details) + '</textarea></label>' +
      '<label>Follow up on<input name="follow_up" type="date" value="' + esc(c.follow_up) + '"></label>' +
      '<label class="check"><input type="checkbox" name="urgent"' + (c.urgent ? ' checked' : '') + '> Urgent</label>' +
      (c.id ? '' : '<label>First note (optional)<textarea name="note" rows="2" maxlength="4000" placeholder="What was said on the call..."></textarea></label>') +
      '<button class="btn solid wide" type="submit">' + (c.id ? 'Save changes' : 'Save') + '</button></form>';
  }

  function newContact(kind) {
    setTab(kind === 'customer' ? 'customers' : kind === 'lead' ? 'leads' : 'all');
    return trades().then(function () {
    view.innerHTML = '<div class="bar"><h1>New ' + (kind === 'customer' ? 'customer' : 'lead') + '</h1></div>' + contactForm(null, kind);
    var f = document.getElementById('cform');
    hookBizAuto(f);
    f.querySelector('[name=follow_up]').value = today();
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      api('contacts', { method: 'POST', body: formData(f) }).then(function (j) { toast('Saved'); location.hash = '#/contact/' + j.id; }).catch(fail);
    });
    });
  }

  function newMenu() {
    setTab('');
    view.innerHTML = '<div class="bar"><h1>Add</h1></div><section class="card menu">' +
      '<a class="btn solid wide" href="#/new/lead">New lead</a><a class="btn wide" href="#/new/customer">New customer</a><a class="btn wide" href="#/newjob">New job or quote</a><a class="btn wide" href="#/import">Upload a list of leads</a></section>';
    return Promise.resolve();
  }

  function contact(id, editing) {
    return Promise.all([api('contacts/' + id), trades()]).then(function (r) { var d = r[0];
      var c = d.contact;
      setTab(c.kind === 'customer' ? 'customers' : 'leads');
      if (editing) {
        view.innerHTML = '<div class="bar"><h1>Edit ' + esc(c.name) + '</h1><a class="btn sm" href="#/contact/' + c.id + '">Cancel</a></div>' + contactForm(c) +
          '<section class="card"><button class="btn danger wide" id="del">Delete this ' + (c.kind === 'lead' ? 'lead' : 'customer') + '</button></section>';
        var f = document.getElementById('cform');
        f.addEventListener('submit', function (e) {
          e.preventDefault();
          api('contacts/' + c.id, { method: 'PUT', body: formData(f) }).then(function () { toast('Saved'); location.hash = '#/contact/' + c.id; }).catch(fail);
        });
        document.getElementById('del').addEventListener('click', function () {
          if (!confirm('Delete ' + c.name + ' with all their jobs and notes? This cannot be undone.')) return;
          api('contacts/' + c.id, { method: 'DELETE' }).then(function () { toast('Deleted'); location.hash = c.kind === 'lead' ? '#/leads' : '#/customers'; }).catch(fail);
        });
        return;
      }
      var acts = '';
      if (c.phone) acts += '<a class="btn solid" data-log="Called" href="tel:' + esc(tel(c.phone)) + '">Call</a><a class="btn" data-log="Texted" href="sms:' + esc(tel(c.phone)) + '">Text / iMessage</a>' +
        '<a class="btn" data-log="FaceTime call" href="facetime:' + esc(tel(c.phone)) + '">FaceTime</a><a class="btn" data-log="FaceTime audio call" href="facetime-audio:' + esc(tel(c.phone)) + '">FaceTime audio</a>';
      if (c.phone) acts += '<a class="btn" href="#/texts/' + c.id + '">Business texts</a>';
      acts += '<a class="btn" target="_blank" rel="noopener" href="' + esc(gmailSearch(c)) + '">Past emails</a>';
      if (c.address) acts += '<a class="btn" target="_blank" rel="noopener" href="https://maps.google.com/?q=' + encodeURIComponent(c.address) + '">Map</a>';
      var statusChips = c.kind === 'lead' ? (c.status === 'outreach' || c.status === 'prospect' ? '<button class="btn solid wide" id="topipe">Move to pipeline</button>' : '') + '<div class="chips st">' + PIPE_ST.map(function (s) {
        return '<button class="chip' + (c.status === s[0] ? ' on' : '') + '" data-st="' + s[0] + '">' + s[1] + '</button>';
      }).join('') + '</div>' : '';
      view.innerHTML =
        '<div class="bar"><h1>' + (c.urgent ? '<span class="urgent">URGENT</span> ' : '') + esc(c.name) + '</h1><span class="acts">' + (ME.role !== 'tech' ? '<button class="btn sm" id="projtog">' + (c.project ? 'In Projects ✓' : 'Add to Projects') + '</button>' : '') + '<a class="btn sm" href="#/contact/' + c.id + '/edit">Edit</a></span></div>' +
        '<section class="card">' +
        '<p class="kv">' + (c.kind === 'lead' ? '<span class="pill st-' + esc(c.status) + '">' + esc(label(LEAD_ST, c.status)) + ' lead</span>' : '<span class="pill cust">Customer</span>') +
        ' ' + bizTag(c.business) + (c.service ? ' <span class="pill">' + esc(c.service) + '</span>' : '') + (c.source ? ' <span class="muted small">from ' + esc(c.source) + '</span>' : '') + '</p>' +
        (c.company ? '<p><b>' + esc(c.company) + '</b></p>' : '') +
        (c.phone ? '<p>' + esc(c.phone) + '</p>' : '') + (c.email ? '<p>' + esc(c.email) + '</p>' : '') + (c.address ? '<p>' + esc(c.address) + '</p>' : '') +
        (c.details ? '<p class="details">' + esc(c.details) + '</p>' : '') +
        (acts ? '<div class="acts">' + acts + '</div>' : '') + statusChips +
        (c.kind === 'lead' ? '<button class="btn wide" id="mkcust">Make them a customer</button>' : '') +
        (c.phone && !d.limited ? '<div class="optin"><label class="check"><input type="checkbox" id="optin"' + (c.sms_opt_in === 1 ? ' checked' : '') + (c.sms_opt_in === 0 ? ' disabled' : '') + '> Agreed to get texts about their jobs</label><span class="muted small">' + (c.sms_opt_in === 0 ? 'Replied STOP' + (c.sms_opt_at ? ' on ' + esc(when(c.sms_opt_at)) : '') + '. Only they can turn texts back on, by texting START.' : c.sms_opt_in === 1 ? esc(c.sms_opt_source || '') + (c.sms_opt_at ? ', ' + esc(when(c.sms_opt_at)) : '') : 'Tick only when they said yes, in person, on a call or on the website form.') + '</span></div>' : '') + '</section>' +
        '<section class="card"><h2>Follow up</h2><div class="follow"><input type="date" id="fu" value="' + esc(c.follow_up) + '">' +
        '<button class="chip" data-fu="1">Tomorrow</button><button class="chip" data-fu="3">3 days</button><button class="chip" data-fu="7">1 week</button><button class="chip" data-fu="">Clear</button></div>' +
        (c.follow_up ? '<p>' + followTag(c.follow_up) + '</p>' : '<p class="muted small">No follow-up set.</p>') + '</section>' +
        (c.email ? '<section class="card"><h2>Email ' + esc(c.name) + '</h2><form id="eform" class="form email-bar"><label>Subject<input name="su" maxlength="200"></label><label>Message<textarea name="body" rows="4" maxlength="8000" placeholder="Write your email..."></textarea></label><div class="acts"><button class="btn solid" type="submit" name="via" value="gmail">Open in Gmail to send</button><button class="btn" type="button" id="emailapp">Open in my mail app</button></div><p class="muted small">It opens filled in from your address. You press Send there, and a copy lands here in Notes.</p></form></section>' : '') +
        (d.photos && d.photos.length ? '<section class="card"><h2>Photos they sent</h2><div class="phgrid">' + d.photos.map(function (x) {
          return '<figure class="ph"><a href="/crm/api/leadphoto/' + x.id + '" target="_blank" rel="noopener"><img loading="lazy" src="/crm/api/leadphoto/' + x.id + '" alt="Photo from their request"></a><figcaption>' + esc(['From their request', when(x.created_at)].join(' · ')) + '</figcaption></figure>';
        }).join('') + '</div></section>' : '') +
        '<section class="card"><div class="bar"><h2>Jobs and quotes</h2><span class="acts"><a class="btn sm" href="#/plan/new/' + c.id + '">+ Plan</a><a class="btn solid sm" href="#/newjob/' + c.id + '">+ New job or quote</a></span></div>' +
        (d.jobs.map(jobRow).join('') || '<p class="muted">No jobs yet.</p>') + '</section>' +
        (d.quotes ? '<section class="card"><div class="bar"><h2>Quotes</h2><button class="btn sm" id="mkq">+ New quote</button></div>' + (d.quotes.map(function (q) { return '<a class="row" href="#/quote/' + q.id + '"><div class="row-main"><b>' + esc(q.number) + '</b></div><div class="row-side">' + qPill(q) + '<span class="amt">' + qRange(q) + '</span></div></a>'; }).join('') || '<p class="muted">No quotes yet.</p>') + '</section>' +
          '<section class="card"><h2>Their customer page</h2><p class="muted small">One private link where ' + esc(String(c.name).split(' ')[0]) + ' sees their quotes, visits and invoices, approves quotes and asks for new work. Requests land here in Notes with a follow-up for today.</p>' +
          '<div class="acts"><button class="btn" id="pcopy">' + (d.portal ? 'Copy the link' : 'Make the link') + '</button>' + (c.phone ? '<button class="btn" id="ptext">Text it</button>' : '') + (c.email ? '<button class="btn" id="pmail">Email it</button>' : '') +
          (d.portal ? '<a class="btn" target="_blank" rel="noopener" href="' + esc(portalLink(d.portal)) + '">See what they see</a><button class="btn" id="poff">Turn the link off</button>' : '') + '</div></section>' : '') +
        '<section class="card"><h2>Notes</h2><form id="nform" class="note-form"><textarea name="body" rows="3" maxlength="4000" placeholder="Add a note: what was said, what was promised..." required></textarea><button class="btn solid" type="submit">Add note</button></form>' +
        '<div class="notes">' + (d.notes.map(function (n) {
          return '<div class="note' + (n.kind ? ' nk-' + esc(n.kind) : '') + '"><div class="note-h"><span>' + (n.kind && NOTE_KIND[n.kind] ? '<b class="nk">' + esc(NOTE_KIND[n.kind]) + '</b> ' : '') + esc(when(n.created_at)) + (n.author ? ' · ' + esc(n.author) : '') + (n.job_title ? ' · ' + esc(n.job_title) : '') + '</span><button class="x" data-del="' + n.id + '" aria-label="Delete note">×</button></div><p>' + esc(n.body) + '</p></div>';
        }).join('') || '<p class="muted">No notes yet.</p>') + '</div></section>' +
        '<p class="muted small pad">Added ' + esc(when(c.created_at)) + '</p>';

      function put(body, msg) { return api('contacts/' + c.id, { method: 'PUT', body: body }).then(function () { toast(msg || 'Saved'); return contact(c.id); }).catch(fail); }
      [].forEach.call(view.querySelectorAll('[data-st]'), function (b) { b.addEventListener('click', function () { put({ status: b.getAttribute('data-st') }); }); });
      var oi = document.getElementById('optin');
      if (oi) oi.addEventListener('change', function () {
        var how = oi.checked ? prompt('How did they agree? For example: said yes on the phone, Dec 19.', 'Said yes in person') : 'Unticked by ' + (ME.name || 'staff');
        if (how === null) { oi.checked = !oi.checked; return; }
        put({ sms_opt_in: oi.checked ? 1 : null, sms_opt_source: how }, oi.checked ? 'Marked as agreed to texts' : 'Unmarked');
      });
      var tp = document.getElementById('topipe'); if (tp) tp.addEventListener('click', function () { put({ status: 'contacted' }, 'On the pipeline'); });
      var pjt = document.getElementById('projtog'); if (pjt) pjt.addEventListener('click', function () { pjt.disabled = true; api('contacts/' + c.id + '/project', { method: 'PUT', body: { on: !c.project } }).then(function () { toast(c.project ? 'Taken out of Projects' : 'Added to Projects and Potential Clients'); route(); }).catch(function (e) { pjt.disabled = false; fail(e); }); });
      var mq = document.getElementById('mkq'); if (mq) mq.addEventListener('click', function () { mq.disabled = true; makeQuote({ contact_id: c.id }).catch(function (e) { mq.disabled = false; fail(e); }); });
      function getPortal() { return d.portal ? Promise.resolve(d.portal) : api('contacts/' + c.id + '/portal', { method: 'POST' }).then(function (r) { d.portal = r.token; return r.token; }); }
      var pmsg = function (tok) { return 'Hi ' + String(c.name).split(' ')[0] + ', here is your own page with J&J. You can see your quotes, visits and invoices, and ask us for new work: ' + portalLink(tok) + '\n\nThank you,\nJaden'; };
      var pc = document.getElementById('pcopy'); if (pc) pc.addEventListener('click', function () { getPortal().then(function (tok) { var l = portalLink(tok); if (navigator.clipboard) return navigator.clipboard.writeText(l).then(function () { toast('Link copied'); setTimeout(function () { contact(c.id); }, 500); }).catch(function () { prompt('Copy this link', l); }); prompt('Copy this link', l); }).catch(fail); });
      var ptx = document.getElementById('ptext'); if (ptx) ptx.addEventListener('click', function () { getPortal().then(function (tok) { logNote('Customer page link sent by text.', 'text_out').catch(function () {}); location.href = smsLink(c.phone, pmsg(tok)); }).catch(fail); });
      var pml = document.getElementById('pmail'); if (pml) pml.addEventListener('click', function () { getPortal().then(function (tok) { logNote('Customer page link sent by email.', 'email_draft').catch(function () {}); window.open('https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(c.email) + '&su=' + encodeURIComponent('Your J&J page') + '&body=' + encodeURIComponent(pmsg(tok)), '_blank', 'noopener'); }).catch(fail); });
      var pof = document.getElementById('poff'); if (pof) pof.addEventListener('click', function () { if (!confirm('Turn the link off? The old link stops working. You can make a new one later.')) return; api('contacts/' + c.id + '/portal', { method: 'DELETE' }).then(function () { toast('Link turned off'); return contact(c.id); }).catch(fail); });
      var mk = document.getElementById('mkcust'); if (mk) mk.addEventListener('click', function () { put({ kind: 'customer', status: 'won' }, 'Now a customer'); });
      document.getElementById('fu').addEventListener('change', function (e) { put({ follow_up: e.target.value }, 'Follow-up set'); });
      [].forEach.call(view.querySelectorAll('[data-fu]'), function (b) { b.addEventListener('click', function () { var n = b.getAttribute('data-fu'); put({ follow_up: n === '' ? '' : today(+n) }, n === '' ? 'Follow-up cleared' : 'Follow-up set'); }); });
      function logNote(body, kind) { return api('contacts/' + c.id + '/notes', { method: 'POST', body: { body: body, kind: kind } }); }
      [].forEach.call(view.querySelectorAll('[data-log]'), function (a) { a.addEventListener('click', function () { logNote(a.getAttribute('data-log') + ' ' + (c.phone || ''), 'call_out').catch(function () {}); }); });
      var ef = document.getElementById('eform');
      if (ef) {
        var sendMail = function (gmail) {
          var su = ef.elements.namedItem('su').value, bd = ef.elements.namedItem('body').value;
          if (!su && !bd) { toast('Write a subject or message first.', true); return; }
          var url = gmail ? 'https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(c.email) + '&su=' + encodeURIComponent(su) + '&body=' + encodeURIComponent(bd)
            : 'mailto:' + encodeURIComponent(c.email) + '?subject=' + encodeURIComponent(su) + '&body=' + encodeURIComponent(bd);
          if (gmail) window.open(url, '_blank', 'noopener'); else location.href = url;
          logNote('Subject: ' + su + '\n\n' + bd, 'email_draft').then(function () { ef.reset(); setTimeout(function () { contact(c.id); }, 600); }).catch(fail);
        };
        ef.addEventListener('submit', function (e) { e.preventDefault(); sendMail(true); });
        document.getElementById('emailapp').addEventListener('click', function () { sendMail(false); });
      }
      var nf = document.getElementById('nform');
      nf.addEventListener('submit', function (e) {
        e.preventDefault();
        api('contacts/' + c.id + '/notes', { method: 'POST', body: { body: nf.elements.namedItem('body').value } }).then(function () { toast('Note added'); return contact(c.id); }).catch(fail);
      });
      [].forEach.call(view.querySelectorAll('[data-del]'), function (b) {
        b.addEventListener('click', function () { if (!confirm('Delete this note?')) return; api('notes/' + b.getAttribute('data-del'), { method: 'DELETE' }).then(function () { return contact(c.id); }).catch(fail); });
      });
    });
  }

  function jobForm(j, clients, users) {
    return '<form class="card form" id="jform">' +
      (clients ? '<label>Client<select name="contact_id" required>' + opts(clients.map(function (c) { return [String(c.id), c.name + (c.company && c.company !== c.name ? ' (' + c.company + ')' : '')]; }), String(j.contact_id || ''), 'Pick the client') + '</select></label><p class="muted small">Not in the list? <a href="#/new/customer">Add them first</a>.</p>' : '') +
      '<label>Work (short title)<input name="title" required maxlength="160" placeholder="Replace starter on F-150" value="' + esc(j.title) + '"></label>' +
      '<div class="two"><label>Price ($)<input name="amount" inputmode="decimal" maxlength="14" value="' + esc(j.amount == null ? '' : j.amount) + '"></label>' +
      '<label>Status<select name="status">' + opts(JOB_ST, j.status || 'quote') + '</select></label></div>' +
      '<div class="two">' + tradeField(j.service) + bizField(j.business, j.service) + '</div>' +
      (users && users.length ? '<label>Assigned to<select name="assigned_to">' + opts(users.map(function (u) { return [String(u.id), u.name]; }), String(j.assigned_to || ''), 'Nobody yet') + '</select></label>' : '') +
      '<div class="two"><label>Date<input name="scheduled_for" type="date" value="' + esc(j.scheduled_for) + '"></label>' +
      '<label>Start time<input name="start_time" type="time" value="' + esc(j.start_time) + '"></label></div>' +
      '<div class="two"><label>Hours<input name="hours" inputmode="decimal" maxlength="6" placeholder="e.g. 3" value="' + esc(j.hours == null ? '' : j.hours) + '"></label>' +
      '<label>Follow up on<input name="follow_up" type="date" value="' + esc(j.follow_up) + '"></label></div>' +
      '<label>Service location<input name="location" maxlength="240" placeholder="' + esc(j.contact_address || 'Address, marina, plant...') + '" value="' + esc(j.location) + '"></label>' +
      '<p class="muted small">Leave it empty to use the client\'s address.</p>' +
      '<label>Work details (parts, scope, what was agreed)<textarea name="details" rows="4" maxlength="4000">' + esc(j.details) + '</textarea></label>' +
      '<button class="btn solid wide" type="submit">' + (j.id ? 'Save changes' : 'Save job') + '</button></form>';
  }

  function newJob(cid) {
    setTab('jobs');
    var load = cid ? api('contacts/' + cid).then(function (d) { return { c: d.contact }; }) : api('clients').then(function (d) { return { clients: d.clients }; });
    return Promise.all([load, trades(), teamList()]).then(function (r) {
      var x = r[0], team = r[2];
      if (x.clients && !x.clients.length) { view.innerHTML = '<section class="card"><p>Add a customer or lead first, then add their job.</p><a class="btn solid" href="#/new/customer">New customer</a></section>'; return; }
      view.innerHTML = '<div class="bar"><h1>New job' + (x.c ? ' for ' + esc(x.c.name) : '') + '</h1><a class="btn sm" href="' + (x.c ? '#/contact/' + cid : '#/jobs') + '">Cancel</a></div>' +
        jobForm(x.c ? { service: x.c.service, contact_address: x.c.address } : {}, x.clients, team);
      var f = document.getElementById('jform');
      if (x.c) f.querySelector('[name=business]').value = x.c.business || bizFor(x.c.service);
      hookBizAuto(f);
      f.addEventListener('submit', function (e) {
        e.preventDefault(); var b = formData(f); if (cid) b.contact_id = cid;
        api('jobs', { method: 'POST', body: b }).then(function (j) { toast('Job saved'); location.hash = '#/job/' + j.id; }).catch(fail);
      });
    });
  }

  function job(id, editing) {
    return Promise.all([api('jobs/' + id), trades(), teamList()]).then(function (r) {
      var d = r[0], j = d.job, team = r[2], tech = ME.role === 'tech'; setTab('jobs');
      if (editing) {
        view.innerHTML = '<div class="bar"><h1>Edit job</h1><a class="btn sm" href="#/job/' + j.id + '">Cancel</a></div>' + jobForm(j, null, team) +
          '<section class="card"><button class="btn danger wide" id="del">Delete this job</button></section>';
        var f = document.getElementById('jform');
        f.addEventListener('submit', function (e) {
          e.preventDefault();
          api('jobs/' + j.id, { method: 'PUT', body: formData(f) }).then(function () { toast('Saved'); location.hash = '#/job/' + j.id; }).catch(fail);
        });
        document.getElementById('del').addEventListener('click', function () {
          if (!confirm('Delete this job? Its notes stay on the client.')) return;
          api('jobs/' + j.id, { method: 'DELETE' }).then(function () { toast('Deleted'); location.hash = '#/contact/' + j.contact_id; }).catch(fail);
        });
        return;
      }
      var loc = jobLoc(j);
      var whenTxt = j.scheduled_for ? nice(j.scheduled_for) + (j.start_time ? ', ' + time12(j.start_time) : '') : 'Not scheduled yet';
      view.innerHTML = '<div class="bar"><h1>' + esc(j.title) + '</h1>' + (tech ? '' : '<a class="btn sm" href="#/job/' + j.id + '/edit">Edit</a>') + '</div>' +
        '<section class="card"><div class="facts">' +
        '<div><span>Client</span><a href="#/contact/' + j.contact_id + '"><b>' + esc(j.contact_name) + '</b></a>' + (j.contact_company && j.contact_company !== j.contact_name ? '<small>' + esc(j.contact_company) + '</small>' : '') + '</div>' +
        '<div><span>Price</span><b>' + (j.amount != null ? money(j.amount) : 'Not set') + '</b></div>' +
        '<div><span>Time</span><b>' + esc(whenTxt) + '</b>' + (j.hours ? '<small>' + esc(j.hours) + ' hours</small>' : '') + '</div>' +
        '<div><span>Trade</span><b>' + esc(j.service || 'Not set') + '</b><small>' + esc(j.business || '') + '</small></div>' +
        '<div><span>Assigned to</span><b>' + esc(j.assigned_name || 'Nobody yet') + '</b></div></div>' +
        '<p class="kv"><span class="pill js-' + esc(j.status) + '">' + esc(label(JOB_ST, j.status)) + '</span></p>' +
        (j.follow_up ? '<p>' + followTag(j.follow_up) + '</p>' : '') +
        '<h2>Work</h2>' + (j.details ? '<p class="details">' + esc(j.details) + '</p>' : '<p class="muted">No work details yet. Tap Edit to add them.</p>') +
        '<div class="acts">' + (j.contact_phone ? '<a class="btn solid" href="tel:' + esc(tel(j.contact_phone)) + '">Call</a><a class="btn" href="sms:' + esc(tel(j.contact_phone)) + '">Text</a>' : '') +
        (loc ? '<a class="btn" target="_blank" rel="noopener" href="' + esc(mapsDir(loc)) + '">Directions</a>' : '') + (j.contact_phone ? '<button class="btn" id="omw">On my way text</button>' : '') + '</div>' +
        '<h2>Move it along</h2><div class="chips st">' + JOB_ST.filter(function (s) { return !tech || ['scheduled', 'in_progress', 'done'].indexOf(s[0]) >= 0; }).map(function (s) { return '<button class="chip' + (j.status === s[0] ? ' on' : '') + '" data-js="' + s[0] + '">' + s[1] + '</button>'; }).join('') + '</div></section>' +
        '<section class="card"><h2>Billing</h2>' + ((d.invoices || []).map(function (v) {
          return '<a class="row" href="#/invoice/' + v.id + '"><div class="row-main"><b>' + esc(v.number) + '</b><span class="sub">' + esc(v.status === 'paid' ? 'Paid' : v.due_date ? 'Due ' + nice(v.due_date) : '') + '</span></div><div class="row-side"><span class="pill inv-' + invState(v) + '">' + esc(invState(v) === 'overdue' ? 'Overdue' : label(INV_ST, v.status)) + '</span><span class="amt">' + money(v.total) + '</span></div></a>'; }).join('') || '<p class="muted">No invoice yet.</p>') +
          ((d.quotes || []).map(function (q) { return '<a class="row" href="#/quote/' + q.id + '"><div class="row-main"><b>Quote ' + esc(q.number) + '</b></div><div class="row-side">' + qPill(q) + '<span class="amt">' + qRange(q) + '</span></div></a>'; }).join('')) +
          (!tech && j.status === 'quote' && !(d.quotes || []).some(function (q) { return q.status === 'draft' || q.status === 'sent'; }) ? '<button class="btn wide" id="mkq">Make a quote to send</button>' : '') +
          ((d.invoices || []).some(function (v) { return v.status !== 'void' && v.status !== 'cancelled'; }) ? '' : '<button class="btn solid wide" id="mkinv">Make invoice</button>') + '</section>' +
        '<section class="card"><div class="bar"><h2>Photos</h2><label class="btn solid sm">Add photo<input type="file" accept="image/*" capture="environment" id="phin" hidden multiple></label></div><div id="phbox"><p class="muted small">Loading photos...</p></div><p class="muted small">Tap Ask Jarvis on a photo for a breakdown of what it shows and what to check next. It is a second opinion, so check it yourself.</p></section>' +
        (function () {
          var cl = []; try { cl = JSON.parse(j.checklist || '[]') || []; } catch (e) {}
          var doneN = cl.filter(function (x) { return x.d; }).length;
          return '<section class="card"><div class="bar"><h2>Checklist</h2>' + (cl.length ? '<span class="muted small">' + doneN + ' of ' + cl.length + ' done</span>' : '') + '</div>' +
            (cl.length ? '<div class="clist' + (tech ? ' one' : '') + '">' + cl.map(function (x, i) { return '<label class="check"><input type="checkbox" data-cl="' + i + '"' + (x.d ? ' checked' : '') + '> <span>' + esc(x.t) + '</span></label>' + (tech ? '' : '<button class="x" data-clrm="' + i + '" aria-label="Remove item">×</button>'); }).join('') + '</div>' : '<p class="muted small">No checklist yet.</p>') +
            (tech ? '' : '<form id="clf" class="note-form"><input name="t" maxlength="120" placeholder="Add a step, like Photo of the old part" required><button class="btn sm" type="submit">Add</button></form>' + (cl.length ? '' : '<button class="btn sm" id="clstd">Use the standard list for ' + esc(clKind(j)) + '</button>')) + '</section>';
        })() +
        tripCard(j) +
        (function () {
          var mine = d.my_timer, here = mine && mine.job_id === j.id, tot = (d.time || []).reduce(function (x, t) { return x + (t.minutes || 0); }, 0);
          return '<section class="card"><h2>Time on this job</h2>' +
            (here ? '<p><b>Your timer is running</b> since ' + esc(when(mine.started_at)) + '.</p><button class="btn solid wide" id="clkout">Stop timer</button>'
              : '<button class="btn solid wide" id="clkin">Start timer</button>' + (mine ? '<p class="muted small">Your timer is running on another job. Starting here stops that one.</p>' : '')) +
            ((d.time || []).length ? '<div class="facts">' + d.time.map(function (t) { return '<div><span>' + esc(t.user_name) + (t.running_since ? ' (running)' : '') + '</span><b>' + hrs(t.minutes) + '</b><small>' + t.visits + ' visit' + (t.visits > 1 ? 's' : '') + '</small></div>'; }).join('') + '</div><p class="muted small">Total ' + hrs(tot) + '. <a href="#/time">See timesheets</a></p>' : '<p class="muted small">No time logged yet.</p>') + '</section>';
        })() +
        (function () {
          var costs = d.costs || [], sum = costs.reduce(function (x, k) { return x + (k.amount || 0); }, 0);
          return '<section class="card"><h2>Parts and costs</h2>' + (costs.length ? costs.map(function (k) {
            return '<div class="row"><div class="row-main"><b>' + esc(k.description) + '</b><span class="sub">' + esc([k.kind, k.by_name, when(k.created_at)].filter(Boolean).join(' · ')) + '</span></div><div class="row-side"><span class="amt">' + money(k.amount) + '</span>' + (tech ? '' : '<button class="x" data-rmcost="' + k.id + '" aria-label="Remove cost">×</button>') + '</div></div>';
          }).join('') : '<p class="muted small">No parts or costs logged yet.</p>') +
            (!tech && j.amount != null ? '<p class="kv">Price ' + money(j.amount) + ' − costs ' + money(sum) + ' = <b>profit ' + money(j.amount - sum) + '</b>' + (j.amount ? ' (' + Math.round((j.amount - sum) / j.amount * 100) + '%)' : '') + '</p>' : costs.length ? '<p class="kv">Costs ' + money(sum) + '</p>' : '') +
            '<form id="costf" class="costf"><select name="kind">' + opts([['parts', 'Parts'], ['materials', 'Materials'], ['labor', 'Helper labor'], ['equipment', 'Equipment rental'], ['other', 'Other']], 'parts') + '</select><input name="description" maxlength="200" placeholder="What, like brake pads from O\'Reilly" required><input name="amount" inputmode="decimal" maxlength="12" placeholder="$" required><button class="btn sm" type="submit">Add</button></form></section>';
        })() +
        '<section class="card"><h2>Service location</h2>' + (loc ? '<p>' + esc(loc) + (j.location ? '' : ' <span class="muted small">(client address)</span>') + '</p>' +
          '<iframe class="map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="Map" src="https://www.google.com/maps?q=' + encodeURIComponent(loc) + '&output=embed"></iframe>' +
          '<a class="btn wide" target="_blank" rel="noopener" href="' + esc(mapsQ(loc)) + '">Open in Google Maps</a>'
          : '<p class="muted">No location yet. Tap Edit to add one.</p>') + '</section>' +
        '<section class="card"><h2>Job notes</h2><form id="nform" class="note-form"><textarea name="body" rows="3" maxlength="4000" required placeholder="Parts ordered, time on site, what is left..."></textarea><button class="btn solid" type="submit">Add note</button></form>' +
        '<div class="notes">' + (d.notes.map(function (n) { return '<div class="note"><div class="note-h"><span>' + esc(when(n.created_at)) + (n.author ? ' · ' + esc(n.author) : '') + '</span></div><p>' + esc(n.body) + '</p></div>'; }).join('') || '<p class="muted">No notes yet.</p>') + '</div></section>';
      [].forEach.call(view.querySelectorAll('[data-js]'), function (b) {
        b.addEventListener('click', function () { api('jobs/' + j.id, { method: 'PUT', body: { status: b.getAttribute('data-js') } }).then(function () { toast('Updated'); return job(j.id); }).catch(fail); });
      });
      hookTrip(j, function () { return job(j.id); });
      var clist = []; try { clist = JSON.parse(j.checklist || '[]') || []; } catch (e) {}
      function saveCl(msg) { return api('jobs/' + j.id, { method: 'PUT', body: { checklist: clist } }).then(function () { if (msg) toast(msg); return job(j.id); }).catch(fail); }
      [].forEach.call(view.querySelectorAll('[data-cl]'), function (b) { b.addEventListener('change', function () { clist[+b.getAttribute('data-cl')].d = b.checked; saveCl(); }); });
      [].forEach.call(view.querySelectorAll('[data-clrm]'), function (b) { b.addEventListener('click', function () { clist.splice(+b.getAttribute('data-clrm'), 1); saveCl(); }); });
      var clf = document.getElementById('clf'); if (clf) clf.addEventListener('submit', function (e) { e.preventDefault(); var t = clf.querySelector('[name=t]').value.trim(); if (!t) return; clist.push({ t: t, d: false }); saveCl('Added'); });
      var cls = document.getElementById('clstd'); if (cls) cls.addEventListener('click', function () { clist = CL_STD[clKind(j)].map(function (t) { return { t: t, d: false }; }); saveCl('Checklist added'); });
      function loadPhotos() {
        return api('jobs/' + j.id + '/photos').then(function (p) {
          var box = document.getElementById('phbox'); if (!box) return;
          box.innerHTML = p.photos.length ? '<div class="phgrid">' + p.photos.map(function (x) {
            return '<figure class="ph"><a href="/crm/api/photo/' + x.id + '" target="_blank" rel="noopener"><img loading="lazy" src="/crm/api/photo/' + x.id + '" alt="' + esc(x.caption || 'Job photo') + '"></a><figcaption>' + esc([x.caption, x.by_name, when(x.created_at)].filter(Boolean).join(' · ')) + '</figcaption>' +
              (x.ai_text ? '<div class="phai"><b class="nk">Jarvis</b><p>' + esc(x.ai_text) + '</p></div>' : '') +
              '<div class="acts"><button class="btn sm" data-phask="' + x.id + '">Ask Jarvis</button>' + (tech ? '' : '<button class="btn sm" data-phdel="' + x.id + '">Delete</button>') + '</div></figure>';
          }).join('') + '</div>' : '<p class="muted small">No photos yet. Take before and after shots right from your phone.</p>';
          [].forEach.call(box.querySelectorAll('[data-phask]'), function (b) { b.addEventListener('click', function () {
            var q = prompt('Ask Jarvis about this photo (or leave it blank for a full breakdown):', ''); if (q === null) return;
            b.disabled = true; b.textContent = 'Jarvis is looking...';
            api('jobs/' + j.id + '/photos/' + b.getAttribute('data-phask') + '/ask', { method: 'POST', body: { question: q } }).then(loadPhotos).catch(function (e) { b.disabled = false; b.textContent = 'Ask Jarvis'; fail(e); });
          }); });
          [].forEach.call(box.querySelectorAll('[data-phdel]'), function (b) { b.addEventListener('click', function () { if (!confirm('Delete this photo?')) return; api('jobs/' + j.id + '/photos/' + b.getAttribute('data-phdel'), { method: 'DELETE' }).then(loadPhotos).catch(fail); }); });
        }).catch(function () {});
      }
      loadPhotos();
      var phin = document.getElementById('phin');
      if (phin) phin.addEventListener('change', function () {
        var files = [].slice.call(phin.files || []).slice(0, 8); if (!files.length) return;
        var cap = files.length === 1 ? prompt('Caption (optional), like Before, After or Serial plate:', '') : '';
        toast('Uploading ' + files.length + ' photo' + (files.length > 1 ? 's' : '') + '...');
        files.reduce(function (pr, file) { return pr.then(function () { return shrink(file).then(function (data) { return api('jobs/' + j.id + '/photos', { method: 'POST', body: { data: data, caption: cap || '' } }); }); }); }, Promise.resolve())
          .then(function () { toast('Photos saved'); phin.value = ''; return loadPhotos(); }).catch(fail);
      });
      var ci = document.getElementById('clkin'); if (ci) ci.addEventListener('click', function () { api('jobs/' + j.id + '/clock', { method: 'POST', body: { action: 'in' } }).then(function () { toast('Timer started'); syncGeo(); return job(j.id); }).catch(fail); });
      var co = document.getElementById('clkout'); if (co) co.addEventListener('click', function () { var nt = prompt('Anything to note about this visit? (optional)', ''); if (nt === null) return; api('jobs/' + j.id + '/clock', { method: 'POST', body: { action: 'out', note: nt } }).then(function () { toast('Timer stopped'); return job(j.id); }).catch(fail); });
      var cf = document.getElementById('costf'); if (cf) cf.addEventListener('submit', function (e) { e.preventDefault(); api('jobs/' + j.id + '/costs', { method: 'POST', body: formData(cf) }).then(function () { toast('Cost added'); return job(j.id); }).catch(fail); });
      [].forEach.call(view.querySelectorAll('[data-rmcost]'), function (b) { b.addEventListener('click', function () { if (!confirm('Remove this cost?')) return; api('jobs/' + j.id + '/costs/' + b.getAttribute('data-rmcost'), { method: 'DELETE' }).then(function () { return job(j.id); }).catch(fail); }); });
      var mq = document.getElementById('mkq'); if (mq) mq.addEventListener('click', function () { mq.disabled = true; makeQuote({ job_id: j.id }).catch(function (e) { mq.disabled = false; fail(e); }); });
      var mi = document.getElementById('mkinv'); if (mi) mi.addEventListener('click', function () { mi.disabled = true; makeInvoice(j.id).catch(function (e) { mi.disabled = false; fail(e); }); });
      var omw = document.getElementById('omw');
      if (omw) omw.addEventListener('click', function () { api('jobs/' + j.id + '/text', { method: 'POST', body: { key: 'on_my_way' } }).then(function (r) { sendText(r.text); }).catch(fail); });
      var nf = document.getElementById('nform');
      nf.addEventListener('submit', function (e) {
        e.preventDefault();
        api('contacts/' + j.contact_id + '/notes', { method: 'POST', body: { body: nf.elements.namedItem('body').value, job_id: j.id } }).then(function () { toast('Note added'); return job(j.id); }).catch(fail);
      });
    });
  }

  function jobs(status, trade) {
    setTab('jobs');
    status = status || 'schedule';
    return Promise.all([api('jobs?status=' + status + '&today=' + today() + (trade ? '&service=' + encodeURIComponent(trade) : '')), trades()]).then(function (r) {
      var d = r[0];
      var total = d.jobs.reduce(function (s, j) { return s + (Number(j.amount) || 0); }, 0);
      var body;
      if (status === 'schedule') {
        var days = {}, order = [];
        d.jobs.forEach(function (j) { if (!days[j.scheduled_for]) { days[j.scheduled_for] = []; order.push(j.scheduled_for); } days[j.scheduled_for].push(j); });
        body = order.map(function (day) {
          var locs = days[day].map(jobLoc).filter(Boolean);
          return '<section class="card"><div class="bar"><h2>' + esc(nice(day)) + '</h2>' + (locs.length ? '<a class="btn sm" target="_blank" rel="noopener" href="' + esc(mapsRoute(locs)) + '">' + (locs.length > 1 ? 'Route for the day' : 'Directions') + '</a>' : '') + '</div>' + days[day].map(jobRow).join('') + '</section>';
        }).join('') || '<section class="card"><p class="muted">Nothing on the schedule. Give a job a date and it shows up here.</p></section>';
      } else {
        body = '<section class="card list">' + (d.jobs.map(jobRow).join('') || '<p class="muted">No jobs here.</p>') + '</section>';
      }
      view.innerHTML = '<div class="bar"><h1>Jobs</h1><a class="btn solid sm" href="#/newjob">+ New job</a></div><div class="chips">' +
        [['schedule', 'Schedule'], ['open', 'Open'], ['quote', 'Quotes'], ['scheduled', 'Scheduled'], ['in_progress', 'In progress'], ['owed', 'Owed'], ['paid', 'Paid'], ['lost', 'Lost'], ['all', 'All']].map(function (s) {
          return '<a class="chip' + (status === s[0] ? ' on' : '') + '" href="#/jobs/' + s[0] + (trade ? '?trade=' + encodeURIComponent(trade) : '') + '">' + s[1] + '</a>';
        }).join('') + '</div><div class="search">' + tradeFilter(trade, '#/jobs/' + status) + '</div>' +
        (d.jobs.length ? '<p class="muted pad">' + d.jobs.length + ' jobs · ' + money(total) + '</p>' : '') + body;
      hookTradeFilter();
    });
  }

  var ROLE_L = [['owner', 'Owner (everything)'], ['office', 'Office (billing and records)'], ['tech', 'Tech (their own jobs)']];
  // ---- Phone app: alerts for new texts, website requests and addresses ----
  function standalone() { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  function alertsCard() {
    var can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    var ios = /iPhone|iPad|iPod/.test(navigator.userAgent || '');
    var body;
    if (ios && !standalone()) body = '<p class="small">Add the CRM to your Home Screen first, then open it from the Home Screen icon and turn alerts on here.</p><p class="muted small">In Chrome: tap the Share icon at the right of the address bar, then Add to Home Screen. In Safari: tap Share, then Add to Home Screen.</p>';
    else if (!can) body = '<p class="muted small">This browser cannot show alerts. Open the CRM from your Home Screen icon, or use Chrome or Safari.</p>';
    else if (Notification.permission === 'denied') body = '<p class="small">Alerts are blocked for the CRM. Turn them on in your phone\'s Settings, under Notifications, J&amp;J CRM.</p>';
    else body = '<p class="small" id="alst">Checking...</p><div class="acts"><button class="btn solid" id="alon">Turn on alerts on this phone</button><button class="btn" id="altest" hidden>Send a test alert</button><button class="btn" id="aloff" hidden>Turn off on this phone</button></div>';
    return '<section class="card"><h2>Phone alerts</h2><p class="muted small">Get a buzz on this phone when a customer texts your business number, sends a website request or texts an address. Alerts show the customer\'s name and the start of their message.</p>' + body + '</section>';
  }
  function hookAlerts() {
    var on = document.getElementById('alon'); if (!on) return;
    var st = document.getElementById('alst'), test = document.getElementById('altest'), off = document.getElementById('aloff');
    function show(sub) { st.textContent = sub ? 'Alerts are on for this phone.' : 'Alerts are off on this phone.'; on.hidden = !!sub; test.hidden = !sub; off.hidden = !sub; }
    function reg() { return navigator.serviceWorker.register('/crm/sw.js', { scope: '/crm/' }).then(function () { return navigator.serviceWorker.ready; }); }
    reg().then(function (r) { return r.pushManager.getSubscription(); }).then(show).catch(function () { show(null); });
    on.addEventListener('click', function () {
      on.disabled = true;
      Notification.requestPermission().then(function (p) {
        if (p !== 'granted') throw new Error('Alerts were not allowed. You can allow them in your phone settings.');
        return Promise.all([reg(), api('push')]);
      }).then(function (x) {
        var raw = atob(x[1].key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((x[1].key.length + 3) % 4)), key = new Uint8Array(raw.length);
        for (var i = 0; i < raw.length; i++) key[i] = raw.charCodeAt(i);
        return x[0].pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }).then(function (sub) {
        return api('push', { method: 'POST', body: sub.toJSON() }).then(function () { show(sub); toast('Alerts on'); return api('push/test', { method: 'POST' }); });
      }).catch(function (e) { on.disabled = false; fail(e); });
    });
    test.addEventListener('click', function () { api('push/test', { method: 'POST' }).then(function (r) { toast(r.sent ? 'Test alert sent' : 'No alert went out. Turn alerts off and on again.'); }).catch(fail); });
    off.addEventListener('click', function () {
      reg().then(function (r) { return r.pushManager.getSubscription(); }).then(function (sub) { if (!sub) return show(null); var ep = sub.endpoint; return sub.unsubscribe().then(function () { return api('push/remove', { method: 'POST', body: { endpoint: ep } }); }).then(function () { show(null); toast('Alerts off on this phone'); }); }).catch(fail);
    });
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/crm/sw.js', { scope: '/crm/' }).catch(function () {});

  // Email into the CRM: replies land the moment they arrive (Gmail forwards them to the CRM's address).
  function mailCard() {
    var box = document.getElementById('mailcard'); if (!box) return;
    api('mailin').then(function (d) {
      var live = !!d.last;
      box.innerHTML = '<section class="card"><h2>Email into the CRM</h2>' +
        '<p class="small">The CRM\'s email address is <b>' + esc(d.address) + '</b>. Every email that reaches it is filed on the matching lead or customer within seconds, and you get a phone alert for a real reply. Mail from people who are not in the CRM is thrown away.</p>' +
        (d.confirm ? '<div class="notice"><p><b>Gmail sent a forwarding check.</b>' + (d.confirm.code ? ' Your code is <b class="code">' + esc(d.confirm.code) + '</b>.' : ' Open Gmail\'s forwarding settings to finish.') + '</p><p class="muted small">In Gmail, open Settings, then Forwarding and POP/IMAP, and enter the code next to the CRM address. Then press Save Changes.</p><button class="btn sm" id="mailseen">Done, hide this</button></div>' : '') +
        '<p class="kv"><span class="pill ' + (live ? 'cust' : '') + '">' + (live ? 'Working' : 'Waiting for the first email') + '</span>' +
        (live ? ' <span class="muted small">Last email ' + esc(when(d.last)) + ' \u00b7 ' + d.replies + ' repl' + (d.replies === 1 ? 'y' : 'ies') + ' filed</span>' : '') + '</p>' +
        '<p class="muted small">To send your Gmail replies here: in Gmail, open Settings, Forwarding and POP/IMAP, tap Add a forwarding address and enter ' + esc(d.address) + '. Then pick Forward a copy of incoming mail, and keep Gmail\'s copy in the inbox.</p></section>';
      var seen = document.getElementById('mailseen');
      if (seen) seen.addEventListener('click', function () { api('mailin/seen', { method: 'POST' }).then(mailCard).catch(fail); });
    }).catch(function () { box.innerHTML = ''; });
  }
  function settings() {
    setTab('settings');
    var tech = ME.role === 'tech', owner = ME.role === 'owner';
    return Promise.all([api('me'), tech ? null : api('users'), tech ? null : api('automations'), tech ? null : api('settings'), textingSettings(), stripeSettings(), metaSettings(), scoutSettings()]).then(function (r) {
      var me = r[0].user, us = r[1], au = r[2] ? r[2].automations : [], st = r[3] || {}, twHtml = r[4] + r[6] + r[7] + r[5];
      setTimeout(gmailCard, 0);
      view.innerHTML = '<div class="bar"><h1>Settings</h1></div>' +
        '<section class="card"><p>Signed in as <b>' + esc(me.name) + '</b> (' + esc(me.username) + '), ' + esc(label(ROLE_L, me.role).split(' (')[0].toLowerCase()) + '</p><button class="btn wide" id="out">Sign out</button></section>' +
        (tech ? '' : alertsCard()) +
        (owner ? '<section class="card" id="gmailcard"></section><div id="mailcard"></div>' : '') +
        twHtml + (tech ? '' : '<section class="card"><h2>How customers can pay</h2><p class="muted small">Shows on every invoice under the total. For example: Zelle to info@jjcoastalcomplete.pro, or checks to J&amp;J Coastal Complete LLC.</p><form id="payf" class="form"><textarea name="pay_instructions" rows="3" maxlength="1000">' + esc(st.pay_instructions || '') + '</textarea><button class="btn sm" type="submit">Save</button></form></section>' +
          '<section class="card"><h2>Google review link</h2><p class="muted small">Used when you ask a customer for a review after a paid job. In your Google Business Profile, tap Ask for reviews and copy the link.</p><form id="revf" class="form"><input name="review_link" maxlength="500" placeholder="https://g.page/r/..." value="' + esc(st.review_link || '') + '"><button class="btn sm" type="submit">Save</button></form></section>' +
        '<section class="card"><h2>Text automations</h2><p class="muted small">When something happens (a website request, a job booked or finished, a job tomorrow), the text shows up on Home ready to send from your phone. Use {first_name}, {date}, {time}, {location}, {price} or {work} to fill in details. Leads from cold intro emails never get these texts.</p>' +
          au.map(function (a) { return '<form class="auto form" data-key="' + esc(a.key) + '"><label class="check"><input type="checkbox" name="enabled"' + (a.enabled ? ' checked' : '') + '> <b>' + esc(a.name) + '</b></label><textarea name="template" rows="3" maxlength="600">' + esc(a.template) + '</textarea><button class="btn sm" type="submit">Save</button></form>'; }).join('') + '</section>') +
        (owner ? '<section class="card"><h2>Download your contacts</h2><p class="muted">A spreadsheet file of every lead and customer.</p><a class="btn wide" href="/crm/api/export">Download CSV</a></section>' : '') +
        '<section class="card"><h2>Change password</h2><form id="pw" class="form"><label>Current password<input type="password" name="current" required autocomplete="current-password"></label><label>New password (10 characters or more)<input type="password" name="password" minlength="10" required autocomplete="new-password"></label><button class="btn solid wide" type="submit">Change password</button></form></section>' +
        (us ? '<section class="card"><h2>Your team</h2><p class="muted small">Owner sees everything, including money. Office can bill and keep records. Tech sees only the jobs assigned to them, can mark them started or done, add notes and start an invoice. Only the owner can add or remove people.</p>' + us.users.map(function (u, i) {
          return '<div class="row"><div class="row-main"><b>' + esc(u.name) + '</b><span class="sub">' + esc(u.username) + '</span></div><div class="row-side">' +
            (owner && u.id !== us.me && i > 0 ? '<select class="rolesel" data-uid="' + u.id + '">' + opts(ROLE_L.map(function (x) { return [x[0], x[0][0].toUpperCase() + x[0].slice(1)]; }), u.role) + '</select><button class="btn sm" data-reset="' + u.id + '">Reset code</button><button class="btn sm danger" data-rm="' + u.id + '">Remove</button>' : '<span class="pill">' + esc(i === 0 ? 'Owner' : (u.role || 'tech').replace(/^./, function (c) { return c.toUpperCase(); })) + '</span>' + (u.id === us.me ? ' <span class="muted small">You</span>' : '')) + '</div></div>';
        }).join('') +
        (owner ? '<form id="adduser" class="form"><h3>Add a team member</h3><label>Name<input name="name" required maxlength="60"></label><label>Username<input name="username" required maxlength="40" autocapitalize="none" autocomplete="off"></label><label>Role<select name="role">' + opts(ROLE_L, 'tech') + '</select></label><label>Starting password for them (10 characters or more)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label><p class="muted small">Give them the password in person. They can change it in Settings.</p><button class="btn wide" type="submit">Add team member</button></form>' : '') + '</section>' : '');
      document.getElementById('out').addEventListener('click', function () { api('logout', { method: 'POST' }).then(function () { location.replace('/crm/login'); }).catch(fail); });
      [].forEach.call(view.querySelectorAll('form.auto'), function (f) {
        f.addEventListener('submit', function (e) { e.preventDefault(); var b = formData(f); api('automations/' + f.getAttribute('data-key'), { method: 'PUT', body: b }).then(function () { toast('Saved'); }).catch(fail); });
      });
      hookTextingSettings(); hookStripeSettings(); hookMetaSettings(); hookScoutSettings(); if (!tech) hookAlerts();
      if (owner) mailCard();
      var payf = document.getElementById('payf');
      if (payf) payf.addEventListener('submit', function (e) { e.preventDefault(); api('settings', { method: 'PUT', body: formData(payf) }).then(function () { toast('Saved'); }).catch(fail); });
      if (!tech) api('pipelines').then(function (P) {
        var box = document.createElement('section'); box.className = 'card';
        var std = [['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost']];
        box.innerHTML = '<h2>Pipeline stages</h2><p class="muted small">Each business has its own pipeline. Rename the stages, or add up to 3 of your own between Contacted and Quoted, like Site visit or Proposal sent. Leave a box empty to keep the standard name.</p>' +
          ['J&J Coastal', 'J&J Industrial Worx'].map(function (b, bi) {
            var c = P.config[b] || { labels: {}, custom: [] };
            return '<fieldset class="pipecfg" data-b="' + esc(b) + '"><legend>' + esc(b) + '</legend><div class="two">' + std.map(function (x) { return '<label>' + x[1] + '<input data-lab="' + x[0] + '" maxlength="30" placeholder="' + x[1] + '" value="' + esc(c.labels[x[0]] || '') + '"></label>'; }).join('') + '</div>' +
              '<div class="two">' + [0, 1, 2].map(function (i) { return '<label>Your stage ' + (i + 1) + '<input data-cus="' + i + '" maxlength="30" placeholder="' + (bi ? ['Site walk', 'Bid sent', 'Waiting on PO'][i] : ['Site visit', 'Proposal sent', 'Waiting on parts'][i]) + '" value="' + esc((c.custom[i] && c.custom[i].label) || '') + '"></label>'; }).join('') + '</div></fieldset>';
          }).join('') + '<button class="btn solid" id="pipesave">Save stages</button>';
        view.appendChild(box);
        document.getElementById('pipesave').addEventListener('click', function () {
          var body = {};
          [].forEach.call(box.querySelectorAll('.pipecfg'), function (fs) {
            var labels = {}; [].forEach.call(fs.querySelectorAll('[data-lab]'), function (i) { labels[i.getAttribute('data-lab')] = i.value; });
            body[fs.getAttribute('data-b')] = { labels: labels, custom: [].map.call(fs.querySelectorAll('[data-cus]'), function (i) { return i.value; }) };
          });
          api('pipelines', { method: 'PUT', body: body }).then(function () { return api('pipelines'); }).then(function (p) { applyStages(p.stages); toast('Stages saved'); }).catch(fail);
        });
      }).catch(function () {});
      api('location').then(function (L) {
        var box = document.createElement('section'); box.className = 'card';
        box.innerHTML = '<h2>Location sharing</h2><label class="check"><input type="checkbox" id="geosw"' + (L.consent ? ' checked' : '') + '> Share this phone\'s location with the office only while my job timer is running</label><p class="muted small">Off the clock nothing is shared. Turning this off removes your last location.</p>';
        view.appendChild(box);
        document.getElementById('geosw').addEventListener('change', function (e) { api('location/consent', { method: 'POST', body: { agree: e.target.checked } }).then(function () { toast(e.target.checked ? 'On while your timer runs' : 'Location sharing off'); syncGeo(); }).catch(fail); });
      }).catch(function () {});
      var revf = document.getElementById('revf');
      if (revf) revf.addEventListener('submit', function (e) { e.preventDefault(); api('settings', { method: 'PUT', body: formData(revf) }).then(function () { toast('Saved'); }).catch(fail); });
      var pw = document.getElementById('pw');
      pw.addEventListener('submit', function (e) { e.preventDefault(); api('password', { method: 'POST', body: formData(pw) }).then(function () { toast('Password changed'); pw.reset(); }).catch(fail); });
      var adu = document.getElementById('adduser');
      if (adu) adu.addEventListener('submit', function (e) { e.preventDefault(); api('users', { method: 'POST', body: formData(adu) }).then(function () { toast('Added'); teamCache = null; return settings(); }).catch(fail); });
      [].forEach.call(view.querySelectorAll('.rolesel'), function (sel) {
        sel.addEventListener('change', function () { api('users/' + sel.getAttribute('data-uid'), { method: 'PUT', body: { role: sel.value } }).then(function () { toast('Role changed. They sign in again.'); teamCache = null; }).catch(fail); });
      });
      [].forEach.call(view.querySelectorAll('[data-reset]'), function (b) {
        b.addEventListener('click', function () { api('users/' + b.getAttribute('data-reset') + '/reset', { method: 'POST' }).then(function (r) { prompt('Give them this reset code in person. It works once, for 24 hours, at the sign-in page under Forgot your password.', r.code); }).catch(fail); });
      });
      [].forEach.call(view.querySelectorAll('[data-rm]'), function (b) {
        b.addEventListener('click', function () { if (!confirm('Remove this person? They will be signed out.')) return; api('users/' + b.getAttribute('data-rm'), { method: 'DELETE' }).then(function () { teamCache = null; return settings(); }).catch(fail); });
      });
    });
  }

  // ---------- pipeline board ----------
  var BOARD = [['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost']];
  function pipeCard(c) {
    return '<div class="pcard" draggable="true" data-id="' + c.id + '"><a href="#/contact/' + c.id + '"><b>' + (c.urgent ? '<span class="urgent">URGENT</span> ' : '') + esc(c.name) + '</b>' +
      '<span class="sub">' + esc([c.company && c.company !== c.name ? c.company : '', c.service].filter(Boolean).join(' · ')) + '</span></a>' +
      '<div class="pmeta">' + bizTag(c.business) + (c.quoted_amount ? '<span class="amt">' + money(c.quoted_amount) + '</span>' : '') + followTag(c.follow_up) + '</div>' +
      (c.last_touch ? '<span class="sub small">Last touch ' + esc(when(c.last_touch)) + '</span>' : '') +
      '<label class="pmove-l">Move to <select class="pmove" data-id="' + c.id + '">' + opts(BOARD, c.status) + '</select></label></div>';
  }
  function pipeline() {
    setTab('pipeline');
    return api('pipeline').then(function (d) {
      if (d.stages) BOARD = d.stages;
      var cols = {}; BOARD.forEach(function (s) { cols[s[0]] = []; });
      d.contacts.forEach(function (c) { if (cols[c.status]) cols[c.status].push(c); });
      view.innerHTML = '<div class="bar"><h1>Pipeline' + (curBiz() ? ': ' + esc(curBiz()) : '') + '</h1><div class="acts"><a class="btn sm" href="#/settings">Edit stages</a><a class="btn sm" href="#/new/lead">+ Lead</a></div></div>' +
        '<div class="chips">' + [['', 'Both businesses'], ['J&J Coastal', 'J&J Coastal'], ['J&J Industrial Worx', 'J&J Industrial Worx']].map(function (x) { return '<button class="chip' + (curBiz() === x[0] ? ' on' : '') + '" data-pbiz="' + esc(x[0]) + '">' + x[1] + '</button>'; }).join('') + '</div>' +
        '<div class="board">' + BOARD.map(function (s) {
          var list = cols[s[0]], tot = list.reduce(function (a, c) { return a + (Number(c.quoted_amount) || 0); }, 0);
          return '<section class="col" data-col="' + s[0] + '"><h2>' + s[1] + ' <span class="muted">' + list.length + (tot ? ' · ' + money(tot) : '') + '</span></h2>' +
            (list.map(pipeCard).join('') || '<p class="muted small">Nothing here</p>') + '</section>';
        }).join('') + '</div>' +
        '<p class="muted small pad">Drag a card to another column, or change Move to on the card. Won and lost show the last 30 days. Cold emails and prospects stay off until they reply.</p>';
      [].forEach.call(view.querySelectorAll('[data-pbiz]'), function (b) { b.addEventListener('click', function () { try { localStorage.setItem('jjcrm_biz', b.getAttribute('data-pbiz')); } catch (e) {} var bs2 = document.getElementById('bizswitch'); if (bs2) bs2.value = b.getAttribute('data-pbiz'); pipeline().catch(fail); }); });
      function move(id, st) {
        api('contacts/' + id, { method: 'PUT', body: { status: st } }).then(function () { toast(st === 'won' ? 'Won, now a customer' : 'Moved'); return pipeline(); }).catch(fail);
      }
      [].forEach.call(view.querySelectorAll('.pmove'), function (s) { s.addEventListener('change', function () { move(s.getAttribute('data-id'), s.value); }); });
      [].forEach.call(view.querySelectorAll('.pcard'), function (cd) {
        cd.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/plain', cd.getAttribute('data-id')); cd.classList.add('drag'); });
        cd.addEventListener('dragend', function () { cd.classList.remove('drag'); });
      });
      [].forEach.call(view.querySelectorAll('.col'), function (col) {
        col.addEventListener('dragover', function (e) { e.preventDefault(); col.classList.add('over'); });
        col.addEventListener('dragleave', function () { col.classList.remove('over'); });
        col.addEventListener('drop', function (e) {
          e.preventDefault(); col.classList.remove('over');
          var id = e.dataTransfer.getData('text/plain'), card = view.querySelector('.pcard[data-id="' + id + '"]');
          if (id && card && card.closest('.col') !== col) move(id, col.getAttribute('data-col'));
        });
      });
    });
  }

  // ---------- call list / dialer ----------
  var CALL_LISTS = [['today', 'Today'], ['pipeline', 'Pipeline'], ['prospects', 'Prospects'], ['customers', 'Customers']];
  var OUTCOMES = [['noans', 'No answer'], ['vm', 'Left voicemail'], ['talked', 'Talked'], ['booked', 'Booked a job'], ['no', 'Not interested']];
  function calls(list, idx) {
    setTab('calls'); list = list || 'today';
    return api('calls?list=' + list + '&today=' + today()).then(function (d) {
      var cs = d.contacts; idx = Math.max(0, Math.min(+idx || 0, cs.length - 1)); var c = cs[idx];
      var head = '<div class="bar"><h1>Call list</h1></div><div class="chips">' + CALL_LISTS.map(function (s) {
        return '<a class="chip' + (list === s[0] ? ' on' : '') + '" href="#/calls/' + s[0] + '">' + s[1] + '</a>'; }).join('') + '</div>';
      if (!c) { view.innerHTML = head + section('Nobody to call', '', list === 'today' ? 'No follow-ups due and no new leads with a phone number.' : 'Nobody with a phone number in this list.'); return; }
      var ph = tel(c.phone);
      view.innerHTML = head +
        '<section class="card dialer"><p class="muted small">' + (idx + 1) + ' of ' + cs.length + '</p>' +
        '<h2 class="dname"><a href="#/contact/' + c.id + '">' + esc(c.name) + '</a></h2>' +
        '<p class="sub">' + esc([c.company && c.company !== c.name ? c.company : '', c.service].filter(Boolean).join(' · ')) + ' ' + bizTag(c.business) + '</p>' +
        '<a class="dnum" href="tel:' + esc(ph) + '" data-log="Called">' + esc(c.phone) + '</a>' +
        '<p class="small">' + (c.last_call ? 'Last call ' + esc(when(c.last_call)) : 'Not called yet') + ' ' + followTag(c.follow_up) + '</p>' +
        (c.details ? '<p class="sub clip3">' + esc(c.details) + '</p>' : '') +
        '<div class="dbtns"><a class="btn solid" href="tel:' + esc(ph) + '" data-log="Called">Call</a><a class="btn" href="sms:' + esc(ph) + '">Text</a>' +
        '<a class="btn" href="facetime-audio:' + esc(ph) + '" data-log="FaceTime audio">FaceTime audio</a><a class="btn" href="facetime:' + esc(ph) + '" data-log="FaceTime">FaceTime</a></div>' +
        '<h3>How did it go?</h3><div class="chips">' + OUTCOMES.map(function (o) { return '<button class="chip" data-out="' + o[0] + '">' + o[1] + '</button>'; }).join('') + '</div>' +
        '<form id="cnote" class="form"><input name="body" maxlength="1000" placeholder="Quick note from the call (optional)"></form>' +
        '<div class="dnav"><button class="btn" id="prev"' + (idx ? '' : ' disabled') + '>Back</button><button class="btn" id="skip">Skip</button></div></section>' +
        '<section class="card list"><h2>Up next</h2>' + cs.map(function (x, i) {
          return i === idx ? '' : '<a class="row" href="#/calls/' + list + '/' + i + '"><div class="row-main"><b>' + esc(x.name) + '</b><span class="sub">' + esc([x.company && x.company !== x.name ? x.company : '', x.phone].filter(Boolean).join(' · ')) + '</span></div><div class="row-side">' + bizTag(x.business) + (x.last_call ? '<span class="sub">Called ' + esc(when(x.last_call)) + '</span>' : '') + followTag(x.follow_up) + '</div></a>';
        }).join('') + '</section>';
      function note(body) { return api('contacts/' + c.id + '/notes', { method: 'POST', body: { body: body, kind: 'call_out' } }); }
      [].forEach.call(view.querySelectorAll('[data-log]'), function (a) { a.addEventListener('click', function () { note(a.getAttribute('data-log') + ' ' + c.phone).catch(function () {}); }); });
      var cold = c.status === 'outreach' || c.status === 'prospect';
      [].forEach.call(view.querySelectorAll('[data-out]'), function (b) {
        b.addEventListener('click', function () {
          var k = b.getAttribute('data-out'), extra = view.querySelector('#cnote input').value.trim();
          var lbl = label(OUTCOMES, k), upd = null;
          if (k === 'noans') upd = { follow_up: today(1) };
          else if (k === 'vm') upd = { follow_up: today(2) };
          else if (k === 'talked' && cold) upd = { status: 'contacted' };
          else if (k === 'booked' && c.kind === 'lead') upd = { status: 'won' };
          else if (k === 'no') upd = c.kind === 'lead' ? { status: 'lost', follow_up: '' } : { follow_up: '' };
          b.disabled = true;
          note('Call: ' + lbl + (extra ? '. ' + extra : '')).then(function () { return upd ? api('contacts/' + c.id, { method: 'PUT', body: upd }) : null; }).then(function () {
            toast(lbl + (upd && upd.follow_up ? ', follow-up ' + nice(upd.follow_up) : upd && upd.status === 'contacted' ? ', on the pipeline' : ''));
            if (k === 'booked') location.hash = '#/newjob/' + c.id; else calls(list, idx).catch(fail);
          }).catch(function (e) { b.disabled = false; fail(e); });
        });
      });
      document.getElementById('skip').addEventListener('click', function () { location.hash = '#/calls/' + list + '/' + (idx + 1 < cs.length ? idx + 1 : 0); });
      document.getElementById('prev').addEventListener('click', function () { location.hash = '#/calls/' + list + '/' + (idx - 1); });
      view.querySelector('#cnote').addEventListener('submit', function (e) { e.preventDefault(); });
    });
  }

  // ---------- calendar ----------
  function ymd(dt) { return dt.getFullYear() + '-' + ('0' + (dt.getMonth() + 1)).slice(-2) + '-' + ('0' + dt.getDate()).slice(-2); }
  function calendar(ym) {
    setTab('calendar');
    if (!/^\d{4}-\d{2}$/.test(ym || '')) ym = today().slice(0, 7);
    var y = +ym.slice(0, 4), mo = +ym.slice(5, 7) - 1;
    var first = new Date(y, mo, 1), start = new Date(y, mo, 1 - first.getDay()), last = new Date(y, mo + 1, 0);
    var end = new Date(y, mo, last.getDate() + (6 - last.getDay()));
    var prev = ymd(new Date(y, mo - 1, 1)).slice(0, 7), next = ymd(new Date(y, mo + 1, 1)).slice(0, 7);
    return api('calendar?from=' + ymd(start) + '&to=' + ymd(end)).then(function (d) {
      var byDay = {};
      function add(day, item) { (byDay[day] = byDay[day] || []).push(item); }
      d.jobs.forEach(function (j) { var pd = j.status === 'paid' ? 'Paid ' + money(j.paid_total || j.amount) + ': ' : ''; add(j.scheduled_for, { t: j.start_time || '99', html: '<a class="ev js-' + esc(j.status) + '" draggable="true" data-jid="' + j.id + '" href="#/job/' + j.id + '">' + esc(pd) + (j.start_time && !pd ? esc(time12(j.start_time)) + ' ' : '') + esc(j.title) + '</a>',
        line: '<a class="row" href="#/job/' + j.id + '"><div class="row-main"><b>' + (j.start_time ? esc(time12(j.start_time)) + ' · ' : '') + esc(j.title) + '</b><span class="sub">' + esc([j.contact_name, jobLoc(j)].filter(Boolean).join(' · ')) + '</span></div><div class="row-side">' + bizTag(j.business) + '<span class="pill js-' + esc(j.status) + '">' + esc(label(JOB_ST, j.status)) + '</span>' + (j.amount != null ? '<span class="amt">' + money(j.amount) + '</span>' : '') + '</div></a>' }); });
      (d.paid || []).forEach(function (i) { add(i.day, { t: '97', html: '<a class="ev js-paid" href="#/invoice/' + i.id + '">Paid ' + esc(money(i.total)) + ': ' + esc(i.contact_name) + '</a>',
        line: '<a class="row" href="#/invoice/' + i.id + '"><div class="row-main"><b>Paid ' + esc(money(i.total)) + ': ' + esc(i.contact_name) + '</b><span class="sub">Invoice ' + esc(i.number) + '</span></div><div class="row-side">' + bizTag(i.business) + '<span class="pill js-paid">Paid</span></div></a>' }); });
      d.follow_ups.forEach(function (c) { add(c.follow_up, { t: '98', html: '<a class="ev fu" href="#/contact/' + c.id + '">Follow up: ' + esc(c.name) + '</a>',
        line: '<a class="row" href="#/contact/' + c.id + '"><div class="row-main"><b>Follow up: ' + esc(c.name) + '</b><span class="sub">' + esc([c.company && c.company !== c.name ? c.company : '', c.phone].filter(Boolean).join(' · ')) + '</span></div><div class="row-side">' + bizTag(c.business) + '</div></a>' }); });
      Object.keys(byDay).forEach(function (k) { byDay[k].sort(function (a, b) { return a.t < b.t ? -1 : a.t > b.t ? 1 : 0; }); });
      var cells = '', t = today();
      for (var dt = new Date(start); dt <= end; dt.setDate(dt.getDate() + 1)) {
        var k = ymd(dt), items = byDay[k] || [];
        cells += '<div class="cell' + (dt.getMonth() !== mo ? ' out' : '') + (k === t ? ' now' : '') + '" data-day="' + k + '"><a class="dnum-s" href="#/calendar/' + ym + '/' + k + '">' + dt.getDate() + '</a>' +
          items.slice(0, 3).map(function (i) { return i.html; }).join('') + (items.length > 3 ? '<span class="more">+' + (items.length - 3) + ' more</span>' : '') +
          (items.length ? '<span class="dots">' + items.slice(0, 4).map(function () { return '<i></i>'; }).join('') + '</span>' : '') + '</div>';
      }
      var days = Object.keys(byDay).filter(function (k) { return k.slice(0, 7) === ym; }).sort();
      view.innerHTML = '<div class="bar"><h1>' + esc(first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })) + '</h1><div class="calnav"><a class="btn sm" href="#/calendar/' + prev + '">Prev</a><a class="btn sm" href="#/calendar/' + today().slice(0, 7) + '">Today</a><a class="btn sm" href="#/calendar/' + next + '">Next</a></div></div>' +
        '<section class="card cal"><div class="wk">' + ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (w) { return '<span>' + w + '</span>'; }).join('') + '</div><div class="grid">' + cells + '</div></section>' +
        ((d.unscheduled || []).length ? '<section class="card"><h2>Booked, no day yet</h2><p class="muted small">Drag one onto a day to set it, or open it to pick a time.</p><div class="unsched">' + d.unscheduled.map(function (j) { return '<a class="ev js-' + esc(j.status) + '" draggable="true" data-jid="' + j.id + '" href="#/job/' + j.id + '">' + esc(j.title) + ' · ' + esc(j.contact_name) + '</a>'; }).join('') + '</div></section>' : '') +
        '<p class="muted small pad">Tip: drag a job onto another day to move it.</p>' +
        '<section class="card list"><h2>This month</h2>' + (days.map(function (k) {
          return '<h3 class="day" id="d' + k + '">' + esc(nice(k)) + '</h3>' + byDay[k].map(function (i) { return i.line; }).join('');
        }).join('') || '<p class="muted">No jobs or follow-ups this month.</p>') + '</section>' +
        '<div class="pad"><a class="btn" href="#/newjob">+ New job</a> <a class="btn" href="#/dispatch">Dispatch board</a></div>' +
        '<section class="card" id="calfeed"></section>';
      calFeedCard();
      [].forEach.call(view.querySelectorAll('[data-jid]'), function (ev) {
        ev.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/plain', ev.getAttribute('data-jid')); ev.classList.add('drag'); });
        ev.addEventListener('dragend', function () { ev.classList.remove('drag'); });
      });
      [].forEach.call(view.querySelectorAll('[data-day]'), function (cell) {
        cell.addEventListener('dragover', function (e) { e.preventDefault(); cell.classList.add('over'); });
        cell.addEventListener('dragleave', function () { cell.classList.remove('over'); });
        cell.addEventListener('drop', function (e) {
          e.preventDefault(); cell.classList.remove('over');
          var jid = e.dataTransfer.getData('text/plain'), day = cell.getAttribute('data-day');
          if (!/^\d+$/.test(jid)) return;
          api('jobs/' + jid, { method: 'PUT', body: { scheduled_for: day } }).then(function () { toast('Moved to ' + nice(day) + '. A text to the customer is ready on Home.'); return calendar(ym); }).catch(fail);
        });
      });
      [].forEach.call(view.querySelectorAll('.dnum-s'), function (a) {
        a.addEventListener('click', function (e) { e.preventDefault(); var k = a.getAttribute('href').split('/').pop(), el = document.getElementById('d' + k); if (el) el.scrollIntoView({ behavior: 'smooth' }); else toast('Nothing on ' + nice(k)); });
      });
    });
  }

  // ---------- lead upload ----------
  var MAP_FIELDS = [['', 'Skip'], ['name', 'Name'], ['company', 'Company'], ['phone', 'Phone'], ['email', 'Email'], ['address', 'Address'], ['service', 'Trade'], ['details', 'Notes']];
  function guessField(h) {
    h = String(h || '').toLowerCase();
    if (/e-?mail/.test(h)) return 'email';
    if (/phone|mobile|cell|tel/.test(h)) return 'phone';
    if (/company|business|organi[sz]ation|plant|facility|employer/.test(h)) return 'company';
    if (/address|street|city|location|zip/.test(h)) return 'address';
    if (/trade|service|division|industry|category|type/.test(h)) return 'service';
    if (/name|contact|owner/.test(h)) return 'name';
    if (/note|detail|comment|description|title|role/.test(h)) return 'details';
    return '';
  }
  function parseCSV(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    var firstLine = text.split(/\r?\n/)[0] || '', delim = (firstLine.split('\t').length > firstLine.split(',').length) ? '\t' : ',';
    var rows = [], row = [], cell = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(function (c) { return c.trim(); })) rows.push(row); row = []; }
      else cell += ch;
    }
    row.push(cell); if (row.some(function (c) { return c.trim(); })) rows.push(row);
    return rows;
  }
  function importLeads() {
    setTab('');
    view.innerHTML = '<div class="bar"><h1>Upload leads</h1></div>' +
      '<section class="card form"><p class="muted small">Pick a CSV file, or copy rows from Excel or Google Sheets and paste them here. The first row should be the column names. From Excel, use Save As and pick CSV.</p>' +
      '<label>File<input type="file" id="ifile" accept=".csv,.txt,text/csv,text/plain"></label>' +
      '<label>Or paste<textarea id="ipaste" rows="6" placeholder="Name, Company, Phone, Email..."></textarea></label>' +
      '<button class="btn solid" id="iread">Read the list</button></section><div id="imap"></div>';
    var data = null;
    function show(rows) {
      if (rows.length < 2) { toast('I need a header row and at least one lead.', true); return; }
      var head = rows[0], body = rows.slice(1, 2001); data = { head: head, body: body };
      var m = document.getElementById('imap');
      m.innerHTML = '<section class="card form"><h2>' + body.length + ' rows found. Match the columns</h2>' +
        head.map(function (h, i) { return '<label>' + esc(h || 'Column ' + (i + 1)) + '<select data-col="' + i + '">' + opts(MAP_FIELDS, guessField(h)) + '</select><span class="muted small">' + esc(body.slice(0, 2).map(function (r) { return r[i] || ''; }).filter(Boolean).join(' / ')) + '</span></label>'; }).join('') +
        '<label>Where do they go<select id="idest"><option value="prospect">Cold list (off the pipeline until they reply)</option><option value="new">Pipeline as new leads</option></select></label>' +
        '<label>Business<select id="ibiz"><option value="">Pick from the trade</option><option>J&amp;J Coastal</option><option>J&amp;J Industrial Worx</option></select></label>' +
        '<label>Label for this list<input id="isrc" maxlength="60" value="Upload ' + esc(nice(today())) + '"></label>' +
        '<p class="muted small">Anyone already in the CRM with the same phone or email is skipped. Uploaded leads never get automatic texts.</p>' +
        '<button class="btn solid wide" id="igo">Add ' + body.length + ' leads</button></section>';
      document.getElementById('igo').addEventListener('click', function () {
        var map = {}; [].forEach.call(m.querySelectorAll('[data-col]'), function (s) { if (s.value) (map[s.value] = map[s.value] || []).push(+s.getAttribute('data-col')); });
        if (!map.name && !map.company) { toast('Match at least a Name or Company column.', true); return; }
        var out = data.body.map(function (r) {
          var o = {}; Object.keys(map).forEach(function (f) { o[f] = map[f].map(function (i) { return (r[i] || '').trim(); }).filter(Boolean).join(f === 'details' || f === 'address' ? ', ' : ' '); });
          return o;
        });
        var btn = this; btn.disabled = true; btn.textContent = 'Adding...';
        api('contacts/import', { method: 'POST', body: { rows: out, status: document.getElementById('idest').value, business: document.getElementById('ibiz').value, source: document.getElementById('isrc').value } }).then(function (r) {
          m.innerHTML = '<section class="card"><h2>Added ' + r.added + ' leads</h2><p>' + (r.dupes ? r.dupes + ' were already in the CRM and were skipped. ' : '') + (r.blank ? r.blank + ' rows had no name and were skipped.' : '') + '</p>' +
            '<a class="btn solid" href="' + (document.getElementById('idest') && document.getElementById('idest').value === 'new' ? '#/pipeline' : '#/leads/prospect') + '">See them</a> <a class="btn" href="#/calls/prospects">Start calling</a></section>';
        }).catch(function (e) { btn.disabled = false; btn.textContent = 'Add leads'; fail(e); });
      });
      m.scrollIntoView({ behavior: 'smooth' });
    }
    document.getElementById('iread').addEventListener('click', function () {
      var f = document.getElementById('ifile').files[0], p = document.getElementById('ipaste').value;
      if (f) { if (/\.xlsx?$/i.test(f.name)) { toast('Save it as CSV from Excel first.', true); return; } var rd = new FileReader(); rd.onload = function () { show(parseCSV(rd.result)); }; rd.readAsText(f); }
      else if (p.trim()) show(parseCSV(p));
      else toast('Pick a file or paste your list.', true);
    });
    return Promise.resolve();
  }

  // ---------- texts and campaigns ----------
  function bubble(mg) {
    var cls = mg.status === 'draft' ? 'draft' : mg.direction === 'in' ? 'in' : 'out';
    var who = /^Agent: /.test(mg.author || '') ? String(mg.author).slice(7) : 'Jarvis';
    var meta = mg.status === 'draft' ? (mg.channel === 'email' ? 'Email draft from ' + esc(who) : 'Draft from ' + esc(who) + ', not sent') : esc(when(mg.created_at)) + (mg.direction === 'out' ? ' · ' + esc(mg.status || '') + (mg.error ? ' · ' + esc(mg.error) : '') : '');
    return '<div class="bub ' + cls + '">' + (mg.subject ? '<b>' + esc(mg.subject) + '</b><br>' : '') + '<p>' + esc(mg.body) + '</p>' + ((mg.media || []).length ? '<div class="mms">' + mg.media.map(function (id) { return '<a href="/crm/api/media/' + id + '" target="_blank" rel="noopener"><img src="/crm/api/media/' + id + '" loading="lazy" alt="Photo they sent"></a>'; }).join('') + '</div>' : '') + '<span class="bmeta">' + meta + '</span>' +
      (mg.status === 'draft' ? '<div class="acts"><button class="btn solid sm" data-dsend="' + mg.id + '">' + (mg.channel === 'email' ? 'Open in Gmail' : 'Send') + '</button><button class="btn sm" data-dedit="' + mg.id + '">Edit</button><button class="btn sm" data-ddel="' + mg.id + '">Dismiss</button></div>' : '') + '</div>';
  }
  function texts() {
    setTab('texts');
    return api('inbox').then(function (d) {
      view.innerHTML = '<div class="bar"><h1>Texts</h1><a class="btn sm" href="#/campaigns">Campaigns</a></div>' +
        (d.texting ? '' : '<section class="card"><p><b>Texting is not connected yet.</b> Once your Twilio number is set up, paste its details in Settings, and texts to and from that number show up here.</p><a class="btn" href="#/settings">Open Settings</a></section>') +
        '<section class="card list">' + (d.threads.map(function (t) {
          return '<a class="row" href="#/texts/' + t.contact_id + '"><div class="row-main"><b>' + esc(t.name) + (t.unread ? ' <span class="tag due">' + t.unread + ' new</span>' : '') + '</b><span class="sub clip">' + (t.direction === 'in' ? '' : 'You: ') + esc(t.body) + '</span></div><div class="row-side">' + bizTag(t.business) +
            (t.drafts ? '<span class="tag later">Reply ready</span>' : '') + (t.sms_opt_in === 0 ? '<span class="pill">Stopped texts</span>' : '') + '<span class="sub">' + esc(when(t.created_at)) + '</span></div></a>';
        }).join('') || '<p class="muted">No texts yet.</p>') + '</section>';
    });
  }
  function thread(cid) {
    setTab('texts');
    return api('messages?contact_id=' + cid).then(function (d) {
      var c = d.contact, blocked = c.sms_opt_in === 0, cold = (c.status === 'outreach' || c.status === 'prospect') && !d.messages.some(function (m) { return m.direction === 'in'; }) && c.sms_opt_in !== 1;
      view.innerHTML = '<div class="bar"><h1><a href="#/contact/' + c.id + '">' + esc(c.name) + '</a></h1><span class="muted">' + esc(c.phone || '') + '</span></div>' +
        '<section class="card chat" id="chat">' + (d.messages.map(bubble).join('') || '<p class="muted">No texts with ' + esc(c.name) + ' yet.</p>') + '</section>' +
        (blocked ? '<section class="card"><p>' + esc(c.name) + ' replied STOP, so texts to them are blocked. They can text START to opt back in.</p></section>' :
          '<form class="card brainform" id="tform"><textarea name="body" rows="2" maxlength="1500" placeholder="Text ' + esc(c.name) + '..." required></textarea><button class="btn solid" type="submit"' + (d.texting ? '' : ' disabled') + '>Send</button>' +
          (cold ? '<p class="muted small">This is a cold contact who has not texted you or agreed to texts. Email them first.</p>' : '') + (d.texting ? '' : '<p class="muted small">Texting connects once your Twilio details are in Settings.</p>') + '</form>') +
        '<div class="acts pad">' + (c.phone ? '<a class="btn" href="tel:' + esc(tel(c.phone)) + '">Call from my phone</a>' : '') + (d.texting && c.phone ? '<button class="btn" id="bizcall">Call from the business line</button>' : '') + '<button class="btn" id="askj">Ask Jarvis for a reply</button></div>';
      var chat = document.getElementById('chat'); chat.scrollTop = chat.scrollHeight;
      api('textaddr?contact_id=' + c.id).then(function (x) { if (!x.addresses.length) return; var box = document.createElement('section'); box.className = 'card'; box.innerHTML = '<h2>Address they texted</h2>' + addrCard(x.addresses[0]); var chatEl = document.getElementById('chat'); if (chatEl) chatEl.parentNode.insertBefore(box, chatEl.nextSibling); hookAddr(box); }).catch(function () {});
      var tf = document.getElementById('tform');
      try { var dr = sessionStorage.getItem('jjcrm_draft_' + c.id); if (dr && tf) { tf.querySelector('[name=body]').value = dr; sessionStorage.removeItem('jjcrm_draft_' + c.id); } } catch (e) {}
      if (tf) tf.addEventListener('submit', function (e) {
        e.preventDefault(); var b = tf.querySelector('textarea').value.trim(); if (!b) return;
        if (cold && !confirm(c.name + ' has not agreed to texts. Send anyway?')) return;
        api('messages', { method: 'POST', body: { contact_id: c.id, body: b } }).then(function () { toast('Sent'); return thread(c.id); }).catch(fail);
      });
      [].forEach.call(view.querySelectorAll('[data-dsend]'), function (b) {
        b.addEventListener('click', function () {
          var bubEl = b.closest('.bub'), ta = bubEl.querySelector('textarea'), body = ta ? ta.value : null;
          b.disabled = true;
          api('messages/' + b.getAttribute('data-dsend') + '/send', { method: 'POST', body: body ? { body: body } : {} }).then(function (r) {
            if (r.email !== undefined) window.open('https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(r.email || '') + '&su=' + encodeURIComponent(r.subject) + '&body=' + encodeURIComponent(r.body), '_blank', 'noopener');
            toast(r.email !== undefined ? 'Opened in Gmail' : 'Sent'); return thread(c.id);
          }).catch(function (e) { b.disabled = false; fail(e); });
        });
      });
      [].forEach.call(view.querySelectorAll('[data-dedit]'), function (b) {
        b.addEventListener('click', function () { var p = b.closest('.bub').querySelector('p'); p.outerHTML = '<textarea rows="4" maxlength="1500">' + esc(p.textContent) + '</textarea>'; b.remove(); });
      });
      [].forEach.call(view.querySelectorAll('[data-ddel]'), function (b) {
        b.addEventListener('click', function () { api('messages/' + b.getAttribute('data-ddel'), { method: 'DELETE' }).then(function () { return thread(c.id); }).catch(fail); });
      });
      var bc = document.getElementById('bizcall');
      if (bc) bc.addEventListener('click', function () { bc.disabled = true; api('calls', { method: 'POST', body: { contact_id: c.id } }).then(function () { toast('Your phone rings first. Answer it and the call connects to ' + c.name + '.'); }).catch(function (e) { bc.disabled = false; fail(e); }); });
      document.getElementById('askj').addEventListener('click', function () { location.hash = '#/brain?c=' + c.id; });
    });
  }
  function campaigns() {
    setTab('texts');
    return Promise.all([api('campaigns'), trades()]).then(function (r) {
      var d = r[0];
      view.innerHTML = '<div class="bar"><h1>Text campaigns</h1><a class="btn sm" href="#/texts">Texts</a></div>' +
        '<section class="card"><p><b>' + d.optin.yes + '</b> people have agreed to texts. <b>' + d.optin.stopped + '</b> asked to stop. Campaigns only go to people who agreed, and every message ends with how to opt out.</p></section>' +
        '<form class="card form" id="cform"><h2>New campaign</h2><label>Name (only you see it)<input name="name" required maxlength="80" placeholder="Spring boat tune-ups"></label>' +
        '<label>Message<textarea name="body" required rows="4" maxlength="600" placeholder="Hi {first_name}, it\'s Jaden with J&J. Spring boat tune-ups are booking now. Text back to get on the schedule."></textarea></label>' +
        '<p class="muted small">{first_name} fills in their first name. "Reply STOP to opt out." is added at the end if you leave it off.</p>' +
        '<div class="two"><label>Business<select name="business"><option value="">Both</option><option>J&amp;J Coastal</option><option>J&amp;J Industrial Worx</option></select></label><label>Who<select name="kind"><option value="">Leads and customers</option><option value="customer">Customers</option><option value="lead">Leads</option></select></label></div>' +
        '<label>Trade (optional)<select name="trade">' + opts((tradeCache || TRADES).map(function (t) { return [t, t]; }), '', 'Any trade') + '</select></label>' +
        '<button class="btn solid wide" type="submit">Save and see who gets it</button></form>' +
        '<section class="card list"><h2>Past campaigns</h2>' + (d.campaigns.map(function (cp) {
          return '<a class="row" href="#/campaign/' + cp.id + '"><div class="row-main"><b>' + esc(cp.name) + '</b><span class="sub clip">' + esc(cp.body) + '</span></div><div class="row-side"><span class="pill">' + esc(cp.status === 'done' ? 'Sent' : cp.status === 'sending' ? 'Sending' : 'Draft') + '</span><span class="sub">' + cp.sent + ' sent</span></div></a>';
        }).join('') || '<p class="muted">None yet.</p>') + '</section>';
      var f = document.getElementById('cform');
      f.addEventListener('submit', function (e) { e.preventDefault(); api('campaigns', { method: 'POST', body: formData(f) }).then(function (x) { location.hash = '#/campaign/' + x.id; }).catch(fail); });
    });
  }
  function campaign(id) {
    setTab('texts');
    return api('campaigns/' + id).then(function (d) {
      var cp = d.campaign, n = d.remaining, owner = ME.role === 'owner';
      var cost = (n * 0.013).toFixed(2);
      view.innerHTML = '<div class="bar"><h1>' + esc(cp.name) + '</h1><a class="btn sm" href="#/campaigns">All campaigns</a></div>' +
        '<section class="card"><h2>Message</h2><p class="details">' + esc(cp.body) + (/\bstop\b/i.test(cp.body) ? '' : ' Reply STOP to opt out.') + '</p><p class="muted small">' + cp.sent + ' sent so far' + (cp.skipped ? ', ' + cp.skipped + ' skipped' : '') + '.</p></section>' +
        '<section class="card"><h2>' + n + ' people left to get it</h2>' + (d.preview.map(function (p) { return '<div class="row"><div class="row-main"><b>' + esc(p.name) + '</b><span class="sub">' + esc(p.phone) + '</span></div></div>'; }).join('') || '<p class="muted">Nobody left. Only people who agreed to texts are included.</p>') +
        (n > d.preview.length ? '<p class="muted small">And ' + (n - d.preview.length) + ' more.</p>' : '') +
        (n && owner ? '<button class="btn solid wide" id="csend"' + (d.texting ? '' : ' disabled') + '>Send to ' + n + ' people (about $' + cost + ')</button>' + (d.texting ? '' : '<p class="muted small">Connect texting in Settings first.</p>') : '') +
        (n && !owner ? '<p class="muted small">Only Jaden can send campaigns.</p>' : '') + '<p class="muted small" id="cprog"></p></section>' +
        (cp.status === 'draft' ? '<section class="card"><button class="btn danger wide" id="cdel">Delete this campaign</button></section>' : '');
      var cs = document.getElementById('csend');
      if (cs) cs.addEventListener('click', function () {
        if (!confirm('Send "' + cp.name + '" to ' + n + ' people now? This costs about $' + cost + ' in Twilio fees and cannot be taken back.')) return;
        cs.disabled = true; var prog = document.getElementById('cprog'), total = 0;
        (function step() {
          api('campaigns/' + cp.id + '/send', { method: 'POST' }).then(function (r) {
            total += r.sent; prog.textContent = total + ' sent' + (r.remaining ? ', ' + r.remaining + ' to go...' : '. Done.');
            if (r.remaining && r.sent + r.skipped > 0) step(); else { toast('Campaign sent'); setTimeout(function () { campaign(cp.id); }, 800); }
          }).catch(function (e) { cs.disabled = false; fail(e); });
        })();
      });
      var cd = document.getElementById('cdel'); if (cd) cd.addEventListener('click', function () { if (!confirm('Delete this campaign?')) return; api('campaigns/' + cp.id, { method: 'DELETE' }).then(function () { location.hash = '#/campaigns'; }).catch(fail); });
    });
  }
  function textingSettings() {
    if (ME.role === 'tech') return Promise.resolve('');
    return api('texting').then(function (t) {
      return '<section class="card"><h2>Texting and calls (Twilio)</h2>' + (t.configured ? '<p>Connected. Business number <b>' + esc(t.from) + '</b>' + (t.forward ? ', calls ring ' + esc(t.forward) : '') + '.</p>' : '<p class="muted small">Paste these from your Twilio account. The Auth Token is stored locked and is never shown again.</p>') +
        (ME.role === 'owner' ? '<form id="twf" class="form"><label>Account SID<input name="sid" maxlength="40" autocomplete="off" placeholder="' + (t.sid_end ? 'Saved, ends in ' + esc(t.sid_end) : 'AC...') + '"></label>' +
          '<label>Auth Token<input name="token" type="password" maxlength="64" autocomplete="off" placeholder="' + (t.configured ? 'Saved. Leave empty to keep it.' : '') + '"></label>' +
          '<div class="two"><label>Your Twilio number<input name="from" inputmode="tel" maxlength="20" value="' + esc(t.from) + '" placeholder="727-555-0100"></label><label>Forward calls to (your cell)<input name="forward" inputmode="tel" maxlength="20" value="' + esc(t.forward) + '"></label></div>' +
          '<button class="btn solid wide" type="submit">' + (t.configured ? 'Save changes' : 'Connect texting') + '</button></form>' : '') + '</section>';
    }).catch(function () { return ''; });
  }
  function stripeSettings() {
    if (ME.role !== 'owner') return Promise.resolve('');
    return api('stripe').then(function (t) {
      return '<section class="card"><h2>Banking (Mercury)</h2><p class="muted small">Paste your Mercury read-only token on the Banking page to see balances and deposits here. The CRM can only look, never move money.</p><a class="btn solid wide" href="#/bank">Open Banking</a></section>' +
        '<section class="card" id="stripecard"><h2>Card and bank payments (Stripe)</h2>' +
        (t.connected ? '<p>Connected' + (t.live ? '' : ' in <b>test mode</b>') + ' (key ending ' + esc(t.key_end) + '). Every invoice you send gets a Pay button for card or bank transfer, and it marks itself paid when the money comes in' + (t.webhook ? '' : ' (checked each time you open Invoices)') + '.</p><div class="acts"><button class="btn" id="stsync">Check for payments now</button><button class="btn" id="stoff">Disconnect Stripe</button></div>' :
          '<p class="muted small">Paste a restricted key from Stripe. It can make pay links and read payments, but it can never move money out. Stripe sends payments to the bank account set in your Stripe payout settings.</p>') +
        '<form id="stf" class="form"><label>Stripe restricted key<input name="key" type="password" maxlength="300" autocomplete="off" placeholder="' + (t.connected ? 'Saved. Paste a new one to replace it.' : 'rk_live_...') + '"></label><button class="btn solid wide" type="submit">' + (t.connected ? 'Replace key' : 'Connect Stripe') + '</button></form></section>';
    }).catch(function () { return ''; });
  }
  function metaSettings() {
    if (ME.role !== 'owner') return Promise.resolve('');
    return api('meta').then(function (t) {
      return '<section class="card" id="metacard"><h2>Facebook (Meta)</h2>' +
        (t.connected ? '<p>Connected to <b>' + esc(t.page || 'your page') + '</b>' + (t.ad_account ? ' and ad account <b>' + esc(t.ad_account) + '</b>' : '') + '. New lead-form leads and page messages land under Leads, checked each time you open Home.</p>' + (t.last ? '<p class="muted small">Last check: ' + esc(t.last) + '</p>' : '') +
          '<div class="acts"><button class="btn" id="mtsync">Pull from Facebook now</button><button class="btn" id="mtoff">Disconnect Facebook</button></div>' :
          '<p class="muted small">Paste an access token from Meta to bring in lead-ad leads, page messages and your ad numbers. The CRM only reads. It never posts, replies or spends.</p>' +
          '<ol class="steps small"><li>Go to developers.facebook.com, tap <b>My Apps</b>, then <b>Create App</b>, and pick <b>Business</b>. Link it to your J&amp;J business.</li>' +
          '<li>In <b>Meta Business Suite</b>, open <b>Settings</b>, then <b>Users</b>, then <b>System users</b>, and add one called J&amp;J CRM as Admin.</li>' +
          '<li>Tap <b>Assign assets</b> and give it your J&amp;J Facebook page and your ad account.</li>' +
          '<li>Tap <b>Generate new token</b>, pick the app, set it to never expire, and tick: pages_show_list, pages_read_engagement, pages_manage_metadata, pages_messaging, leads_retrieval, ads_read.</li>' +
          '<li>Copy the token and paste it below. Meta shows it once.</li></ol>') +
        '<form id="mtf" class="form"><label>Meta access token<input name="token" type="password" maxlength="600" autocomplete="off" placeholder="' + (t.connected ? 'Saved. Paste a new one to replace it.' : 'EA...') + '"></label><button class="btn solid wide" type="submit">' + (t.connected ? 'Replace token' : 'Connect Facebook') + '</button></form></section>';
    }).catch(function () { return ''; });
  }
  function hookMetaSettings() {
    var f = document.getElementById('mtf'); if (!f) return;
    f.addEventListener('submit', function (e) {
      e.preventDefault(); var b = formData(f), btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Checking with Meta...';
      api('meta', { method: 'PUT', body: b }).then(function (r) { toast('Connected to ' + r.page + (r.sync && r.sync.ok ? ': ' + r.sync.leads + ' leads, ' + r.sync.chats + ' chats' : '')); return settings(); }).catch(function (err) { btn.disabled = false; btn.textContent = 'Connect Facebook'; fail(err); });
    });
    var off = document.getElementById('mtoff'); if (off) off.addEventListener('click', function () { if (!confirm('Disconnect Facebook? Leads already pulled stay in the CRM.')) return; api('meta', { method: 'DELETE' }).then(settings).catch(fail); });
    var sy = document.getElementById('mtsync'); if (sy) sy.addEventListener('click', function () { sy.disabled = true; sy.textContent = 'Pulling...'; api('meta/sync', { method: 'POST' }).then(function (r) { toast(r.ok ? r.leads + ' new leads, ' + r.chats + ' chats with new messages' : r.error, !r.ok); settings(); }).catch(function (e) { sy.disabled = false; fail(e); }); });
  }
  function hookStripeSettings() {
    var f = document.getElementById('stf'); if (!f) return;
    f.addEventListener('submit', function (e) {
      e.preventDefault(); var b = formData(f), btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Checking with Stripe...';
      api('stripe', { method: 'PUT', body: b }).then(function (r) { toast(r.webhook ? 'Stripe connected' : 'Stripe connected. Payments get checked when you open Invoices.'); return settings(); }).catch(function (err) { btn.disabled = false; btn.textContent = 'Connect Stripe'; fail(err); });
    });
    var off = document.getElementById('stoff'); if (off) off.addEventListener('click', function () { if (!confirm('Disconnect Stripe? Invoices you already sent keep their pay buttons.')) return; api('stripe', { method: 'DELETE' }).then(settings).catch(fail); });
    var sy = document.getElementById('stsync'); if (sy) sy.addEventListener('click', function () { sy.disabled = true; api('stripe/sync', { method: 'POST' }).then(function () { toast('Checked'); sy.disabled = false; }).catch(function (e) { sy.disabled = false; fail(e); }); });
  }
  function hookTextingSettings() {
    var f = document.getElementById('twf'); if (!f) return;
    f.addEventListener('submit', function (e) {
      e.preventDefault(); var b = formData(f), btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Checking with Twilio...';
      api('texting', { method: 'PUT', body: b }).then(function (r) { if (r && r.warn) toast('Texting connected. ' + r.warn, true, 15000); else toast('Texting connected'); return settings(); }).catch(function (err) { btn.disabled = false; btn.textContent = 'Connect texting'; fail(err); });
    });
  }

  var teamCache = null;
  function teamList() {
    if (ME.role === 'tech') return Promise.resolve([]);
    if (teamCache) return Promise.resolve(teamCache);
    return api('users').then(function (d) { teamCache = d.users; return teamCache; }).catch(function () { return []; });
  }
  // ---------- invoices ----------
  var INV_ST = [['draft', 'Draft'], ['sent', 'Sent'], ['paid', 'Paid'], ['void', 'Void'], ['cancelled', 'Cancelled']];
  function invState(v) { return v.status === 'sent' && v.due_date && v.due_date < today() ? 'overdue' : v.status; }
  function invRow(v) {
    var st = invState(v);
    return '<a class="row" href="#/invoice/' + v.id + '"><div class="row-main"><b>' + esc(v.number) + ' · ' + esc(v.contact_company && v.contact_company !== v.contact_name ? v.contact_company : v.contact_name) + '</b>' +
      '<span class="sub">' + esc([v.job_title, v.status === 'paid' ? 'Paid ' + when(v.paid_at) : v.due_date ? 'Due ' + nice(v.due_date) : ''].filter(Boolean).join(' · ')) + '</span></div>' +
      '<div class="row-side">' + bizTag(v.business) + '<span class="pill inv-' + st + '">' + (st === 'overdue' ? 'Overdue' : esc(label(INV_ST, v.status))) + '</span><span class="amt">' + money(v.total) + '</span></div></a>';
  }
  function invoices(status) {
    setTab('invoices'); status = status || 'open';
    return Promise.all([api('invoices?status=' + status), ME.role === 'tech' ? { payments: [] } : api('payments').catch(function () { return { payments: [] }; }), ME.role === 'tech' ? { invoices: [] } : api('invoices?status=open')]).then(function (rr) {
      var d = rr[0], pays = rr[1].payments, openInv = rr[2].invoices;
      var s = d.summary;
      view.innerHTML = '<div class="bar"><h1>Invoices</h1>' + (ME.role === 'tech' ? '' : '<button class="btn sm" id="ibatch">Bill finished jobs</button>') + '</div>' +
        (s ? '<div class="stats"><a class="stat" href="#/invoices/sent"><b>' + money(s.owed) + '</b><span>Owed on ' + s.owed_n + '</span></a><a class="stat" href="#/invoices/overdue"><b>' + money(s.overdue) + '</b><span>Overdue on ' + s.overdue_n + '</span></a>' +
          '<a class="stat" href="#/invoices/paid"><b>' + money(s.paid_month) + '</b><span>Paid this month</span></a><a class="stat" href="#/invoices/draft"><b>' + s.drafts + '</b><span>Drafts to send</span></a></div>' : '') +
        '<div class="chips">' + [['open', 'Open'], ['draft', 'Drafts'], ['sent', 'Sent'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void'], ['all', 'All']].map(function (x) {
          return '<a class="chip' + (status === x[0] ? ' on' : '') + '" href="#/invoices/' + x[0] + '">' + x[1] + '</a>'; }).join('') + '</div>' +
        (pays.length ? '<section class="card"><h2>Zelle payments to check</h2><p class="muted small">Seen in your bank emails. Pick the invoice and confirm, or ignore it.</p>' + pays.map(function (p) {
          return '<div class="row"><div class="row-main"><b>' + money(p.amount) + ' from ' + esc(p.sender || 'unknown') + '</b><span class="sub">' + esc([p.paid_on ? nice(p.paid_on) : '', p.memo].filter(Boolean).join(' · ')) + '</span>' +
            '<select data-pinv="' + p.id + '">' + opts(openInv.map(function (v) { return [String(v.id), v.number + ' · ' + (v.contact_company || v.contact_name) + ' · ' + money(v.total)]; }), String(p.invoice_id || ''), 'Pick the invoice') + '</select></div>' +
            '<div class="row-side"><button class="btn solid sm" data-pok="' + p.id + '">Confirm paid</button><button class="btn sm" data-pno="' + p.id + '">Ignore</button></div></div>';
        }).join('') + '</section>' : '') +
        '<section class="card list">' + (d.invoices.map(invRow).join('') || '<p class="muted">No invoices here. Open a job and tap Make invoice, or ask Jarvis.</p>') + '</section>';
      var ib = document.getElementById('ibatch'); if (ib) ib.addEventListener('click', function () { ib.disabled = true; api('invoices/batch', { method: 'POST' }).then(function (r) { toast(r.made ? r.made + ' draft invoice' + (r.made > 1 ? 's' : '') + ' made. Check and send each one.' : 'No finished jobs are waiting for an invoice.'); return invoices('draft'); }).catch(function (e) { ib.disabled = false; fail(e); }); });
      [].forEach.call(view.querySelectorAll('[data-pok]'), function (b) {
        b.addEventListener('click', function () { var pid = b.getAttribute('data-pok'), sel = view.querySelector('[data-pinv="' + pid + '"]'); api('payments/' + pid + '/confirm', { method: 'POST', body: { invoice_id: sel.value } }).then(function () { toast('Marked paid'); return invoices(status); }).catch(fail); });
      });
      [].forEach.call(view.querySelectorAll('[data-pno]'), function (b) {
        b.addEventListener('click', function () { api('payments/' + b.getAttribute('data-pno') + '/ignore', { method: 'POST' }).then(function () { return invoices(status); }).catch(fail); });
      });
    });
  }
  function makeInvoice(jobId) {
    return api('invoices', { method: 'POST', body: { job_id: jobId } }).then(function (r) { toast('Invoice drafted'); location.hash = '#/invoice/' + r.id; });
  }
  function invoiceLink(v) { return location.origin + '/crm/i/' + v.token; }
  function invoice(id) {
    setTab('invoices');
    return api('invoices/' + id).then(function (d) {
      var v = d.invoice, items = []; try { items = JSON.parse(v.items); } catch (e) {}
      var st = invState(v), draft = v.status === 'draft', closed = v.status === 'paid' || v.status === 'void' || v.status === 'cancelled';
      var canBill = ME.role !== 'tech';
      var who = v.contact_company && v.contact_company !== v.contact_name ? v.contact_company : v.contact_name;
      function lineRow(it, i) {
        return '<div class="iline" data-i="' + i + '"><input class="idesc" maxlength="300" placeholder="Work or part" value="' + esc(it.desc) + '"' + (draft ? '' : ' disabled') + '>' +
          '<input class="iqty" inputmode="decimal" maxlength="8" value="' + esc(it.qty) + '"' + (draft ? '' : ' disabled') + ' aria-label="Qty">' +
          '<input class="iprice" inputmode="decimal" maxlength="12" value="' + esc(it.price) + '"' + (draft ? '' : ' disabled') + ' aria-label="Price">' +
          (draft ? '<button class="btn sm" type="button" data-rmline="' + i + '" aria-label="Remove line">X</button>' : '') + '</div>';
      }
      view.innerHTML = '<div class="bar"><h1>Invoice ' + esc(v.number) + '</h1><span class="pill inv-' + st + '">' + (st === 'overdue' ? 'Overdue' : esc(label(INV_ST, v.status))) + '</span></div>' +
        '<section class="card"><div class="facts"><div><span>Bill to</span><a href="#/contact/' + v.contact_id + '"><b>' + esc(who) + '</b></a>' + (who !== v.contact_name ? '<small>' + esc(v.contact_name) + '</small>' : '') + '</div>' +
        '<div><span>Job</span>' + (v.job_id ? '<a href="#/job/' + v.job_id + '"><b>' + esc(v.job_title) + '</b></a>' : '<b>None</b>') + '</div>' +
        '<div><span>Total</span><b id="itotal">' + money(v.total) + '</b></div><div><span>' + (v.status === 'paid' ? 'Paid' : 'Due') + '</span><b>' + esc(v.status === 'paid' ? when(v.paid_at) + (v.paid_method ? ' · ' + v.paid_method : '') : v.due_date ? nice(v.due_date) : 'On receipt') + '</b></div></div></section>' +
        '<form class="card form" id="iform"><h2>Lines</h2><div class="ihead"><span>Work or part</span><span>Qty</span><span>Price</span></div><div id="ilines">' + items.map(lineRow).join('') + '</div>' +
        (draft ? '<button class="btn sm" type="button" id="addline">+ Add a line</button>' : '') +
        '<div class="two"><label>Tax %<input name="tax_rate" inputmode="decimal" maxlength="6" value="' + esc(v.tax_rate || 0) + '"' + (draft ? '' : ' disabled') + '></label>' +
        '<label>Due date<input name="due_date" type="date" value="' + esc(v.due_date) + '"' + (closed ? ' disabled' : '') + '></label></div>' +
        '<label>Online pay link (Stripe, Square, Mercury or PayPal)<input name="pay_link" maxlength="500" placeholder="https://..." value="' + esc(v.pay_link) + '"' + (closed ? ' disabled' : '') + '></label>' +
        '<label>Note to the customer<textarea name="notes" rows="2" maxlength="1000"' + (closed ? ' disabled' : '') + '>' + esc(v.notes) + '</textarea></label>' +
        (closed ? '' : '<button class="btn solid wide" type="submit">Save</button>') + '</form>' +
        (canBill && !closed ? '<section class="card"><h2>Send it</h2><p class="muted small">Send opens Gmail or your messages app with the invoice link filled in. Nothing goes out until you tap send there. The customer sees the invoice at its own private link.</p>' +
          '<div class="acts"><button class="btn solid" id="semail">Send by email</button><button class="btn" id="stext">Send by text</button><button class="btn" id="slink">Copy the link</button>' +
          (v.status === 'sent' ? '<a class="btn" target="_blank" rel="noopener" href="' + esc(invoiceLink(v)) + '">See what they see</a>' : '') + '</div>' +
          (!d.pay_instructions && !v.pay_link ? '<p class="muted small">Tip: add how customers can pay (Zelle, check, card) in Settings so it shows on every invoice.</p>' : '') + '</section>' : '') +
        (canBill && v.status === 'sent' ? '<section class="card"><h2>Payment reminder</h2><p class="muted small">' + (st === 'overdue' ? 'This invoice is past due.' : 'Due ' + (v.due_date ? nice(v.due_date) : 'on receipt') + '.') + (v.reminded_at ? ' Last reminder ' + esc(when(v.reminded_at)) + (v.remind_count > 1 ? ' (' + v.remind_count + ' so far)' : '') + '.' : ' No reminder sent yet.') + ' It opens ready to send. You tap send.</p><div class="acts">' + (v.contact_phone ? '<button class="btn' + (st === 'overdue' ? ' solid' : '') + '" id="rtext">Remind by text</button>' : '') + (v.contact_email ? '<button class="btn" id="remail">Remind by email</button>' : '') + '</div></section>' : '') +
        (canBill && !closed ? '<section class="card"><h2>Got paid?</h2><div class="two"><label>How<select id="pmeth">' + opts(d.pay_methods.map(function (x) { return [x, x]; }), 'Zelle') + '</select></label><div></div></div><button class="btn solid wide" id="ipaid">Mark paid</button></section>' : '') +
        (ME.role === 'tech' && draft ? '<section class="card"><p class="muted">Saved as a draft. The office checks it and sends it to the customer.</p></section>' : '') +
        (canBill ? '<section class="card">' + (draft ? '<button class="btn danger wide" id="idel">Delete this draft</button>' : v.status === 'sent' ? '<button class="btn danger wide" id="ivoid">Void this invoice</button>' : v.status === 'paid' ? '<a class="btn wide" target="_blank" rel="noopener" href="' + esc(invoiceLink(v)) + '">Open the paid receipt</a>' : '') + '</section>' : '');
      var lines = document.getElementById('ilines');
      function readItems() { return [].map.call(lines.querySelectorAll('.iline'), function (r) { return { desc: r.querySelector('.idesc').value, qty: r.querySelector('.iqty').value, price: r.querySelector('.iprice').value }; }); }
      function retotal() {
        var sub = readItems().reduce(function (a, it) { return a + (parseFloat(it.qty) || 0) * (parseFloat(String(it.price).replace(/[$,]/g, '')) || 0); }, 0);
        var rate = parseFloat(document.querySelector('[name=tax_rate]').value) || 0;
        document.getElementById('itotal').textContent = money(Math.round((sub + sub * rate / 100) * 100) / 100);
      }
      if (draft) {
        view.querySelector('#iform').addEventListener('input', retotal);
        document.getElementById('addline').addEventListener('click', function () { lines.insertAdjacentHTML('beforeend', lineRow({ desc: '', qty: 1, price: '' }, lines.children.length)); });
        lines.addEventListener('click', function (e) { var b = e.target.closest('[data-rmline]'); if (b) { b.parentNode.remove(); retotal(); } });
      }
      function save() {
        var f = document.getElementById('iform'), fv = function (n) { return f.querySelector('[name=' + n + ']').value; }, b = { due_date: fv('due_date'), pay_link: fv('pay_link'), notes: fv('notes') };
        if (draft) { b.items = readItems(); b.tax_rate = fv('tax_rate'); }
        return api('invoices/' + v.id, { method: 'PUT', body: b });
      }
      var iform = document.getElementById('iform');
      if (!closed) iform.addEventListener('submit', function (e) { e.preventDefault(); save().then(function () { toast('Saved'); return invoice(v.id); }).catch(fail); });
      function send(via) {
        save().then(function () { return api('invoices/' + v.id); }).then(function (d2) {
          var x = d2.invoice, link = invoiceLink(x);
          if (!(x.total > 0)) throw new Error('The total is $0. Add a price first.');
          var first = String(x.contact_name || '').split(' ')[0];
          var msg = 'Hi ' + first + ', here is your invoice ' + x.number + ' from J&J for ' + money(x.total) + (x.due_date ? ', due ' + nice(x.due_date) : '') + ': ' + link + '\n\nThank you,\nJaden';
          return api('invoices/' + v.id + '/send', { method: 'POST', body: { via: via } }).then(function (sr) {
            if (sr && sr.stripe && sr.stripe !== 'made') toast('Sent, but Stripe could not add the card pay button: ' + sr.stripe, true);
            if (via === 'email') window.open('https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(x.contact_email) + '&su=' + encodeURIComponent('Invoice ' + x.number + ' from J&J') + '&body=' + encodeURIComponent(msg.replace(': ' + link, '.\n\nView and pay it here: ' + link)), '_blank', 'noopener');
            else if (via === 'text') location.href = smsLink(x.contact_phone, msg);
            else if (navigator.clipboard) navigator.clipboard.writeText(link).then(function () { toast('Link copied'); }).catch(function () { prompt('Copy this link', link); });
            else prompt('Copy this link', link);
            setTimeout(function () { invoice(v.id); }, 700);
          });
        }).catch(fail);
      }
      var se = document.getElementById('semail'); if (se) se.addEventListener('click', function () { send('email'); });
      var stx = document.getElementById('stext'); if (stx) stx.addEventListener('click', function () { send('text'); });
      var sl = document.getElementById('slink'); if (sl) sl.addEventListener('click', function () { send('link'); });
      function remind(via) {
        var first = String(v.contact_name || '').split(' ')[0], link = invoiceLink(v);
        var msg = 'Hi ' + first + ', a friendly reminder that invoice ' + v.number + ' for ' + money(v.total) + (v.due_date ? (st === 'overdue' ? ' was due ' : ' is due ') + nice(v.due_date) : '') + '. You can see it and pay here: ' + link + '\nIf you already paid, thank you, and please ignore this.\n\nJaden';
        api('invoices/' + v.id + '/remind', { method: 'POST', body: { via: via } }).then(function () {
          if (via === 'text') location.href = smsLink(v.contact_phone, msg);
          else window.open('https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(v.contact_email) + '&su=' + encodeURIComponent('Reminder: invoice ' + v.number + ' from J&J') + '&body=' + encodeURIComponent(msg), '_blank', 'noopener');
          setTimeout(function () { invoice(v.id); }, 700);
        }).catch(fail);
      }
      var rt = document.getElementById('rtext'); if (rt) rt.addEventListener('click', function () { remind('text'); });
      var rm = document.getElementById('remail'); if (rm) rm.addEventListener('click', function () { remind('email'); });
      var ip = document.getElementById('ipaid'); if (ip) ip.addEventListener('click', function () { if (!confirm('Mark ' + v.number + ' paid?')) return; api('invoices/' + v.id + '/paid', { method: 'POST', body: { method: document.getElementById('pmeth').value } }).then(function () { toast('Marked paid'); return invoice(v.id); }).catch(fail); });
      var iv = document.getElementById('ivoid'); if (iv) iv.addEventListener('click', function () { if (!confirm('Void ' + v.number + '? Its link stops working for the customer.')) return; api('invoices/' + v.id + '/void', { method: 'POST' }).then(function () { toast('Voided'); return invoice(v.id); }).catch(fail); });
      var idl = document.getElementById('idel'); if (idl) idl.addEventListener('click', function () { if (!confirm('Delete this draft?')) return; api('invoices/' + v.id, { method: 'DELETE' }).then(function () { toast('Deleted'); location.hash = v.job_id ? '#/job/' + v.job_id : '#/invoices'; }).catch(fail); });
    });
  }

  var CL_STD = {
    'mobile mechanic': ['Confirm year, make, model and the complaint', 'Photo of the vehicle and mileage', 'Diagnose and show the customer the problem', 'Get OK on price before parts', 'Do the repair, torque to spec', 'Test drive', 'Clean up and photo of finished work', 'Mark done and invoice'],
    'marine': ['Confirm hull, engine make, model and hours', 'Photo of the engine and hour meter', 'Check fuel, oil, lower unit and impeller', 'Get OK on price before parts', 'Do the work', 'Run test on the muffs or water', 'Clean up and photo of finished work', 'Mark done and invoice'],
    'handyman': ['Walk the job with the customer', 'Photos before', 'Protect floors and furniture', 'Do the work', 'Clean up and haul away debris', 'Photos after', 'Walk through with the customer', 'Mark done and invoice'],
    'industrial': ['Check in with site contact and sign in', 'Safety: lockout and tagout, permits, PPE', 'Photos and measurements before', 'Do the work', 'Alignment and test run with sign-off', 'Clean up the area, release lockout', 'Photos after, time and parts logged', 'Mark done and invoice'],
  };
  function clKind(j) {
    var s = String(j.service || '').toLowerCase();
    if (/industr|millwright|weld|fabric/.test(s) || j.business === 'J&J Industrial Worx') return 'industrial';
    if (/marine|boat|jet/.test(s)) return 'marine';
    if (/mechanic|auto|car|truck|brake/.test(s)) return 'mobile mechanic';
    return 'handyman';
  }
  function applyStages(st) {
    if (!st) return;
    var extra = st.filter(function (x) { return !/^(new|contacted|quoted|won|lost)$/.test(x[0]); });
    var lab = {}; st.forEach(function (x) { lab[x[0]] = x[1]; });
    LEAD_ST = [['new', lab.new || 'New'], ['contacted', lab.contacted || 'Contacted']].concat(extra).concat([['quoted', lab.quoted || 'Quoted'], ['won', lab.won || 'Won'], ['lost', lab.lost || 'Lost'], ['outreach', 'Cold email'], ['prospect', 'Prospect']]);
    PIPE_ST = LEAD_ST.slice(0, 5 + extra.length);
    BOARD = PIPE_ST.slice();
  }
  function shrink(file) {
    return new Promise(function (resolve, reject) {
      var rd = new FileReader();
      rd.onerror = function () { reject(new Error('That photo could not be read.')); };
      rd.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('That photo could not be read.')); };
        img.onload = function () {
          var max = 1400, w = img.width, h = img.height, k = Math.min(1, max / Math.max(w, h));
          var cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          resolve(cv.toDataURL('image/jpeg', 0.8));
        };
        img.src = rd.result;
      };
      rd.readAsDataURL(file);
    });
  }
  // ---------- voice to text: a mic on every text box ----------
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var micBusy = null;
  function insertText(el, t) {
    t = String(t || '').trim(); if (!t) return;
    var v = el.value, sep = v && !/\s$/.test(v) ? ' ' : '';
    el.value = (v + sep + t).slice(0, el.maxLength > 0 ? el.maxLength : 100000);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
  }
  function micStop() { if (micBusy) { try { micBusy.stop(); } catch (e) {} } }
  function micStart(el, btn) {
    if (micBusy) { micStop(); return; }
    var done = function () { micBusy = null; btn.classList.remove('on'); btn.setAttribute('aria-label', 'Talk instead of typing'); };
    btn.classList.add('on'); btn.setAttribute('aria-label', 'Stop listening');
    if (SR) {
      var r = new SR(); r.lang = 'en-US'; r.interimResults = false; r.continuous = true;
      r.onresult = function (e) { for (var i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) insertText(el, e.results[i][0].transcript); };
      r.onerror = function (e) { if (e.error === 'not-allowed') toast('Allow the microphone for this site to talk instead of type.', true); };
      r.onend = done;
      micBusy = { stop: function () { r.stop(); } };
      try { r.start(); } catch (e) { done(); }
      return;
    }
    if (!navigator.mediaDevices || !window.MediaRecorder) { done(); toast('Voice typing is not available in this browser. Use the mic on your keyboard.', true); return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var rec = new MediaRecorder(stream), chunks = [];
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        var blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        if (!blob.size) { done(); return; }
        btn.classList.add('wait');
        var rd = new FileReader();
        rd.onload = function () {
          api('transcribe', { method: 'POST', body: { audio: String(rd.result).split(',')[1] || '' } }).then(function (x) { insertText(el, x.text); }).catch(fail).then(function () { btn.classList.remove('wait'); done(); });
        };
        rd.readAsDataURL(blob);
      };
      micBusy = { stop: function () { if (rec.state !== 'inactive') rec.stop(); } };
      rec.start();
      setTimeout(function () { if (micBusy && rec.state === 'recording') rec.stop(); }, 120000);
    }).catch(function () { done(); toast('Allow the microphone for this site to talk instead of type.', true); });
  }
  function addMics(root) {
    [].forEach.call((root || document).querySelectorAll('textarea, input[type=search], input[name=q], input[name=title], input[name=description], #scwords'), function (el) {
      if (el.disabled || el.readOnly || el.getAttribute('data-mic') || el.type === 'password' || el.type === 'date') return;
      el.setAttribute('data-mic', '1');
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'mic'; b.setAttribute('aria-label', 'Talk instead of typing'); b.title = 'Talk instead of typing';
      b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2z"/></svg>';
      b.addEventListener('click', function (e) { e.preventDefault(); micStart(el, b); });
      var wrap = document.createElement('span'); wrap.className = 'micwrap' + (el.tagName === 'TEXTAREA' ? ' ta' : '');
      el.parentNode.insertBefore(wrap, el); wrap.appendChild(el); wrap.appendChild(b);
    });
  }
  if (window.MutationObserver) new MutationObserver(function () { addMics(view); }).observe(view, { childList: true, subtree: true });
  window.addEventListener('hashchange', micStop);

  // ---------- Meta ads planner ----------
  var AD_ST = [['idea', 'Idea'], ['ready', 'Ready to post'], ['running', 'Running'], ['paused', 'Paused'], ['done', 'Done']];
  function ads() {
    setTab('ads');
    return Promise.all([api('ads'), api('meta/campaigns').catch(function () { return { campaigns: [] }; })]).then(function (rr) {
      var d = rr[0], mc = rr[1];
      var live = mc.connected ? '<section class="card list"><h2>Your Meta campaigns, last 30 days</h2>' + (mc.error ? '<p class="muted small">' + esc(mc.error) + '</p>' : '') +
        (mc.campaigns.map(function (c) { return '<div class="row"><div class="row-main"><b>' + esc(c.name) + '</b><span class="sub">' + esc([String(c.status || '').toLowerCase().replace(/_/g, ' '), c.daily ? money(c.daily) + '/day' : c.lifetime ? money(c.lifetime) + ' total' : '', c.clicks + ' clicks'].filter(Boolean).join(' · ')) + '</span></div><div class="row-side"><span class="amt">' + money(c.spend) + ' spent · ' + c.leads + ' leads' + (c.leads && c.spend ? ' · ' + money(c.spend / c.leads) + ' each' : '') + '</span></div></div>'; }).join('') || (mc.error ? '' : '<p class="muted">No campaigns in ' + esc(mc.account || 'your ad account') + ' yet.</p>')) + '<p class="muted small">Read from Meta. Start, stop and budget changes stay in Meta Ads Manager.</p></section>' :
        (ME.role === 'owner' ? '<section class="card"><p class="muted small">Connect Facebook in <a href="#/settings">Settings</a> to see your real campaign spend and leads here, and to bring lead-ad leads and page messages into Leads.</p></section>' : '');
      view.innerHTML = '<div class="bar"><h1>Facebook and Instagram ads</h1><button class="btn solid sm" id="adnew">+ New campaign</button></div>' + live +
        '<p class="muted pad small">Plan each ad here with Jarvis, then post it yourself in Meta Ads Manager. Leads from Facebook or Instagram are counted from the CRM, and you add the spend.</p>' +
        '<section class="card list">' + (d.ads.map(function (a) {
          var leads = a.leads != null ? a.leads : a.crm_leads, cpl = a.spend && leads ? a.spend / leads : null;
          return '<a class="row" href="#/ad/' + a.id + '"><div class="row-main"><b>' + esc(a.name) + '</b><span class="sub">' + esc([a.service, a.area, a.budget_day ? money(a.budget_day) + '/day' : '', a.start_date ? nice(a.start_date) + (a.end_date ? ' to ' + nice(a.end_date) : '') : ''].filter(Boolean).join(' · ')) + '</span></div>' +
            '<div class="row-side">' + (a.business ? bizTag(a.business) : '') + '<span class="pill">' + esc(label(AD_ST, a.status)) + '</span><span class="amt">' + leads + ' leads' + (cpl ? ' · ' + money(cpl) + ' each' : '') + '</span></div></a>';
        }).join('') || '<p class="muted">No campaigns yet. Tap New campaign and Jarvis will help write it.</p>') + '</section>';
      document.getElementById('adnew').addEventListener('click', function () {
        var n = prompt('Name the campaign, like Boat tune-ups spring or Handyman Madeira Beach:', ''); if (!n) return;
        api('ads', { method: 'POST', body: { name: n, business: curBiz() || 'J&J Coastal' } }).then(function (r) { location.hash = '#/ad/' + r.id; }).catch(fail);
      });
    });
  }
  function ad(id) {
    setTab('ads');
    return Promise.all([api('ads/' + id), trades()]).then(function (rr) {
      var a = rr[0].ad, tr = rr[1] || [];
      var f = function (n, lab, v, ph, type) { return '<label>' + lab + '<input name="' + n + '"' + (type ? ' type="' + type + '"' : '') + ' maxlength="200" placeholder="' + esc(ph || '') + '" value="' + esc(v == null ? '' : v) + '"></label>'; };
      view.innerHTML = '<div class="bar"><h1>' + esc(a.name) + '</h1><select id="adst">' + opts(AD_ST, a.status) + '</select></div>' +
        '<form class="card form" id="adf"><h2>The plan</h2>' + f('name', 'Name', a.name) +
        '<div class="two"><label>Business<select name="business">' + opts([['J&J Coastal', 'J&J Coastal'], ['J&J Industrial Worx', 'J&J Industrial Worx']], a.business || 'J&J Coastal') + '</select></label>' + f('service', 'Service', a.service, 'Boat tune-ups') + '</div>' +
        '<div class="two"><label>Goal<select name="goal">' + opts([['leads', 'Get leads (form)'], ['messages', 'Get messages'], ['calls', 'Get calls'], ['traffic', 'Visits to the website']], a.goal || 'leads') + '</select></label>' + f('budget_day', 'Budget per day ($)', a.budget_day, '20') + '</div>' +
        f('area', 'Area', a.area, 'Madeira Beach, Treasure Island, St. Pete Beach, 15 miles') +
        '<div class="two">' + f('start_date', 'Start', a.start_date, '', 'date') + f('end_date', 'End', a.end_date, '', 'date') + '</div>' +
        '<label>Who it is for<textarea name="audience" rows="2" maxlength="600" placeholder="Boat owners near the beaches, homeowners 35+, Airbnb hosts">' + esc(a.audience || '') + '</textarea></label>' +
        '<label>Notes for Jarvis (offer, season, photos you have)<textarea name="notes" rows="2" maxlength="1500">' + esc(a.notes || '') + '</textarea></label>' +
        '<h2>The ad</h2><button class="btn sm" type="button" id="adwrite">Ask Jarvis to write 3 versions</button><div id="advars"></div>' +
        f('headline', 'Headline', a.headline) + '<label>Main text<textarea name="primary_text" rows="4" maxlength="1500">' + esc(a.primary_text || '') + '</textarea></label>' +
        '<div class="two">' + f('description', 'Description', a.description) + f('cta', 'Button', a.cta, 'Get quote') + '</div>' +
        '<h2>Results</h2><div class="two">' + f('spend', 'Spent so far ($)', a.spend) + f('leads', 'Leads (leave empty to count from the CRM)', a.leads) + '</div>' +
        '<button class="btn solid wide" type="submit">Save</button></form>' +
        '<section class="card"><h2>Post it</h2><p class="small">Open Ads Manager, make a new campaign with this goal and budget, and paste the headline and text. Tag new leads with the source Facebook so they count here.</p><div class="acts"><a class="btn solid" target="_blank" rel="noopener" href="https://adsmanager.facebook.com/">Open Meta Ads Manager</a><button class="btn" id="adcopy">Copy the ad text</button></div></section>' +
        '<section class="card"><button class="btn danger wide" id="addel">Delete this campaign</button></section>';
      var form = document.getElementById('adf');
      function save(extra) { var b = formData(form); Object.keys(extra || {}).forEach(function (k) { b[k] = extra[k]; }); return api('ads/' + a.id, { method: 'PUT', body: b }); }
      form.addEventListener('submit', function (e) { e.preventDefault(); save().then(function () { toast('Saved'); }).catch(fail); });
      document.getElementById('adst').addEventListener('change', function (e) { save({ status: e.target.value }).then(function () { toast('Updated'); }).catch(fail); });
      document.getElementById('adwrite').addEventListener('click', function () {
        var b = document.getElementById('adwrite'); b.disabled = true; b.textContent = 'Jarvis is writing...';
        save().then(function () { return api('ads/' + a.id + '/write', { method: 'POST', body: {} }); }).then(function (r) {
          b.disabled = false; b.textContent = 'Write 3 more';
          document.getElementById('advars').innerHTML = r.variants.map(function (v, i) { return '<div class="act"><b class="nk">Version ' + (i + 1) + '</b><p><b>' + esc(v.headline) + '</b>\n' + esc(v.primary_text) + '\n<i>' + esc(v.description) + ' · ' + esc(v.cta) + '</i></p><button class="btn sm solid" type="button" data-usev="' + i + '">Use this one</button></div>'; }).join('');
          [].forEach.call(view.querySelectorAll('[data-usev]'), function (u) { u.addEventListener('click', function () { var v = r.variants[+u.getAttribute('data-usev')]; ['headline', 'primary_text', 'description', 'cta'].forEach(function (k) { form.querySelector('[name=' + k + ']').value = v[k] || ''; }); toast('Copied into the ad. Tap Save.'); }); });
        }).catch(function (e) { b.disabled = false; b.textContent = 'Ask Jarvis to write 3 versions'; fail(e); });
      });
      document.getElementById('adcopy').addEventListener('click', function () { var t = [form.querySelector('[name=headline]').value, form.querySelector('[name=primary_text]').value, form.querySelector('[name=description]').value].filter(Boolean).join('\n\n'); if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { toast('Copied'); }).catch(function () { prompt('Copy this', t); }); else prompt('Copy this', t); });
      document.getElementById('addel').addEventListener('click', function () { if (!confirm('Delete this campaign plan?')) return; api('ads/' + a.id, { method: 'DELETE' }).then(function () { location.hash = '#/ads'; }).catch(fail); });
    });
  }

  // ---------- tasks, team map, banking, county scanner ----------
  function tasksCard(list) {
    return '<section class="card"><div class="bar"><h2>Open tasks</h2><span class="muted small">' + list.length + ' open</span></div>' +
      '<form id="tkf" class="taskadd"><input name="title" maxlength="200" placeholder="Add a task, like Call Derek about the compressor" required><input name="due_date" type="date" aria-label="Due"><button class="btn solid sm" type="submit">Add</button></form>' +
      (list.length ? '<div class="tasks">' + list.map(function (t) {
        var late = t.due_date && t.due_date < today();
        return '<label class="task"><input type="checkbox" data-tk="' + t.id + '"><span>' + esc(t.title) + (t.contact_name ? ' <a href="#/contact/' + t.contact_id + '" class="muted">· ' + esc(t.contact_name) + '</a>' : '') + '</span>' + (t.due_date ? '<em class="' + (late ? 'late' : '') + '">' + esc(t.due_date === today() ? 'Today' : nice(t.due_date)) + '</em>' : '') + '</label>';
      }).join('') + '</div>' : '<p class="muted small">Nothing open. Add anything you need to remember.</p>') + '</section>';
  }
  function hookTasks(after) {
    var f = document.getElementById('tkf');
    if (f) f.addEventListener('submit', function (e) { e.preventDefault(); api('tasks', { method: 'POST', body: formData(f) }).then(function () { toast('Task added'); after(); }).catch(fail); });
    [].forEach.call(view.querySelectorAll('[data-tk]'), function (b) { b.addEventListener('change', function () { api('tasks/' + b.getAttribute('data-tk'), { method: 'PUT', body: { done: b.checked } }).then(function () { toast('Done'); setTimeout(after, 300); }).catch(fail); }); });
  }

  // ---- Job tracker: On my way, arrival time, response time ----
  function utcMs(ts) { return ts ? Date.parse(String(ts).replace(' ', 'T') + 'Z') : NaN; }
  function clockAt(ms) { return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function mins(a, b) { return Math.max(0, Math.round((b - a) / 60000)); }
  function etaLine(j) {
    if (j.eta_min == null) return 'Working out the arrival time from their phone\'s location';
    var at = utcMs(j.eta_calc_at) + j.eta_min * 60000;
    return 'About ' + j.eta_min + ' min away' + (j.eta_mi != null ? ', ' + j.eta_mi + ' mi' : '') + '. Arrives around ' + clockAt(at) + (j.eta_src === 'google' ? ' (Google drive time)' : ' (estimate)');
  }
  function lateBy(j) {
    if (!j.start_time || !j.scheduled_for || j.eta_min == null) return 0;
    var due = new Date(j.scheduled_for + 'T' + j.start_time).getTime(), at = utcMs(j.eta_calc_at) + j.eta_min * 60000;
    return at > due + 5 * 60000 ? Math.round((at - due) / 60000) : 0;
  }
  function tripCard(j) {
    if (['scheduled', 'in_progress'].indexOf(j.status) < 0 && !j.enroute_at) return '';
    var going = j.enroute_at && !j.arrived_at;
    return '<section class="card"><h2>Getting there</h2>' +
      (j.arrived_at ? '<p>On site since ' + esc(clockAt(utcMs(j.arrived_at))) + (j.enroute_at ? '. Drive took ' + hrs(mins(utcMs(j.enroute_at), utcMs(j.arrived_at))) : '') + '.</p>'
        : going ? '<p><b>' + esc(j.enroute_name || 'Someone') + ' is on the way.</b> ' + esc(etaLine(j)) + '.</p><button class="btn solid wide" id="trhere">I\'m here</button><button class="btn sm" id="trcancel">Not going after all</button>'
        : '<button class="btn solid wide" id="trgo">On my way</button><p class="muted small">Starts your timer on this job and, if you agreed to share location, shows the office when you will get there. Tap I\'m here when you arrive, or it marks you there when you pull up.</p>') + '</section>';
  }
  function hookTrip(j, after) {
    function go(action, msg) { return api('jobs/' + j.id + '/trip', { method: 'POST', body: { action: action } }).then(function (r) { toast(msg); if (action === 'go') { syncGeo(); if (r.needs_consent) toast('Turn on location sharing in Settings so the office sees when you will arrive', false, 6000); } return after(); }).catch(fail); }
    var g = document.getElementById('trgo'), h = document.getElementById('trhere'), c = document.getElementById('trcancel');
    if (g) g.addEventListener('click', function () { g.disabled = true; go('go', 'On your way. Timer started'); });
    if (h) h.addEventListener('click', function () { h.disabled = true; go('here', 'Marked on site'); });
    if (c) c.addEventListener('click', function () { go('cancel', 'Cleared'); });
  }
  function addrCard(a) {
    var q = a.lat != null ? a.lat + ',' + a.lng : a.address, best = (a.eta || [])[0];
    var etaMsg = best ? 'Hi' + (/^Text from/.test(a.contact_name || '') ? '' : ' ' + String(a.contact_name || '').split(' ')[0]) + ', thanks, we got your address (' + a.address + '). Our closest tech is about ' + best.min + ' minutes away. I will confirm your time shortly. - Jaden' : '';
    return '<div class="addrc"><div class="row"><div class="row-main"><a href="#/texts/' + a.contact_id + '"><b>' + esc(a.contact_name) + '</b></a><span class="sub">' + esc(a.address) + ' · texted ' + esc(when(a.created_at)) + '</span>' +
      (a.lat == null ? '<span class="sub">Could not pin this address exactly. Check the map before you go.</span>' : '') +
      ((a.eta || []).length ? '<span class="sub">' + a.eta.map(function (e) { return esc((e.from === 'tech' ? e.who : 'From the shop') + ': about ' + e.min + ' min, ' + e.mi + ' mi' + (e.src === 'google' ? ' (Google drive time)' : '')); }).join('<br>') + '</span>' : '') +
      (a.eta_sent_at ? '<span class="sub">ETA text sent automatically ' + esc(when(a.eta_sent_at)) + '.</span>' : '') + '</div></div>' +
      '<iframe class="map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="Map of ' + esc(a.address) + '" src="https://www.google.com/maps?q=' + encodeURIComponent(q) + '&z=14&output=embed"></iframe>' +
      '<div class="acts"><a class="btn sm" target="_blank" rel="noopener" href="' + esc(mapsDir(a.address)) + '">Directions</a>' +
      (etaMsg && a.contact_phone && a.sms_opt_in !== 0 && !a.eta_sent_at ? '<button class="btn solid sm" data-etatext="' + a.contact_id + '" data-msg="' + esc(etaMsg) + '">Text them the ETA</button>' : '') +
      (a.job_id ? '<a class="btn sm" href="#/job/' + a.job_id + '">Open the job</a>' : '<button class="btn sm" data-mkjob="' + a.id + '">Make a job here</button>') + '</div></div>';
  }
  function hookAddr(root) {
    [].forEach.call(root.querySelectorAll('[data-etatext]'), function (b) { b.addEventListener('click', function () { try { sessionStorage.setItem('jjcrm_draft_' + b.getAttribute('data-etatext'), b.getAttribute('data-msg')); } catch (e) {} if ((location.hash || '') === '#/texts/' + b.getAttribute('data-etatext')) { var ta = document.querySelector('#tform [name=body]'); if (ta) { ta.value = b.getAttribute('data-msg'); ta.focus(); } } else location.hash = '#/texts/' + b.getAttribute('data-etatext'); }); });
    [].forEach.call(root.querySelectorAll('[data-mkjob]'), function (b) { b.addEventListener('click', function () { b.disabled = true; api('textaddr/' + b.getAttribute('data-mkjob') + '/job', { method: 'POST' }).then(function (r) { toast('Job made for today'); location.hash = '#/job/' + r.id; }).catch(fail); }); });
  }
  var trackTimer = null;
  function tracker() {
    setTab('tracker');
    if (trackTimer) { clearInterval(trackTimer); trackTimer = null; }
    return Promise.all([api('tracker'), api('textaddr').catch(function () { return { addresses: [], auto: false }; })]).then(function (rr) {
      var d = rr[0], ta = rr[1];
      var byId = {}; d.people.forEach(function (p) { byId[p.id] = p; });
      var going = d.jobs.filter(function (j) { return j.enroute_at && !j.arrived_at; });
      var row = function (j) {
        var who = j.enroute_name || j.assigned_name || 'Nobody assigned', state, extra = '', late = 0;
        if (j.enroute_at && !j.arrived_at) {
          var p = byId[j.enroute_by];
          state = p && !p.loc_consent_at ? 'On the way since ' + clockAt(utcMs(j.enroute_at)) + '. No arrival time: they have not agreed to share location.' : etaLine(j) + '.';
          late = lateBy(j);
          if (j.eta_calc_at && Date.now() - utcMs(j.eta_calc_at) > 10 * 60000) extra = ' Last update ' + when(j.eta_calc_at) + '.';
        } else if (j.arrived_at) {
          state = 'On site since ' + clockAt(utcMs(j.arrived_at)) + '.' + (j.enroute_at ? ' Drive ' + hrs(mins(utcMs(j.enroute_at), utcMs(j.arrived_at))) + '.' : '') + ' Response time ' + hrs(mins(utcMs(j.created_at), utcMs(j.arrived_at))) + ' from booking.';
        } else if (j.status === 'done') state = 'Done.';
        else state = 'Not on the way yet' + (j.start_time ? '. Starts ' + time12(j.start_time) : '') + '.';
        var tag = j.enroute_at && !j.arrived_at ? (late ? '<span class="tag late">' + late + ' min late</span>' : '<span class="tag later">On the way</span>') : j.arrived_at && j.status !== 'done' ? '<span class="tag due">On site</span>' : '';
        var etaText = j.enroute_at && !j.arrived_at && j.eta_min != null ? (j.enroute_name || 'Our tech') + ' from J&J is on the way and should be there in about ' + j.eta_min + ' minutes.' : '';
        return '<div class="row trk"><div class="row-main"><a href="#/job/' + j.id + '"><b>' + (j.start_time ? esc(time12(j.start_time)) + ' · ' : '') + esc(j.title) + '</b></a>' +
          '<span class="sub">' + esc([j.contact_name, jobLoc(j), who].filter(Boolean).join(' · ')) + '</span><span class="sub">' + esc(state + extra) + '</span></div>' +
          '<div class="row-side">' + tag + (etaText && j.contact_phone ? '<button class="btn sm" data-eta="' + j.contact_id + '" data-msg="' + esc(etaText) + '">Text client the ETA</button>' : '') + '</div></div>';
      };
      view.innerHTML = '<div class="bar"><h1>Job tracker</h1><button class="btn sm" id="trref">Refresh</button></div>' +
        '<section class="card"><h2>Addresses texted in</h2>' + (ta.addresses.map(addrCard).join('') || '<p class="muted">When a customer texts an address to your business number, it shows up here on the map with directions and how far your closest tech is.</p>') +
        (ME.role === 'owner' ? '<label class="check"><input type="checkbox" id="etaauto"' + (ta.auto ? ' checked' : '') + '> <span>Text the customer the ETA automatically when they text an address</span></label><p class="muted small">Off means you tap Text them the ETA and send it yourself.</p>' : '') + '</section>' +
        '<section class="card list"><h2>On the way now</h2>' + (going.map(row).join('') || '<p class="muted">Nobody is on the way right now. Techs tap On my way on the job.</p>') + '</section>' +
        '<section class="card list"><h2>Today</h2>' + (d.jobs.filter(function (j) { return !(j.enroute_at && !j.arrived_at); }).map(row).join('') || '<p class="muted">No jobs on today\'s schedule.</p>') + '</section>' +
        '<p class="muted pad small">Arrival times use the tech\'s phone location, shared only while their job timer runs and only if they agreed. ' + (d.routes ? 'Drive times come from Google when available, otherwise an estimate.' : 'Times are an estimate from distance. Add your Google key in Settings for real drive times.') + ' Refreshes every minute.</p>';
      document.getElementById('trref').addEventListener('click', function () { tracker().catch(fail); });
      hookAddr(view);
      var ea = document.getElementById('etaauto'); if (ea) ea.addEventListener('change', function () { api('textaddr/auto', { method: 'PUT', body: { on: ea.checked } }).then(function () { toast(ea.checked ? 'ETA texts now go out on their own' : 'ETA texts wait for you'); }).catch(fail); });
      [].forEach.call(view.querySelectorAll('[data-eta]'), function (b) { b.addEventListener('click', function () { try { sessionStorage.setItem('jjcrm_draft_' + b.getAttribute('data-eta'), b.getAttribute('data-msg')); } catch (e) {} location.hash = '#/texts/' + b.getAttribute('data-eta'); }); });
      trackTimer = setInterval(function () { if ((location.hash || '').indexOf('#/tracker') !== 0) { clearInterval(trackTimer); trackTimer = null; return; } tracker().catch(function () {}); }, 60000);
    });
  }
  function teamMap() {
    setTab('map');
    return api('team-map').then(function (d) {
      var on = d.people.filter(function (p) { return p.clock_job; });
      view.innerHTML = '<div class="bar"><h1>Map and GPS</h1><button class="btn sm" id="tmref">Refresh</button></div>' +
        '<section class="card"><h2>This week on the map</h2><img class="map bigmap" id="tmimg" alt="Map of this week\'s jobs and who is on the clock" src="/crm/api/team-map/img?t=' + Date.now() + '"><p class="muted small" id="tmkey">Red pins: today\'s jobs, numbered in order. Orange: later this week. Blue T: someone on the clock. Green H: home base.</p></section>' +
        '<p class="muted pad small">You see someone here only while their job timer is running and only if they agreed to share their location. When they stop the timer, their location is removed.</p>' +
        '<section class="card"><h2>On the clock now</h2>' + (on.length ? on.map(function (p) {
          var has = p.lat != null;
          return '<div class="tmp"><div class="row"><div class="row-main"><b>' + esc(p.name) + '</b><span class="sub">' + esc('On ' + (p.job_title || 'a job') + ' since ' + when(p.started_at)) + (has ? esc(' · seen ' + when(p.at)) : esc(p.loc_consent_at ? ' · waiting for their phone to share location' : ' · has not agreed to share location')) + '</span></div><div class="row-side"><a class="btn sm" href="#/job/' + p.clock_job + '">Job</a>' + (has ? '<a class="btn sm" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + p.lat + ',' + p.lng + '">Directions</a>' : '') + '</div></div>' +
            (has ? '<iframe class="map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="' + esc(p.name) + ' location" src="https://www.google.com/maps?q=' + p.lat + ',' + p.lng + '&z=13&output=embed"></iframe>' : '') + '</div>';
        }).join('') : '<p class="muted">Nobody is clocked in right now.</p>') + '</section>' +
        '<section class="card list"><h2>Jobs today</h2>' + (d.jobs.map(function (j) { var loc = jobLoc(j); return '<div class="row"><div class="row-main"><a href="#/job/' + j.id + '"><b>' + (j.start_time ? esc(time12(j.start_time)) + ' · ' : '') + esc(j.title) + '</b></a><span class="sub">' + esc([j.assigned_name, j.contact_name, loc].filter(Boolean).join(' · ')) + '</span></div><div class="row-side">' + (loc ? '<a class="btn sm" target="_blank" rel="noopener" href="' + esc(mapsDir(loc)) + '">Directions</a>' : '') + '</div></div>'; }).join('') || '<p class="muted">No jobs on the schedule today.</p>') + '</section>';
      document.getElementById('tmref').addEventListener('click', function () { teamMap().catch(fail); });
      var im = document.getElementById('tmimg'); im.addEventListener('error', function () {
        var first = d.jobs.map(jobLoc).filter(Boolean)[0] || '516 129th Ave E, Madeira Beach, FL 33708';
        var f = document.createElement('iframe'); f.className = 'map bigmap'; f.loading = 'lazy'; f.title = 'Map'; f.referrerPolicy = 'no-referrer-when-downgrade';
        f.src = 'https://www.google.com/maps?q=' + encodeURIComponent(first) + '&z=11&output=embed'; im.replaceWith(f);
        document.getElementById('tmkey').textContent = 'Showing ' + (d.jobs.length ? 'the first job today' : 'home base') + '. The pin map of every job and tech turns on once Maps Static API is enabled in Google Cloud.';
      });
    });
  }
  var geoWatch = null, geoLast = 0;
  function stopGeo() { if (geoWatch != null && navigator.geolocation) navigator.geolocation.clearWatch(geoWatch); geoWatch = null; }
  function syncGeo() {
    if (!navigator.geolocation) return;
    api('location').then(function (d) {
      if (!d.consent || !d.clocked_in) { stopGeo(); return; }
      if (geoWatch != null) return;
      geoWatch = navigator.geolocation.watchPosition(function (pos) {
        var now = Date.now(); if (now - geoLast < 120000) return; geoLast = now;
        api('location', { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy } }).then(function (r) { if (!r.tracking) stopGeo(); }).catch(function () {});
      }, function () { stopGeo(); }, { enableHighAccuracy: false, maximumAge: 60000, timeout: 30000 });
    }).catch(function () {});
  }
  function geoConsentCard() {
    return '<section class="card" id="geocard"><h2>Share my location while I am on a job</h2><p class="small">If you agree, the CRM shares this phone\'s location with the office only while your job timer is running, so they can see who is closest and send help. It stops when you stop the timer. It never tracks you off the clock. You can turn it off any time in Settings.</p><div class="acts"><button class="btn solid sm" id="geoyes">I agree</button><button class="btn sm" id="geono">No thanks</button></div></section>';
  }
  function hookGeoConsent(after) {
    var y = document.getElementById('geoyes'), n = document.getElementById('geono');
    if (y) y.addEventListener('click', function () { api('location/consent', { method: 'POST', body: { agree: true } }).then(function () { toast('Location sharing on while your timer runs'); try { localStorage.setItem('jjcrm_geo_asked', '1'); } catch (e) {} syncGeo(); after(); }).catch(fail); });
    if (n) n.addEventListener('click', function () { try { localStorage.setItem('jjcrm_geo_asked', '1'); } catch (e) {} var c = document.getElementById('geocard'); if (c) c.remove(); });
  }

  function bank() {
    setTab('bank');
    return api('bank').then(function (d) {
      if (!d.connected) {
        view.innerHTML = '<div class="bar"><h1>Banking</h1></div><section class="card"><h2>Connect Mercury (read only)</h2>' +
          '<p>See your balances and deposits here, and mark invoices paid when the money lands. The CRM can only look. It can never move money.</p>' +
          '<ol class="steps"><li>In Mercury, open <b>Settings</b>, then <b>API Tokens</b>.</li><li>Tap <b>Create token</b> and pick <b>Read Only</b>.</li><li>Copy the token and paste it below. Mercury shows it once.</li></ol>' +
          '<form id="mercf" class="form"><input name="token" type="password" autocomplete="off" placeholder="Paste the read-only token" required><button class="btn solid" type="submit">Connect</button></form>' +
          '<p class="muted small">The token is stored locked (encrypted) and is only used to read your accounts.</p></section>';
        var mf = document.getElementById('mercf');
        mf.addEventListener('submit', function (e) { e.preventDefault(); api('bank', { method: 'PUT', body: formData(mf) }).then(function () { toast('Mercury connected'); return bank(); }).catch(fail); });
        return;
      }
      if (d.error) { view.innerHTML = '<div class="bar"><h1>Banking</h1></div><section class="card"><p>' + esc(d.error) + '</p><button class="btn" id="mercoff">Disconnect Mercury</button></section>'; document.getElementById('mercoff').addEventListener('click', function () { api('bank', { method: 'DELETE' }).then(bank).catch(fail); }); return; }
      var matches = d.transactions.filter(function (x) { return x.matches.length && !x.matched; });
      view.innerHTML = '<div class="bar"><h1>Banking</h1><button class="btn sm" id="bkref">Refresh</button></div>' +
        '<div class="stats">' + d.accounts.map(function (a) { return '<div class="stat"><b>' + money(a.available != null ? a.available : a.current) + '</b><span>' + esc(a.name) + (a.last4 ? ' ··' + esc(a.last4) : '') + '</span></div>'; }).join('') +
        '<div class="stat"><b>' + money(d.in_month) + '</b><span>In this month</span></div><div class="stat"><b>' + money(d.out_month) + '</b><span>Out this month</span></div></div>' +
        (matches.length ? '<section class="card"><h2>Deposits that match an invoice</h2><p class="muted small">Same amount as an open invoice. Check it is the right customer, then mark it paid.</p>' + matches.map(function (x, i) {
          return '<div class="row"><div class="row-main"><b>' + money(x.amount) + ' from ' + esc(x.who || 'unknown') + '</b><span class="sub">' + esc(nice(x.date) + ' · ' + x.account) + '</span>' +
            '<select data-bkinv="' + i + '">' + opts(x.matches.map(function (v) { return [String(v.id), v.number + ' · ' + (v.contact_company || v.contact_name) + ' · ' + money(v.total)]; }), String(x.matches[0].id)) + '</select></div>' +
            '<div class="row-side"><button class="btn solid sm" data-bkok="' + i + '">Mark paid</button></div></div>';
        }).join('') + '</section>' : '') +
        '<section class="card list"><h2>Recent activity</h2><p class="muted small">A deposit with no invoice (cash job, client transfer) can count toward revenue on the Money page. No money moves.</p>' + (d.transactions.map(function (x, i) {
          return '<div class="row"><div class="row-main"><b>' + esc(x.who || x.kind || 'Transaction') + '</b><span class="sub">' + esc([nice(x.date), x.account, x.status !== 'sent' ? x.status : '', x.matched ? 'Matched to an invoice' : '', x.counted ? 'Counted as revenue' : ''].filter(Boolean).join(' · ')) + '</span></div><div class="row-side"><span class="amt' + (x.amount > 0 ? ' pos' : '') + '">' + (x.amount > 0 ? '+' : '') + money(x.amount) + '</span>' +
            (x.amount > 0 && !x.matched && x.status !== 'failed' && x.status !== 'cancelled' ? (x.counted ? '<button class="btn sm" data-bkrev="' + i + '">Undo revenue</button>' : '<select class="sm" data-bkbiz="' + i + '">' + opts(BIZ, BIZ[0]) + '</select><button class="btn sm" data-bkrev="' + i + '">Count as revenue</button>') : '') + '</div></div>';
        }).join('') || '<p class="muted">No recent activity.</p>') + '</section>' +
        '<section class="card"><button class="btn wide" id="mercoff">Disconnect Mercury</button></section>';
      document.getElementById('bkref').addEventListener('click', function () { bank().catch(fail); });
      document.getElementById('mercoff').addEventListener('click', function () { if (!confirm('Disconnect Mercury from the CRM?')) return; api('bank', { method: 'DELETE' }).then(bank).catch(fail); });
      [].forEach.call(view.querySelectorAll('[data-bkrev]'), function (b) { b.addEventListener('click', function () {
        var x = d.transactions[+b.getAttribute('data-bkrev')], undo = !!x.counted;
        if (!undo && !confirm('Count the ' + money(x.amount) + ' deposit from ' + (x.who || 'unknown') + ' as ' + (b.getAttribute('data-biz') || 'J&J Coastal') + ' revenue for ' + nice(x.date.slice(0, 10)) + '? No money moves.')) return;
        api('bank/revenue', { method: 'POST', body: { txn_id: x.id, amount: x.amount, who: x.who, date: x.date, business: view.querySelector('[data-bkbiz="' + b.getAttribute('data-bkrev') + '"]') ? view.querySelector('[data-bkbiz="' + b.getAttribute('data-bkrev') + '"]').value : '', undo: undo } }).then(function () { toast(undo ? 'Taken off revenue' : 'Counted as revenue'); return bank(); }).catch(fail);
      }); });
      [].forEach.call(view.querySelectorAll('[data-bkok]'), function (b) { b.addEventListener('click', function () {
        var x = matches[+b.getAttribute('data-bkok')], inv = view.querySelector('[data-bkinv="' + b.getAttribute('data-bkok') + '"]').value;
        if (!confirm('Mark this invoice paid with the ' + money(x.amount) + ' deposit from ' + (x.who || 'unknown') + '?')) return;
        api('bank/match', { method: 'POST', body: { invoice_id: inv, txn_id: x.id, amount: x.amount, who: x.who, date: x.date } }).then(function () { toast('Marked paid'); return bank(); }).catch(fail);
      }); });
    });
  }

  var STATES = [['12', 'Florida'], ['01', 'Alabama'], ['13', 'Georgia'], ['45', 'South Carolina'], ['37', 'North Carolina'], ['47', 'Tennessee'], ['28', 'Mississippi'], ['22', 'Louisiana'], ['48', 'Texas'], ['30', 'Montana'], ['16', 'Idaho'], ['56', 'Wyoming']];
  var SCAN_GOALS = [['calls', 'Call list'], ['emails', 'Intro emails'], ['mail', 'Mailers or drop-ins'], ['save', 'Just save them']];
  function scanner(st, hub) {
    setTab(hub ? 'addleads' : 'scan'); st = /^\d{2}$/.test(st || '') ? st : '12';
    return Promise.all([api('geo/counties?state=' + st), api('scan')]).then(function (rr) {
      var g = rr[0], info = rr[1], picked = null, cats = {}, goal = 'calls';
      view.innerHTML = (hub ? '<div class="bar"><h1>Add leads / Scrape data</h1></div>' +
          '<div class="bigacts"><a class="bigbtn" href="#/import"><b>Upload leads</b><span>Spreadsheet, CSV or paste a list</span></a><a class="bigbtn alt" href="#/new/lead"><b>+ Add one lead</b><span>A person or business</span></a><a class="bigbtn alt" href="#scmapbar"><b>Scan a county</b><span>Tap the map below</span></a></div><section class="card" id="scout"></section>' : '') +
        '<div class="bar" id="scmapbar"><' + (hub ? 'h2' : 'h1') + '>' + (hub ? 'Scan a county' : 'Market scanner') + '</' + (hub ? 'h2' : 'h1') + '><select id="scst" aria-label="State">' + opts(STATES, st) + '</select></div>' +
        '<p class="muted pad small">Tap a county. Jarvis asks what you are looking for, then pulls public business listings into a list you check before anything is added. ' + (rr[1].google ? 'Searching the free map data and Google.' : 'Searching the free map data. Add your Google key in Settings to search Google too.') + '</p>' +
        '<section class="card scanmap"><svg viewBox="0 0 ' + g.width + ' ' + g.height + '" role="img" aria-label="County map">' + g.counties.map(function (c) { return '<path d="' + c.d + '" data-f="' + c.fips + '" data-n="' + esc(c.name) + '"><title>' + esc(c.name) + '</title></path>'; }).join('') + '</svg>' +
        '<select id="sccounty" aria-label="Or pick a county">' + opts(g.counties.map(function (c) { return [c.fips, c.name + ' County']; }), '', 'Or pick a county from the list') + '</select></section>' +
        '<section class="card" id="scask" hidden></section><section class="card" id="scres" hidden></section>' +
        '<section class="card list"><h2>Past scans</h2>' + (info.scans.map(function (s) { return '<div class="row"><div class="row-main"><b>' + esc(s.county) + ': ' + esc(s.what) + '</b><span class="sub">' + esc(when(s.created_at) + ' · found ' + s.found + (s.added ? ' · added ' + s.added : '')) + '</span></div></div>'; }).join('') || '<p class="muted small">No scans yet.</p>') + '</section>';
      if (hub) scoutUI(document.getElementById('scout'));
      if (hub) view.insertAdjacentHTML('beforeend', '<section class="card"><h2>Other public lists</h2><p class="small">Florida business filings are public on <a target="_blank" rel="noopener" href="https://dos.fl.gov/sunbiz/">Sunbiz</a>. Your county property appraiser can give you a property list as a spreadsheet; bring either one in with <a href="#/import">Upload leads</a>.</p><p class="muted small">Vehicle registration and DMV records are left out on purpose: federal law (the Driver\'s Privacy Protection Act) bars using them for marketing. Texts only go to people who opted in, so use these lists for calls, mailers, emails and drop-ins.</p></section>');
      var svg = view.querySelector('.scanmap svg'), ask = document.getElementById('scask'), resBox = document.getElementById('scres');
      document.getElementById('scst').addEventListener('change', function (e) { location.hash = (hub ? '#/addleads/' : '#/scan/') + e.target.value; });
      var jump = view.querySelector('a[href="#scmapbar"]');
      if (jump) jump.addEventListener('click', function (e) { e.preventDefault(); document.getElementById('scmapbar').scrollIntoView({ behavior: 'smooth' }); });
      function pick(fips) {
        var c = g.counties.filter(function (x) { return x.fips === fips; })[0]; if (!c) return;
        picked = c;
        [].forEach.call(svg.querySelectorAll('path'), function (p) { p.classList.toggle('on', p.getAttribute('data-f') === fips); });
        document.getElementById('sccounty').value = fips;
        ask.hidden = false; resBox.hidden = true;
        ask.innerHTML = '<div class="jarvis-ask"><b class="nk">Jarvis</b><p>What are you looking for in <b>' + esc(c.name) + ' County</b>? Pick one or more.</p></div>' +
          '<div class="chips">' + info.categories.map(function (k) { return '<button class="chip' + (cats[k.key] ? ' on' : '') + '" data-cat="' + k.key + '">' + esc(k.label) + '</button>'; }).join('') + '</div>' +
          '<label>Or type a word in the business name<input id="scwords" maxlength="60" placeholder="For example: seafood, welding, marine"></label>' +
          '<div class="jarvis-ask"><b class="nk">Jarvis</b><p>What is the plan for this list?</p></div><div class="chips">' + SCAN_GOALS.map(function (x) { return '<button class="chip' + (goal === x[0] ? ' on' : '') + '" data-goal="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>' +
          '<button class="btn solid wide" id="scgo">Scan ' + esc(c.name) + ' County</button>';
        [].forEach.call(ask.querySelectorAll('[data-cat]'), function (b) { b.addEventListener('click', function () { var k = b.getAttribute('data-cat'); cats[k] = !cats[k]; b.classList.toggle('on', !!cats[k]); }); });
        [].forEach.call(ask.querySelectorAll('[data-goal]'), function (b) { b.addEventListener('click', function () { goal = b.getAttribute('data-goal'); [].forEach.call(ask.querySelectorAll('[data-goal]'), function (x) { x.classList.toggle('on', x === b); }); }); });
        document.getElementById('scgo').addEventListener('click', run);
        ask.scrollIntoView({ behavior: 'smooth' });
      }
      function run() {
        var list = Object.keys(cats).filter(function (k) { return cats[k]; }), words = document.getElementById('scwords').value.trim();
        if (!list.length && words.length < 3) { toast('Pick what to look for, or type a word.', true); return; }
        var btn = document.getElementById('scgo'); btn.disabled = true; btn.textContent = 'Scanning ' + picked.name + ' County...';
        var q = { fips: picked.fips, categories: list, words: words, goal: goal };
        api('scan', { method: 'POST', body: Object.assign({ plan: 1 }, q) }).then(function (p) { return osmFetch(p.ql, p.hosts || [], 0); }).then(function (o) {
          return api('scan', { method: 'POST', body: Object.assign(o, q) });
        }).then(function (r) { btn.disabled = false; btn.textContent = 'Scan again'; show(r); }).catch(function (e) { btn.disabled = false; btn.textContent = 'Scan ' + picked.name + ' County'; fail(e); });
      }
      // Free OpenStreetMap business data, asked for straight from this device; keeps only what the CRM uses.
      function osmFetch(ql, hosts, i) {
        if (i >= hosts.length) return Promise.resolve({ osm: [], osm_err: 'no answer' });
        var ctl = window.AbortController ? new AbortController() : null, tm = setTimeout(function () { if (ctl) ctl.abort(); }, 55000);
        return fetch(hosts[i], { method: 'POST', body: 'data=' + encodeURIComponent(ql), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl ? ctl.signal : undefined }).then(function (r) {
          if (!r.ok) throw new Error(r.status === 429 ? 'busy' : 'status ' + r.status);
          return r.json();
        }).then(function (d) {
          clearTimeout(tm);
          var KEEP = ['name', 'shop', 'craft', 'amenity', 'industrial', 'man_made', 'landuse', 'building', 'office', 'leisure', 'tourism', 'service', 'product', 'phone', 'contact:phone', 'email', 'contact:email', 'website', 'contact:website', 'addr:housenumber', 'addr:street', 'addr:city', 'addr:postcode'];
          return { osm: (d.elements || []).filter(function (el) { return el.tags && el.tags.name; }).slice(0, 1500).map(function (el) {
            var t = {}; KEEP.forEach(function (k) { if (el.tags[k] != null) t[k] = String(el.tags[k]).slice(0, 200); });
            return { lat: el.lat != null ? el.lat : el.center && el.center.lat, lon: el.lon != null ? el.lon : el.center && el.center.lon, tags: t };
          }) };
        }).catch(function () { clearTimeout(tm); return osmFetch(ql, hosts, i + 1); });
      }
      function show(r) {
        resBox.hidden = false;
        var IND = /factor|mill|plant|food|meat|seafood|brewer|distill/i;
        resBox.innerHTML = '<div class="bar"><h2>' + r.results.length + ' found in ' + esc(r.county) + '</h2></div><p class="muted small">' + esc(r.what) + '. Ones with a phone or website are ticked. Check each before you reach out.</p>' +
          (r.results.length ? '<div class="scanlist">' + r.results.map(function (x, i) {
            return '<label class="srow"><input type="checkbox" data-sr="' + i + '"' + (x.phone || x.website ? ' checked' : '') + '><span><b>' + esc(x.name) + '</b><small>' + esc([x.category, x.address, x.phone, x.website].filter(Boolean).join(' · ')) + '</small></span></label>';
          }).join('') + '</div><button class="btn solid wide" id="scadd">Add the ticked ones to Prospects</button>' : '<p class="muted">Nothing listed for that here. Try another category or a nearby county.</p>') +
          '<p class="muted small">Business listings from OpenStreetMap contributors (ODbL). Public business info only. Texts only ever go to people who opted in, so use this list for calls, emails, mailers and drop-ins.</p>';
        var add = document.getElementById('scadd');
        if (add) add.addEventListener('click', function () {
          var rows = [].filter.call(resBox.querySelectorAll('[data-sr]'), function (b) { return b.checked; }).map(function (b) {
            var x = r.results[+b.getAttribute('data-sr')];
            return { name: x.name, company: x.name, phone: x.phone, email: x.email, address: x.address, service: IND.test(x.category) ? 'Industrial / Millwright' : '', business: IND.test(x.category) ? 'J&J Industrial Worx' : 'J&J Coastal', details: [x.category, x.website ? 'Website: ' + x.website : '', 'Found by county scan (' + r.county + ')'].filter(Boolean).join('\n') };
          });
          if (!rows.length) { toast('Tick at least one.', true); return; }
          add.disabled = true;
          api('contacts/import', { method: 'POST', body: { rows: rows, status: 'prospect', source: 'County scan' } }).then(function (d) {
            api('scan/' + r.scan_id + '/added', { method: 'POST', body: { added: d.added } }).catch(function () {});
            var next = goal === 'calls' ? '<a class="btn solid" href="#/calls/prospects">Open the call list</a>' : goal === 'emails' ? '<a class="btn solid" href="#/brain">Ask Jarvis to write the intro email</a>' : '<a class="btn solid" href="#/leads/prospect">See the prospects</a>';
            resBox.innerHTML = '<h2>Added ' + d.added + ' to Prospects</h2><p>' + (d.dupes ? d.dupes + ' were already in the CRM, so I skipped them. ' : '') + 'They are under Leads, then Prospects, and stay off the pipeline until they answer.</p><div class="acts">' + next + '<a class="btn" href="#/leads/prospect">See the prospects</a></div>';
          }).catch(function (e) { add.disabled = false; fail(e); });
        });
      }
      [].forEach.call(svg.querySelectorAll('path'), function (p) { p.addEventListener('click', function () { pick(p.getAttribute('data-f')); }); });
      document.getElementById('sccounty').addEventListener('change', function (e) { if (e.target.value) pick(e.target.value); });
    });
  }

  // ---------- Scout: Google search for public business listings ----------
  function scoutUI(box) {
    if (!box) return;
    var IND = /factor|mill|plant|food|meat|seafood|brewer|distill|manufactur|warehouse|industrial|processing|packing/i;
    api('scout').then(function (st) {
      if (!st.connected) {
        box.innerHTML = '<h2>Scout: search Google</h2><p class="muted small">Scout searches Google Maps business listings for you, like "sawmills in Polk County" or "marinas in Pinellas". It needs a Google key first.</p>' + (ME.role === 'owner' ? '<a class="btn" href="#/settings">Set up Google in Settings</a>' : '<p class="muted small">Ask Jaden to connect Google in Settings.</p>');
        return;
      }
      var last = null, picked = [];
      box.innerHTML = '<h2>Scout: search Google</h2><div class="jarvis-ask"><b class="nk">Scout</b><p>What are you looking for? Say it in plain words, like "food processing plants near Tampa" or "boat dealers in Pinellas".</p></div>' +
        '<form id="scoutf" class="form"><input name="q" maxlength="200" required placeholder="What should I find?"><button class="btn solid" type="submit">Search Google</button></form>' +
        '<div id="scoutres"></div><p class="muted small">Public business listings from Google Maps only. ' + st.used + ' of ' + st.free + ' free searches used this month. Scout stops at the free limit.</p>';
      var res = document.getElementById('scoutres');
      function show(r, more) {
        last = r; if (!more) picked = [];
        var start = picked.length; picked = picked.concat(r.results);
        var html = picked.map(function (x, i) {
          return '<label class="srow"><input type="checkbox" data-sc="' + i + '"' + (!x.in_crm && (x.phone || x.website) ? ' checked' : '') + (x.in_crm ? ' disabled' : '') + '><span><b>' + esc(x.name) + (x.in_crm ? ' (already in the CRM)' : '') + '</b><small>' + esc([x.category, x.address, x.phone, x.website].filter(Boolean).join(' · ')) + '</small></span></label>';
        }).join('');
        res.innerHTML = '<p class="small">Searched Google for <b>' + esc(r.query) + '</b>: ' + picked.length + ' found.</p>' + (picked.length ? '<div class="scanlist">' + html + '</div>' : '<p class="muted">Nothing found. Try other words or a bigger area.</p>') +
          '<div class="acts">' + (r.next ? '<button class="btn" id="scmore">Show 20 more</button>' : '') + (picked.length ? '<button class="btn solid" id="scadd2">Add the ticked ones to Prospects</button>' : '') + '</div>';
        var mo = document.getElementById('scmore');
        if (mo) mo.addEventListener('click', function () { mo.disabled = true; mo.textContent = 'Searching...'; api('scout/search', { method: 'POST', body: { page_token: r.next, query: r.query } }).then(function (x) { show(x, true); }).catch(function (e) { mo.disabled = false; mo.textContent = 'Show 20 more'; fail(e); }); });
        var ad = document.getElementById('scadd2');
        if (ad) ad.addEventListener('click', function () {
          var rows = [].filter.call(res.querySelectorAll('[data-sc]'), function (b) { return b.checked; }).map(function (b) {
            var x = picked[+b.getAttribute('data-sc')], ind = IND.test(x.category + ' ' + x.name + ' ' + (x.types || []).join(' '));
            return { name: x.name, company: x.name, phone: x.phone, address: x.address, service: ind ? 'Industrial / Millwright' : '', business: ind ? 'J&J Industrial Worx' : 'J&J Coastal', details: [x.category, x.website, x.maps].filter(Boolean).join(' · ') };
          });
          if (!rows.length) { toast('Tick at least one.', true); return; }
          ad.disabled = true;
          api('contacts/import', { method: 'POST', body: { rows: rows, status: 'prospect', source: 'Google (Scout)' } }).then(function (d) {
            res.innerHTML = '<h3>Added ' + d.added + ' to Prospects</h3><p>' + (d.dupes ? d.dupes + ' were already in the CRM, so I skipped them. ' : '') + 'They are under Leads, then Prospects, and stay off the pipeline until they answer.</p><div class="acts"><a class="btn solid" href="#/calls/prospects">Open the call list</a><a class="btn" href="#/leads/prospect">See Prospects</a></div>';
          }).catch(function (e) { ad.disabled = false; fail(e); });
        });
      }
      document.getElementById('scoutf').addEventListener('submit', function (e) {
        e.preventDefault(); var q = e.target.q.value.trim(), btn = e.target.querySelector('button'); btn.disabled = true; btn.textContent = 'Scout is searching...';
        api('scout/search', { method: 'POST', body: { q: q } }).then(function (r) { btn.disabled = false; btn.textContent = 'Search Google'; show(r); }).catch(function (err) { btn.disabled = false; btn.textContent = 'Search Google'; fail(err); });
      });
    }).catch(function () { box.remove(); });
  }
  function scoutSettings() {
    if (ME.role !== 'owner') return Promise.resolve('');
    return api('scout').then(function (t) {
      return '<section class="card"><h2>Google Places</h2><p class="muted small">One Google key turns on three things: Scout business search on Add leads, address suggestions as you type, and real drive times on the Job tracker.</p>' + (t.connected ? '<p>Connected. ' + t.used + ' of ' + t.free + ' free Scout searches used this month. Each part stops at Google\'s free monthly amount, so it stays free.</p><button class="btn" id="gkoff">Disconnect Google</button>' :
        '<p class="muted small">Scout uses Google\'s official Places search. Google gives 1,000 searches a month free (each search brings back up to 20 businesses), then charges $35 per 1,000. Scout stops at 1,000.</p>' +
        '<ol class="steps small"><li>Go to console.cloud.google.com and make a project called J&amp;J CRM.</li><li>Open <b>Billing</b> and link a payment method. Google needs one even for the free searches.</li><li>Open <b>APIs and services</b>, then <b>Library</b>, search for <b>Places API (New)</b> and tap <b>Enable</b>. Do the same for <b>Routes API</b>.</li><li>Open <b>Credentials</b>, tap <b>Create credentials</b>, then <b>API key</b>. Tap the key, set <b>API restrictions</b> to Places API (New) and Routes API, and save.</li><li>Copy the key and paste it below.</li></ol>') +
        '<form id="gkf" class="form"><label>Google API key<input name="key" type="password" maxlength="120" autocomplete="off" placeholder="' + (t.connected ? 'Saved. Paste a new one to replace it.' : 'AIza...') + '"></label><button class="btn solid wide" type="submit">' + (t.connected ? 'Replace key' : 'Connect Google') + '</button></form></section>';
    }).catch(function () { return ''; });
  }
  function hookScoutSettings() {
    var f = document.getElementById('gkf'); if (!f) return;
    f.addEventListener('submit', function (e) { e.preventDefault(); var b = formData(f), btn = f.querySelector('button'); btn.disabled = true; btn.textContent = 'Checking with Google...';
      api('scout', { method: 'PUT', body: b }).then(function () { toast('Google connected. Scout is ready on Add leads.'); return settings(); }).catch(function (err) { btn.disabled = false; btn.textContent = 'Connect Google'; fail(err); }); });
    var off = document.getElementById('gkoff'); if (off) off.addEventListener('click', function () { if (!confirm('Disconnect Google?')) return; api('scout', { method: 'DELETE' }).then(settings).catch(fail); });
  }

  // ---------- time, reports, reviews ----------
  function hrs(min) { min = Math.max(0, Math.round(min || 0)); var h = Math.floor(min / 60), m = min % 60; return (h ? h + 'h ' : '') + m + 'm'; }
  function timesheets(from) {
    setTab('time');
    var t = today(), f = /^\d{4}-\d{2}-\d{2}$/.test(from || '') ? from : today(-6);
    var to = ymd(new Date(new Date(f + 'T12:00:00').getTime() + 6 * 864e5));
    return api('timesheets?from=' + f + '&to=' + to).then(function (d) {
      var per = {};
      d.entries.forEach(function (e) { var k = e.user_name || e.username; per[k] = (per[k] || 0) + (e.minutes || 0); });
      var prev = ymd(new Date(new Date(f + 'T12:00:00').getTime() - 7 * 864e5)), next = ymd(new Date(new Date(f + 'T12:00:00').getTime() + 7 * 864e5));
      view.innerHTML = '<div class="bar"><h1>Time</h1><div class="calnav"><a class="btn sm" href="#/time/' + prev + '">Prev</a><a class="btn sm" href="#/time">This week</a><a class="btn sm" href="#/time/' + next + '">Next</a></div></div>' +
        '<p class="muted pad">' + esc(nice(d.from)) + ' to ' + esc(nice(d.to)) + '</p>' +
        (d.mine_open ? '<section class="card"><p><b>Your timer is running</b> on <a href="#/job/' + d.mine_open.job_id + '">' + esc(d.mine_open.title) + '</a> since ' + esc(when(d.mine_open.started_at)) + '.</p></section>' : '') +
        '<div class="stats">' + (Object.keys(per).map(function (k) { return '<div class="stat"><b>' + hrs(per[k]) + '</b><span>' + esc(k) + '</span></div>'; }).join('') || '<div class="stat"><b>0h</b><span>No time logged</span></div>') + '</div>' +
        '<section class="card list">' + (d.entries.map(function (e) {
          return '<a class="row" href="#/job/' + e.job_id + '"><div class="row-main"><b>' + esc(e.job_title) + '</b><span class="sub">' + esc([e.user_name || e.username, e.contact_name, when(e.started_at) + (e.ended_at ? '' : ' (running)'), e.note].filter(Boolean).join(' · ')) + '</span></div><div class="row-side"><span class="amt">' + hrs(e.minutes) + '</span></div></a>';
        }).join('') || '<p class="muted">No time this week. Open a job and tap Start timer when you get there.</p>') + '</section>';
    });
  }
  function bars(rows, key, labelKey) {
    var max = rows.reduce(function (a, r) { return Math.max(a, r[key] || 0); }, 0) || 1;
    return rows.map(function (r) { return '<div class="hbar"><span class="hl">' + esc(r[labelKey]) + '</span><span class="ht"><i style="width:' + Math.max(2, Math.round((r[key] || 0) / max * 100)) + '%"></i></span><b>' + money(r[key]) + '</b></div>'; }).join('');
  }
  function reports() {
    setTab('reports');
    return api('reports').then(function (d) {
      setTimeout(funnelCard, 0);
      var months = d.months.map(function (m) { return { label: new Date(m.month + '-15T12:00:00').toLocaleDateString(undefined, { month: 'short', year: '2-digit' }), paid: m.paid }; });
      var q = d.quotes, decided = q.won + q.lost;
      view.innerHTML = '<div class="bar"><h1>Reports</h1></div>' +
        '<div class="stats"><div class="stat"><b>' + money(d.year.paid) + '</b><span>Paid this year (' + d.year.n + ' invoices)</span></div><div class="stat"><b>' + money(d.year.avg) + '</b><span>Average paid invoice</span></div>' +
        '<a class="stat" href="#/invoices/sent"><b>' + money(d.owed.owed) + '</b><span>Owed on ' + d.owed.n + ' invoices</span></a><a class="stat" href="#/invoices/overdue"><b>' + money(d.owed.overdue) + '</b><span>Overdue on ' + d.owed.overdue_n + '</span></a></div>' +
        '<section class="card" id="funnel"></section>' +
        '<section class="card"><h2>Money in by month</h2>' + (months.length ? bars(months, 'paid', 'label') : '<p class="muted">No paid invoices yet.</p>') + '</section>' +
        '<section class="card"><h2>By business</h2>' + (d.businesses.length ? bars(d.businesses, 'paid', 'business') : '<p class="muted">Nothing yet.</p>') + '</section>' +
        '<section class="card"><h2>By trade</h2>' + (d.trades.length ? bars(d.trades, 'paid', 'trade') : '<p class="muted">Nothing yet.</p>') + '</section>' +
        '<section class="card"><h2>Quotes in the last 12 months</h2><p>' + q.won + ' approved, ' + q.lost + ' declined, ' + q.waiting + ' waiting' + (decided ? '. You win ' + Math.round(q.won / decided * 100) + '% of the quotes that get an answer.' : '.') + '</p></section>' +
        '<section class="card list"><h2>Best jobs by profit</h2><p class="muted small">Price minus the parts and costs logged on the job. Log costs on each job to make this exact.</p>' + (d.top_jobs.map(function (j) {
          return '<a class="row" href="#/job/' + j.id + '"><div class="row-main"><b>' + esc(j.title) + '</b><span class="sub">' + esc(j.contact_name) + (j.minutes ? ' · ' + hrs(j.minutes) + ' on site' : '') + '</span></div><div class="row-side"><span class="sub">' + money(j.amount) + ' − ' + money(j.costs) + '</span><span class="amt">' + money(j.amount - j.costs) + '</span></div></a>';
        }).join('') || '<p class="muted">No finished jobs yet.</p>') + '</section>';
    });
  }
  // ---------- money: revenue, materials, gross and net by month ----------
  var EXP_LBL = { fuel: 'Fuel', vehicle: 'Truck and vehicle', tools: 'Tools', insurance: 'Insurance', phone: 'Phone and internet', software: 'Software and apps', marketing: 'Marketing and ads', rent: 'Rent and storage', fees: 'Bank and card fees', other: 'Other' };
  var COST_LBL = { materials: 'Materials', parts: 'Parts', labor: 'Helper labor', equipment: 'Equipment rental', other: 'Other job cost' };
  function moneyPage(view0) {
    if (ME.role === 'tech') { location.hash = '#/'; return; }
    setTab('money');
    var biz = view0 === 'coastal' ? 'J&J Coastal' : view0 === 'industrial' ? 'J&J Industrial Worx' : view0 === 'all' ? '' : curBiz();
    var mon = today().slice(0, 7);
    return Promise.all([api('money'), api('expenses?month=' + mon), api('jobs').catch(function () { return { jobs: [] }; }), ME.role === 'owner' ? api('bank').catch(function () { return { connected: false }; }) : Promise.resolve({ connected: false })]).then(function (r) {
      var d = r[0], ex = r[1], jobsList = (r[2].jobs || []).filter(function (j) { return j.status !== 'lost'; }).sort(function (a, b) { return b.id - a.id; }).slice(0, 80), bank = r[3];
      var inBiz = function (b) { return !biz || b === biz; };
      var months = [], t = new Date(d.today.slice(0, 7) + '-15T12:00:00');
      for (var i = 0; i < 12; i++) { var x = new Date(t.getFullYear(), t.getMonth() - i, 15); months.push(x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0')); }
      var row = {};
      months.forEach(function (m) { row[m] = { rev: 0, mat: 0, job: 0, over: 0, n: 0 }; });
      d.revenue.forEach(function (x) { if (row[x.month] && inBiz(x.business)) { row[x.month].rev += x.rev || 0; row[x.month].n += x.n; } });
      d.costs.forEach(function (x) { if (row[x.month] && inBiz(x.business)) { if (x.kind === 'materials' || x.kind === 'parts') row[x.month].mat += x.amt || 0; else row[x.month].job += x.amt || 0; } });
      d.expenses.forEach(function (x) { if (row[x.month] && inBiz(x.business)) row[x.month].over += x.amt || 0; });
      months.forEach(function (m) { var o = row[m]; o.gross = o.rev - o.mat - o.job; o.net = o.gross - o.over; });
      var cur = row[months[0]], prev = row[months[1]];
      var yr = d.today.slice(0, 4), ytd = { rev: 0, mat: 0, job: 0, over: 0, gross: 0, net: 0 };
      months.forEach(function (m) { if (m.slice(0, 4) === yr) Object.keys(ytd).forEach(function (k) { ytd[k] += row[m][k]; }); });
      var pct = function (a, b) { return b ? Math.round(a / b * 100) + '%' : '—'; };
      var mname = function (m) { return new Date(m + '-15T12:00:00').toLocaleDateString(undefined, { month: 'short', year: 'numeric' }); };
      var chip = function (key, lbl, on) { return '<a class="chip' + (on ? ' on' : '') + '" href="#/money/' + key + '">' + lbl + '</a>'; };
      var cmp = function (a, b) { if (!b) return ''; var dlt = a - b; return '<small class="' + (dlt >= 0 ? 'up' : 'down') + '">' + (dlt >= 0 ? '+' : '−') + money(Math.abs(dlt)) + ' vs last month</small>'; };
      var stat = function (v, lbl, extra) { return '<div class="stat"><b>' + money(v) + '</b><span>' + lbl + '</span>' + (extra || '') + '</div>'; };
      var loggedExt = {}; ex.expenses.forEach(function (e) { if (e.ext_id) loggedExt[e.ext_id] = 1; });
      var outs = bank.connected && bank.transactions ? bank.transactions.filter(function (x) { return x.amount < 0 && x.status !== 'failed' && x.status !== 'cancelled' && !loggedExt['mercury:' + x.id]; }).slice(0, 15) : [];
      view.innerHTML = '<div class="bar"><h1>Money</h1><a class="btn solid sm" href="#logcost">+ Log a cost</a></div>' +
        '<div class="chips">' + chip('all', 'Both businesses', !biz) + chip('coastal', 'J&amp;J Coastal', biz === 'J&J Coastal') + chip('industrial', 'J&amp;J Industrial Worx', biz === 'J&J Industrial Worx') + '</div>' +
        '<h2 class="pad">' + esc(mname(months[0])) + ' so far</h2>' +
        '<div class="stats">' + stat(cur.rev, 'Revenue (' + cur.n + ' paid invoices)', cmp(cur.rev, prev.rev)) + stat(cur.mat, 'Materials and parts') + stat(cur.gross, 'Gross profit · ' + pct(cur.gross, cur.rev), cmp(cur.gross, prev.gross)) + stat(cur.net, 'Net profit · ' + pct(cur.net, cur.rev), cmp(cur.net, prev.net)) + '</div>' +
        '<p class="muted small pad">Revenue is paid invoices before sales tax. Gross profit is revenue minus job costs (materials, parts, helper labor, rentals). Net profit is gross profit minus business expenses like fuel and insurance.' + (biz ? ' Expenses marked as shared by both businesses only count under Both businesses.' : '') + '</p>' +
        '<section class="card list"><h2>Month by month</h2><div class="tblwrap"><table class="mtbl"><thead><tr><th>Month</th><th>Revenue</th><th>Materials</th><th>Other job costs</th><th>Gross</th><th>Expenses</th><th>Net</th></tr></thead><tbody>' +
          months.map(function (m) { var o = row[m]; return '<tr><td>' + esc(mname(m)) + '</td><td>' + money(o.rev) + '</td><td>' + money(o.mat) + '</td><td>' + money(o.job) + '</td><td>' + money(o.gross) + '</td><td>' + money(o.over) + '</td><td class="' + (o.net < 0 ? 'neg' : '') + '"><b>' + money(o.net) + '</b></td></tr>'; }).join('') +
          '</tbody><tfoot><tr><td>' + yr + ' so far</td><td>' + money(ytd.rev) + '</td><td>' + money(ytd.mat) + '</td><td>' + money(ytd.job) + '</td><td>' + money(ytd.gross) + '</td><td>' + money(ytd.over) + '</td><td><b>' + money(ytd.net) + '</b></td></tr></tfoot></table></div>' +
          (d.owed && d.owed.n ? '<p class="muted small">Not counted yet: ' + money(d.owed.owed) + ' on ' + d.owed.n + ' sent invoices that are not paid. <a href="#/invoices/sent">See them</a></p>' : '') + '</section>' +
        '<section class="card" id="logcost"><h2>Log a cost</h2><div class="chips"><button class="chip on" data-lc="job">Materials for a job</button><button class="chip" data-lc="biz">Business expense</button></div>' +
          '<form id="lcjob" class="form"><label>Job<select name="job" required><option value="">Pick the job</option>' + jobsList.map(function (j) { return '<option value="' + j.id + '">' + esc((j.contact_company || j.contact_name || '') + ' · ' + j.title) + '</option>'; }).join('') + '</select></label>' +
          '<label>What kind<select name="kind">' + ['materials', 'parts', 'labor', 'equipment', 'other'].map(function (k) { return '<option value="' + k + '">' + COST_LBL[k] + '</option>'; }).join('') + '</select></label>' +
          '<label>What was it<input name="description" maxlength="200" required placeholder="For example: 2x6 boards and screws, Home Depot"></label><label>Cost<input name="amount" inputmode="decimal" required placeholder="0.00"></label><button class="btn solid" type="submit">Add to the job</button></form>' +
          '<form id="lcbiz" class="form" hidden><label>Date<input type="date" name="spent_on" value="' + today() + '"></label><label>Which business<select name="business"><option value="">Shared by both</option><option>J&amp;J Coastal</option><option>J&amp;J Industrial Worx</option></select></label>' +
          '<label>Type<select name="category">' + d.categories.map(function (k) { return '<option value="' + k + '">' + esc(EXP_LBL[k] || k) + '</option>'; }).join('') + '</select></label>' +
          '<label>Paid to<input name="vendor" maxlength="120" placeholder="For example: Shell, Progressive"></label><label>Cost<input name="amount" inputmode="decimal" required placeholder="0.00"></label><label>Note (optional)<input name="note" maxlength="300"></label><button class="btn solid" type="submit">Add expense</button></form></section>' +
        (outs.length ? '<section class="card list"><h2>Money out of Mercury, not logged yet</h2><p class="muted small">Read from your Mercury account. Pick a type and tap Log to count it as a business expense. Tap Skip if it is personal or already logged on a job.</p>' + outs.map(function (x, i) {
          return '<div class="row"><div class="row-main"><b>' + esc(x.who || 'Payment') + '</b><span class="sub">' + esc(nice(x.date) + ' · ' + x.account) + '</span></div><div class="row-side"><span class="amt">' + money(-x.amount) + '</span><select data-mcat="' + i + '">' + d.categories.map(function (k) { return '<option value="' + k + '">' + esc(EXP_LBL[k] || k) + '</option>'; }).join('') + '</select><button class="btn sm" data-mlog="' + i + '">Log</button><button class="btn sm" data-mskip="' + i + '">Skip</button></div></div>'; }).join('') + '</section>' :
          (ME.role === 'owner' && !bank.connected ? '<section class="card"><p class="muted small">Connect Mercury in <a href="#/bank">Banking</a> and money going out of your account shows up here, ready to log as expenses.</p></section>' : '')) +
        '<section class="card list"><h2>Costs logged in ' + esc(mname(ex.month)) + '</h2>' +
          (ex.job_costs.map(function (c) { return '<a class="row" href="#/job/' + c.job_id + '"><div class="row-main"><b>' + esc(c.description) + '</b><span class="sub">' + esc([COST_LBL[c.kind] || c.kind, c.title, c.business].filter(Boolean).join(' · ')) + '</span></div><div class="row-side"><span class="amt">' + money(c.amount) + '</span></div></a>'; }).join('') +
          ex.expenses.map(function (e) { return '<div class="row"><div class="row-main"><b>' + esc(e.vendor || EXP_LBL[e.category] || 'Expense') + '</b><span class="sub">' + esc([EXP_LBL[e.category] || e.category, nice(e.spent_on), e.business || 'Shared', e.note].filter(Boolean).join(' · ')) + '</span></div><div class="row-side"><span class="amt">' + money(e.amount) + '</span><button class="btn sm" data-exdel="' + e.id + '">Delete</button></div></div>'; }).join('') ||
          '<p class="muted">Nothing logged this month yet.</p>') + '</section>';
      var fj = document.getElementById('lcjob'), fb = document.getElementById('lcbiz');
      [].forEach.call(view.querySelectorAll('[data-lc]'), function (b) { b.addEventListener('click', function () { var j = b.getAttribute('data-lc') === 'job'; fj.hidden = !j; fb.hidden = j; [].forEach.call(view.querySelectorAll('[data-lc]'), function (x) { x.classList.toggle('on', x === b); }); }); });
      var jumpLink = view.querySelector('a[href="#logcost"]'); if (jumpLink) jumpLink.addEventListener('click', function (e) { e.preventDefault(); document.getElementById('logcost').scrollIntoView({ behavior: 'smooth' }); });
      var again = function () { return moneyPage(view0); };
      fj.addEventListener('submit', function (e) { e.preventDefault(); var f = new FormData(fj);
        api('jobs/' + f.get('job') + '/costs', { method: 'POST', body: { kind: f.get('kind'), description: f.get('description'), amount: f.get('amount') } }).then(function () { toast('Added to the job'); again(); }).catch(fail); });
      fb.addEventListener('submit', function (e) { e.preventDefault(); var f = new FormData(fb), o = {}; f.forEach(function (v, k) { o[k] = v; });
        api('expenses', { method: 'POST', body: o }).then(function () { toast('Expense added'); again(); }).catch(fail); });
      [].forEach.call(view.querySelectorAll('[data-exdel]'), function (b) { b.addEventListener('click', function () { if (!confirm('Delete this expense?')) return; api('expenses/' + b.getAttribute('data-exdel'), { method: 'DELETE' }).then(again).catch(fail); }); });
      [].forEach.call(view.querySelectorAll('[data-mlog]'), function (b) { b.addEventListener('click', function () { var i = +b.getAttribute('data-mlog'), x = outs[i];
        api('expenses', { method: 'POST', body: { spent_on: x.date, amount: -x.amount, vendor: x.who, category: view.querySelector('[data-mcat="' + i + '"]').value, business: biz || '', ext_id: 'mercury:' + x.id, note: 'From Mercury' } }).then(function () { toast('Logged'); again(); }).catch(fail); }); });
      [].forEach.call(view.querySelectorAll('[data-mskip]'), function (b) { b.addEventListener('click', function () { b.closest('.row').remove(); }); });
    });
  }
  function askReview(c, via, link, after) {
    var first = String(c.name || '').split(' ')[0];
    var msg = 'Hi ' + first + ', thanks again for choosing J&J. If you were happy with the work, would you leave us a quick Google review? It really helps a small local business: ' + link + '\n\nThank you,\nJaden';
    return api('contacts/' + c.id + '/review', { method: 'POST', body: { via: via } }).then(function () {
      if (via === 'text') location.href = smsLink(c.phone, msg);
      else window.open('https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(c.email) + '&su=' + encodeURIComponent('Thank you from J&J') + '&body=' + encodeURIComponent(msg), '_blank', 'noopener');
      if (after) setTimeout(after, 700);
    });
  }

  // ---------- quotes ----------
  var Q_ST = [['draft', 'Draft'], ['sent', 'Waiting'], ['approved', 'Approved'], ['declined', 'Declined']];
  function qState(q) { return q.status === 'sent' && q.valid_until && q.valid_until < today() ? 'expired' : q.status; }
  function qRange(q) { return q.status === 'approved' ? money(q.total) : q.low === q.high ? money(q.low) : money(q.low) + ' to ' + money(q.high); }
  function qPill(q) { var s = qState(q); return '<span class="pill q-' + s + '">' + (s === 'expired' ? 'Expired' : esc(label(Q_ST, q.status))) + '</span>'; }
  function qRow(q) {
    var who = q.contact_company && q.contact_company !== q.contact_name ? q.contact_company : q.contact_name;
    return '<a class="row" href="#/quote/' + q.id + '"><div class="row-main"><b>' + esc(q.number) + (who ? ' · ' + esc(who) : '') + '</b>' +
      '<span class="sub">' + esc([q.job_title, q.status === 'sent' && q.valid_until ? 'Good until ' + nice(q.valid_until) : q.decided_at ? when(q.decided_at) : ''].filter(Boolean).join(' · ')) + '</span></div>' +
      '<div class="row-side">' + (q.business ? bizTag(q.business) : '') + qPill(q) + '<span class="amt">' + qRange(q) + '</span></div></a>';
  }
  function quotes(status) {
    setTab('quotes'); status = status || 'open';
    return api('quotes?status=' + status).then(function (d) {
      var s = d.summary;
      view.innerHTML = '<div class="bar"><h1>Quotes</h1></div>' +
        '<div class="stats"><a class="stat" href="#/quotes/draft"><b>' + s.drafts + '</b><span>Drafts to send</span></a><a class="stat" href="#/quotes/sent"><b>' + s.waiting + '</b><span>Waiting on the customer</span></a>' +
        '<a class="stat" href="#/quotes/approved"><b>' + s.won_month + '</b><span>Approved this month</span></a><a class="stat" href="#/quotes/declined"><b>' + s.lost_month + '</b><span>Declined this month</span></a></div>' +
        '<div class="chips">' + [['open', 'Open'], ['draft', 'Drafts'], ['sent', 'Waiting'], ['approved', 'Approved'], ['declined', 'Declined'], ['all', 'All']].map(function (x) {
          return '<a class="chip' + (status === x[0] ? ' on' : '') + '" href="#/quotes/' + x[0] + '">' + x[1] + '</a>'; }).join('') + '</div>' +
        '<section class="card list">' + (d.quotes.map(qRow).join('') || '<p class="muted">No quotes here. Open a lead or a job and tap New quote.</p>') + '</section>';
    });
  }
  function makeQuote(body) { return api('quotes', { method: 'POST', body: body }).then(function (r) { toast('Quote drafted'); location.hash = '#/quote/' + r.id; }); }
  function quoteLink(q) { return location.origin + '/crm/q/' + q.token; }
  function quote(id) {
    setTab('quotes');
    return api('quotes/' + id).then(function (d) {
      var q = d.quote, draft = q.status === 'draft', open = q.status === 'draft' || q.status === 'sent';
      var who = q.contact_company && q.contact_company !== q.contact_name ? q.contact_company : q.contact_name;
      var opts0 = q.options.length ? q.options : [{ name: '', items: [{ desc: '', qty: 1, price: '' }] }];
      function lineRow(it) {
        return '<div class="iline"><input class="idesc" maxlength="300" placeholder="Work or part" value="' + esc(it.desc) + '"' + (draft ? '' : ' disabled') + '>' +
          '<input class="iqty" inputmode="decimal" maxlength="8" value="' + esc(it.qty) + '"' + (draft ? '' : ' disabled') + ' aria-label="Qty">' +
          '<input class="iprice" inputmode="decimal" maxlength="12" value="' + esc(it.price) + '"' + (draft ? '' : ' disabled') + ' aria-label="Price">' +
          (draft ? '<button class="btn sm" type="button" data-rmline aria-label="Remove line">X</button>' : '') + '</div>';
      }
      function optBox(o, i) {
        var picked = q.status === 'approved' && q.chosen === i;
        return '<div class="qopt' + (picked ? ' pick' : '') + '" data-o="' + i + '"><div class="qopt-h"><input class="qname" maxlength="60" placeholder="' + (i === 0 ? 'Option name, like Good or Basic repair (optional)' : 'Option name, like Better or Full replacement') + '" value="' + esc(o.name) + '"' + (draft ? '' : ' disabled') + '>' +
          (picked ? '<span class="pill q-approved">Chosen</span>' : '') + (draft && i > 0 ? '<button class="btn sm" type="button" data-rmopt>Remove option</button>' : '') + '</div>' +
          '<div class="ihead"><span>Work or part</span><span>Qty</span><span>Price</span></div><div class="qlines">' + (o.items || []).map(lineRow).join('') + '</div>' +
          (draft ? '<button class="btn sm" type="button" data-addline>+ Add a line</button>' : '') + '<p class="qtot">Total <b>' + money(o.total || 0) + '</b></p>' +
          (open && !draft ? '' : '') + (open ? '<button class="btn sm" type="button" data-approve="' + i + '">They approved ' + (q.options.length > 1 ? 'this option' : 'it') + '</button>' : '') + '</div>';
      }
      view.innerHTML = '<div class="bar"><h1>Quote ' + esc(q.number) + '</h1>' + qPill(q) + '</div>' +
        '<section class="card"><div class="facts"><div><span>For</span><a href="#/contact/' + q.contact_id + '"><b>' + esc(who) + '</b></a>' + (who !== q.contact_name ? '<small>' + esc(q.contact_name) + '</small>' : '') + '</div>' +
        '<div><span>Job</span>' + (q.job_id ? '<a href="#/job/' + q.job_id + '"><b>' + esc(q.job_title || 'Open job') + '</b></a>' : '<b>Made when approved</b>') + '</div>' +
        '<div><span>Price</span><b id="qrange">' + qRange(q) + '</b></div><div><span>' + (q.status === 'approved' ? 'Approved' : q.status === 'declined' ? 'Declined' : 'Good until') + '</span><b>' + esc(q.decided_at ? when(q.decided_at) + (q.signer ? ' · ' + q.signer : '') : q.valid_until ? nice(q.valid_until) : 'No end date') + '</b></div></div></section>' +
        '<form class="card form" id="qform"><h2>' + (draft ? 'Options' : 'What they were offered') + '</h2>' + (draft ? '<p class="muted small">One option is a plain quote. Add a second or third (like Good, Better, Best) and the customer picks one.</p>' : '') +
        '<div id="qopts">' + opts0.map(optBox).join('') + '</div>' +
        (draft ? '<button class="btn sm" type="button" id="addopt"' + (opts0.length >= 3 ? ' hidden' : '') + '>+ Add another option</button>' : '') +
        '<div class="two"><label>Tax %<input name="tax_rate" inputmode="decimal" maxlength="6" value="' + esc(q.tax_rate || 0) + '"' + (draft ? '' : ' disabled') + '></label>' +
        '<label>Deposit to start (%)<input name="deposit_pct" inputmode="numeric" maxlength="3" value="' + esc(q.deposit_pct || 0) + '"' + (draft ? '' : ' disabled') + '></label></div>' +
        '<label>Good until<input name="valid_until" type="date" value="' + esc(q.valid_until) + '"' + (draft ? '' : ' disabled') + '></label>' +
        '<label>Note to the customer (what is included, warranty, timing)<textarea name="notes" rows="3" maxlength="1500"' + (draft ? '' : ' disabled') + '>' + esc(q.notes) + '</textarea></label>' +
        (draft ? '<button class="btn solid wide" type="submit">Save</button>' : '') + '</form>' +
        (open ? '<section class="card"><h2>Send it</h2><p class="muted small">Send opens Gmail or your messages app with the quote link filled in. Nothing goes out until you tap send there. The customer can approve or decline on their own page, and you see it here.</p>' +
          '<div class="acts"><button class="btn solid" id="qemail">Send by email</button><button class="btn" id="qtext">Send by text</button><button class="btn" id="qlink">Copy the link</button>' +
          (q.status === 'sent' ? '<a class="btn" target="_blank" rel="noopener" href="' + esc(quoteLink(q)) + '">See what they see</a>' : '') + '</div></section>' : '') +
        (q.status === 'approved' ? '<section class="card"><h2>Next</h2><p>Approved. Set the day on the job, then bill it.</p><div class="acts">' + (q.job_id ? '<a class="btn solid" href="#/job/' + q.job_id + '/edit">Schedule the job</a>' : '') +
          (d.invoice ? '<a class="btn" href="#/invoice/' + d.invoice.id + '">Open invoice ' + esc(d.invoice.number) + '</a>' : '<button class="btn" id="qinv">Make the invoice</button>') + '</div></section>' : '') +
        '<section class="card">' + (draft ? '<button class="btn danger wide" id="qdel">Delete this draft</button>' : open ? '<button class="btn wide" id="qdecl">They said no</button>' : '<a class="btn wide" target="_blank" rel="noopener" href="' + esc(quoteLink(q)) + '">Open their quote page</a>') + '</section>';
      var box = document.getElementById('qopts');
      function readOpts() {
        return [].map.call(box.querySelectorAll('.qopt'), function (o) {
          return { name: o.querySelector('.qname').value, items: [].map.call(o.querySelectorAll('.iline'), function (r) { return { desc: r.querySelector('.idesc').value, qty: r.querySelector('.iqty').value, price: r.querySelector('.iprice').value }; }) };
        });
      }
      function retotal() {
        var rate = parseFloat(document.querySelector('[name=tax_rate]').value) || 0, tots = [];
        [].forEach.call(box.querySelectorAll('.qopt'), function (o) {
          var sub = [].reduce.call(o.querySelectorAll('.iline'), function (a, r) { return a + (parseFloat(r.querySelector('.iqty').value) || 0) * (parseFloat(String(r.querySelector('.iprice').value).replace(/[$,]/g, '')) || 0); }, 0);
          var t = Math.round((sub + sub * rate / 100) * 100) / 100; tots.push(t);
          o.querySelector('.qtot b').textContent = money(t);
        });
        var lo = Math.min.apply(null, tots), hi = Math.max.apply(null, tots);
        document.getElementById('qrange').textContent = lo === hi ? money(lo) : money(lo) + ' to ' + money(hi);
      }
      if (draft) {
        document.getElementById('qform').addEventListener('input', retotal);
        box.addEventListener('click', function (e) {
          var t = e.target;
          if (t.closest('[data-rmline]')) { var ln = t.closest('.qlines'); if (ln.children.length > 1) t.closest('.iline').remove(); retotal(); }
          else if (t.closest('[data-addline]')) t.closest('.qopt').querySelector('.qlines').insertAdjacentHTML('beforeend', lineRow({ desc: '', qty: 1, price: '' }));
          else if (t.closest('[data-rmopt]')) { t.closest('.qopt').remove(); document.getElementById('addopt').hidden = false; retotal(); }
        });
        document.getElementById('addopt').addEventListener('click', function () {
          var n = box.querySelectorAll('.qopt').length; if (n >= 3) return;
          var first = readOpts()[0];
          box.insertAdjacentHTML('beforeend', optBox({ name: '', items: first && first.items.length ? first.items : [{ desc: '', qty: 1, price: '' }], total: 0 }, n));
          if (n + 1 >= 3) document.getElementById('addopt').hidden = true;
          retotal();
        });
      }
      function save() {
        if (!draft) return Promise.resolve();
        var f = document.getElementById('qform'), fv = function (n) { return f.querySelector('[name=' + n + ']').value; };
        return api('quotes/' + q.id, { method: 'PUT', body: { options: readOpts(), tax_rate: fv('tax_rate'), deposit_pct: fv('deposit_pct'), valid_until: fv('valid_until'), notes: fv('notes') } });
      }
      if (draft) document.getElementById('qform').addEventListener('submit', function (e) { e.preventDefault(); save().then(function () { toast('Saved'); return quote(q.id); }).catch(fail); });
      function send(via) {
        save().then(function () { return api('quotes/' + q.id); }).then(function (d2) {
          var x = d2.quote, link = quoteLink(x), first = String(x.contact_name || '').split(' ')[0];
          var price = x.low === x.high ? money(x.low) : money(x.low) + ' to ' + money(x.high);
          var msg = 'Hi ' + first + ', here is your quote ' + x.number + ' from J&J (' + price + '). You can look it over and approve it here: ' + link + '\n\nThank you,\nJaden';
          return api('quotes/' + q.id + '/send', { method: 'POST', body: { via: via } }).then(function () {
            if (via === 'email') window.open('https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(x.contact_email) + '&su=' + encodeURIComponent('Your quote ' + x.number + ' from J&J') + '&body=' + encodeURIComponent(msg), '_blank', 'noopener');
            else if (via === 'text') location.href = smsLink(x.contact_phone, msg);
            else if (navigator.clipboard) navigator.clipboard.writeText(link).then(function () { toast('Link copied'); }).catch(function () { prompt('Copy this link', link); });
            else prompt('Copy this link', link);
            setTimeout(function () { quote(q.id); }, 700);
          });
        }).catch(fail);
      }
      var b;
      if ((b = document.getElementById('qemail'))) b.addEventListener('click', function () { send('email'); });
      if ((b = document.getElementById('qtext'))) b.addEventListener('click', function () { send('text'); });
      if ((b = document.getElementById('qlink'))) b.addEventListener('click', function () { send('link'); });
      [].forEach.call(view.querySelectorAll('[data-approve]'), function (btn) {
        btn.addEventListener('click', function () {
          var i = +btn.getAttribute('data-approve');
          if (!confirm('Mark ' + q.number + (q.options.length > 1 ? ' option ' + (i + 1) : '') + ' approved? The job is booked and they move to Won.')) return;
          save().then(function () { return api('quotes/' + q.id + '/approve', { method: 'POST', body: { option: i } }); }).then(function () { toast('Approved'); return quote(q.id); }).catch(fail);
        });
      });
      if ((b = document.getElementById('qdecl'))) b.addEventListener('click', function () { if (!confirm('Mark ' + q.number + ' declined?')) return; api('quotes/' + q.id + '/decline', { method: 'POST' }).then(function () { toast('Marked declined'); return quote(q.id); }).catch(fail); });
      if ((b = document.getElementById('qdel'))) b.addEventListener('click', function () { if (!confirm('Delete this draft?')) return; api('quotes/' + q.id, { method: 'DELETE' }).then(function () { toast('Deleted'); location.hash = q.job_id ? '#/job/' + q.job_id : '#/contact/' + q.contact_id; }).catch(fail); });
      if ((b = document.getElementById('qinv'))) b.addEventListener('click', function () { api('quotes/' + q.id + '/invoice', { method: 'POST' }).then(function (r) { location.hash = '#/invoice/' + r.id; }).catch(fail); });
    });
  }
  function portalLink(tok) { return location.origin + '/crm/c/' + tok; }

  // ---------- emails ----------
  var EM_ST = { replied: 'Replied', bounced: 'Bounced', auto: 'Auto-reply', sent: 'Sent', not_sent: 'Not sent' };
  function coldEmails(filter, q) {
    setTab('emails'); filter = filter || 'all';
    return api('emails?filter=' + filter + (q ? '&q=' + encodeURIComponent(q) : '')).then(function (d) {
      var c = d.counts;
      view.innerHTML = '<div class="bar"><h1>Cold emails</h1><a class="btn sm" href="#/emails">All email</a></div>' +
        '<div class="stats">' + [['all', 'Cold emails'], ['replied', 'Replied'], ['auto', 'Auto-replies'], ['bounced', 'Bounced']].map(function (s) {
          return '<a class="stat" href="#/emails/' + (s[0] === 'all' ? 'cold' : s[0]) + '"><b>' + (c[s[0]] || 0) + '</b><span>' + s[1] + '</span></a>'; }).join('') + '</div>' +
        '<form class="search"><input type="search" name="q" placeholder="Search business or email" value="' + esc(q || '') + '"></form>' +
        '<div class="chips">' + [['all', 'All'], ['replied', 'Replied'], ['auto', 'Auto-reply'], ['sent', 'No answer yet'], ['bounced', 'Bounced'], ['not_sent', 'Not sent']].map(function (s) {
          return '<a class="chip' + (filter === s[0] ? ' on' : '') + '" href="#/emails/' + (s[0] === 'all' ? 'cold' : s[0]) + '">' + s[1] + '</a>'; }).join('') + '</div>' +
        '<section class="card list">' + (d.emails.map(function (r) {
          return '<a class="row" href="#/contact/' + r.id + '"><div class="row-main"><b>' + esc(r.name) + '</b><span class="sub">' + esc(r.email || 'No email') + '</span>' +
            (r.subject ? '<span class="sub clip">' + esc(r.subject) + '</span>' : '') + '</div><div class="row-side"><span class="pill em-' + r.state + '">' + esc(EM_ST[r.state]) + '</span>' +
            (r.sent_at ? '<span class="sub">' + esc(when(r.sent_at)) + '</span>' : '') + (r.status !== 'outreach' && r.status !== 'prospect' ? '<span class="tag due">On pipeline</span>' : '') + '</div></a>';
        }).join('') || '<p class="muted">Nothing here.</p>') + '</section>' +
        '<p class="muted small pad">Only businesses that really reply go on your pipeline. Open one and tap Move to pipeline.</p>';
      view.querySelector('.search').addEventListener('submit', function (e) { e.preventDefault(); coldEmails(filter, e.target.q.value.trim()).catch(fail); });
    });
  }

  // ---------- brain ----------
  var ACT_LABEL = { draft_text: 'Text', draft_email: 'Email', set_follow_up: 'Follow-up', set_status: 'Status', add_note: 'Note', create_job: 'New job', create_lead: 'New lead', create_invoice: 'Invoice', create_quote: 'Quote', open: 'Open' };
  function actionCard(a, i) {
    var t = a.type, bodyTxt = '';
    if (t === 'draft_text') bodyTxt = a.body;
    else if (t === 'draft_email') bodyTxt = (a.subject ? 'Subject: ' + a.subject + '\n\n' : '') + (a.body || '');
    else if (t === 'set_follow_up') bodyTxt = 'Follow up on ' + nice(a.date) + (a.label ? ' (' + a.label + ')' : '');
    else if (t === 'set_status') bodyTxt = 'Mark as ' + label(LEAD_ST, a.status);
    else if (t === 'add_note') bodyTxt = a.body;
    else if (t === 'create_job') bodyTxt = [a.title, a.amount != null ? money(a.amount) : '', a.scheduled_for ? nice(a.scheduled_for) + (a.start_time ? ' ' + time12(a.start_time) : '') : '', a.location || ''].filter(Boolean).join(' · ');
    else if (t === 'create_lead') bodyTxt = [a.name, a.company, a.phone, a.email].filter(Boolean).join(' · ');
    else if (t === 'create_invoice') bodyTxt = (a.items && a.items.length ? a.items.map(function (it) { return (it.qty && it.qty != 1 ? it.qty + ' x ' : '') + it.desc + ' ' + money(it.price); }).join('\n') : 'Invoice from the job') + (a.due_days != null ? '\nDue in ' + a.due_days + ' days' : '');
    else if (t === 'create_quote') bodyTxt = (a.options || []).map(function (o, k) { return (o.name || 'Option ' + (k + 1)) + ': ' + (o.items || []).map(function (it) { return it.desc + ' ' + money(it.price); }).join(', '); }).join('\n');
    else if (t === 'open') bodyTxt = 'Open the record';
    var btn = t === 'draft_text' ? 'Send from my phone' : t === 'draft_email' ? 'Open in Gmail' : t === 'open' ? 'Open' : t === 'create_invoice' ? 'Draft invoice' : t === 'create_quote' ? 'Draft quote' : 'Do it';
    if (a.done) return '<div class="act done"><b class="nk">' + esc(ACT_LABEL[t] || t) + '</b><p>' + esc(bodyTxt) + '</p><span class="tag later">Done</span>' + (a.link ? ' <a class="btn sm" href="' + esc(a.link) + '">Open</a>' : '') + '</div>';
    return '<div class="act"><b class="nk">' + esc(ACT_LABEL[t] || t) + '</b><p>' + esc(bodyTxt) + '</p><button class="btn sm solid" data-act="' + i + '">' + btn + '</button></div>';
  }
  function runAction(a) {
    var cid = a.contact_id;
    switch (a.type) {
      case 'draft_text': return api('contacts/' + cid).then(function (d) {
        if (!d.contact.phone) throw new Error('No phone number on this record.');
        location.href = smsLink(d.contact.phone, a.body);
        return api('contacts/' + cid + '/notes', { method: 'POST', body: { body: a.body, kind: 'text_out' } });
      });
      case 'draft_email': return api('contacts/' + cid).then(function (d) {
        if (!d.contact.email) throw new Error('No email on this record.');
        window.open('https://mail.google.com/mail/?view=cm&fs=1&to=' + encodeURIComponent(d.contact.email) + '&su=' + encodeURIComponent(a.subject || '') + '&body=' + encodeURIComponent(a.body || ''), '_blank', 'noopener');
        return api('contacts/' + cid + '/notes', { method: 'POST', body: { body: 'Subject: ' + (a.subject || '') + '\n\n' + (a.body || ''), kind: 'email_draft' } });
      });
      case 'set_follow_up': return api('contacts/' + cid, { method: 'PUT', body: { follow_up: a.date } });
      case 'set_status': return api('contacts/' + cid, { method: 'PUT', body: { status: a.status } });
      case 'add_note': return api('contacts/' + cid + '/notes', { method: 'POST', body: { body: a.body } });
      case 'create_job': return api('jobs', { method: 'POST', body: { contact_id: cid, title: a.title, amount: a.amount, status: a.status, scheduled_for: a.scheduled_for, start_time: a.start_time, hours: a.hours, location: a.location, service: a.service, details: a.details } }).then(function (r) { location.hash = '#/job/' + r.id; });
      case 'create_lead': return api('contacts', { method: 'POST', body: { name: a.name || a.company, company: a.company, phone: a.phone, email: a.email, address: a.address, service: a.service, details: a.details, kind: 'lead', status: 'new' } }).then(function (r) { location.hash = '#/contact/' + r.id; });
      case 'create_invoice': return api('invoices', { method: 'POST', body: { job_id: a.job_id, contact_id: cid, items: a.items, due_days: a.due_days, notes: a.notes } }).then(function (r) { location.hash = '#/invoice/' + r.id; });
      case 'create_quote': return api('quotes', { method: 'POST', body: { job_id: a.job_id, contact_id: cid, options: a.options, notes: a.notes } }).then(function (r) { location.hash = '#/quote/' + r.id; });
      case 'open': location.hash = '#/contact/' + cid; return Promise.resolve();
    }
    return Promise.reject(new Error('Unknown action'));
  }
  function brain(focus) {
    setTab('brain');
    return api('brain').then(function (d) {
      var msgs = d.messages;
      function render() {
        view.innerHTML = '<div class="bar"><h1>Jarvis</h1><button class="btn sm" id="bclear">Clear chat</button></div>' +
          '<section class="card chat" id="chat">' + (msgs.length ? msgs.map(function (m, mi) {
            var acts = []; try { acts = m.actions ? JSON.parse(m.actions) : []; } catch (e) {}
            return '<div class="msg ' + (m.role === 'user' ? 'me' : 'ai') + '"><p>' + esc(m.content) + '</p>' + (acts.length ? '<div class="acts-list">' + acts.map(function (a, i) { return actionCard(a, mi + ':' + i); }).join('') + '</div>' : '') + '</div>';
          }).join('') : '<p class="muted">I\'m Jarvis. Ask me about your leads, jobs, schedule and emails. Try: "Who should I call today?", "Draft a follow-up text to Jim\'s Body Shop", or "Book a $350 compressor repair for Jim on Monday at 9".</p>') + '</section>' +
          '<form id="bform" class="card brainform"><textarea name="q" rows="2" maxlength="2000" placeholder="Ask Jarvis..." required></textarea><button class="btn solid" type="submit">Ask</button>' + (focus ? '<p class="muted small">Asking about the record you were on.</p>' : '') + '</form>';
        var chat = document.getElementById('chat'); chat.scrollTop = chat.scrollHeight;
        [].forEach.call(view.querySelectorAll('[data-act]'), function (b) {
          b.addEventListener('click', function () {
            var k = b.getAttribute('data-act').split(':'), m = msgs[+k[0]], a = JSON.parse(m.actions)[+k[1]];
            b.disabled = true;
            runAction(a).then(function () { b.textContent = 'Done'; toast('Done'); }).catch(function (e) { b.disabled = false; fail(e); });
          });
        });
        document.getElementById('bclear').addEventListener('click', function () { if (!confirm('Clear the chat history?')) return; api('brain', { method: 'DELETE' }).then(function () { msgs = []; render(); }).catch(fail); });
        var f = document.getElementById('bform');
        f.addEventListener('submit', function (e) {
          e.preventDefault();
          var q = f.elements.namedItem('q').value.trim(); if (!q) return;
          msgs.push({ role: 'user', content: q }); msgs.push({ role: 'assistant', content: 'Thinking...' }); render();
          api('brain', { method: 'POST', body: { question: q, contact_id: focus || null } }).then(function (r) {
            msgs[msgs.length - 1] = { role: 'assistant', content: r.reply, actions: JSON.stringify(r.actions || []) }; render();
          }).catch(function (err) { msgs[msgs.length - 1] = { role: 'assistant', content: err.message }; render(); });
        });
      }
      render();
    });
  }
  var fab = document.getElementById('brainfab');
  if (fab) fab.addEventListener('click', function () {
    var m = /^#\/(contact|job)\/(\d+)/.exec(location.hash || '');
    if (m && m[1] === 'contact') location.hash = '#/brain?c=' + m[2];
    else location.hash = '#/brain';
  });

  // ---------- emails: every email, filed on its contact ----------
  var COLD_F = ['cold', 'replied', 'auto', 'sent', 'bounced', 'not_sent'];
  var MAIL_KIND = { email_out: 'Sent', email_in: 'Reply', auto_reply: 'Auto-reply', bounce: 'Bounced' };
  function emails(v, q) {
    if (COLD_F.indexOf(v) >= 0) return coldEmails(v === 'cold' ? 'all' : v, q);
    if (v === 'projects') return projectMail(q);
    setTab('emails'); v = ['talk', 'all', 'unfiled', 'replies'].indexOf(v) >= 0 ? v : 'talk';
    return api('emails?view=' + v + (q ? '&q=' + encodeURIComponent(q) : '')).then(function (d) {
      var c = d.counts;
      var tabs = '<div class="chips">' + [['projects', 'Projects and Potential Clients'], ['talk', 'Conversations'], ['replies', 'Replies'], ['all', 'All mail'], ['unfiled', 'Not filed' + (c.unfiled ? ' (' + c.unfiled + ')' : '')], ['cold', 'Cold emails']].map(function (s) {
        return '<a class="chip' + (v === s[0] ? ' on' : '') + '" href="#/emails/' + s[0] + '">' + esc(s[1]) + '</a>'; }).join('') + '</div>';
      var body = '';
      if (v === 'unfiled') {
        body = '<section class="card list">' + (d.unfiled.map(function (r) {
          return '<div class="row mailrow" data-mid="' + r.id + '"><div class="row-main"><b>' + esc(r.name || r.addr) + '</b><span class="sub">' + esc((r.direction === 'out' ? 'To ' : 'From ') + r.addr) + '</span>' +
            '<span class="sub clip">' + esc(r.subject || '(no subject)') + '</span><span class="sub">' + esc((r.body || '').slice(0, 220)) + '</span>' +
            '<div class="mailacts"><select class="mfile" aria-label="File on"><option value="">File on a contact...</option></select><button class="btn sm solid" data-mact="lead">New lead</button><button class="btn sm" data-mact="hide">Hide</button>' + (r.url ? '<a class="btn sm" href="' + esc(r.url) + '" target="_blank" rel="noopener">Open in Gmail</a>' : '') + '</div></div>' +
            '<div class="row-side"><span class="sub">' + esc(when(r.sent_at)) + '</span></div></div>';
        }).join('') || '<p class="muted">All caught up. Email from someone who isn\'t in the CRM yet lands here so you can file it.</p>') + '</section>';
      } else if (v === 'all') {
        body = '<section class="card list">' + (d.mail.map(function (r) {
          return '<a class="row" href="#/contact/' + r.contact_id + '"><div class="row-main"><b>' + esc(r.name) + '</b><span class="sub clip">' + esc(r.subject || r.party || '') + '</span><span class="sub clip">' + esc(r.snippet) + '</span></div>' +
            '<div class="row-side"><span class="pill em-' + (r.kind === 'email_in' ? 'replied' : r.kind === 'bounce' ? 'bounced' : r.kind === 'auto_reply' ? 'auto' : 'sent') + '">' + esc(MAIL_KIND[r.kind] || '') + '</span><span class="sub">' + esc(when(r.at)) + '</span></div></a>';
        }).join('') || '<p class="muted">No email filed yet.</p>') + '</section>';
      } else {
        body = '<section class="card list">' + (d.convs.map(function (r) {
          return '<a class="row" href="#/contact/' + r.id + '"><div class="row-main"><b>' + esc(r.name) + (r.company && r.company !== r.name ? ' <span class="sub">' + esc(r.company) + '</span>' : '') + '</b><span class="sub clip">' + esc(r.subject || '') + '</span><span class="sub clip">' + esc(r.snippet) + '</span></div>' +
            '<div class="row-side"><span class="pill em-' + (r.last_kind === 'email_in' ? 'replied' : r.last_kind === 'bounce' ? 'bounced' : r.last_kind === 'auto_reply' ? 'auto' : 'sent') + '">' + esc(r.last_kind === 'email_in' ? 'They wrote' : MAIL_KIND[r.last_kind] || '') + '</span><span class="sub">' + esc(when(r.last_at)) + '</span>' +
            '<span class="sub">' + r.count + ' email' + (r.count > 1 ? 's' : '') + '</span>' + (r.kind === 'customer' ? '<span class="pill cust">Customer</span>' : '') + '</div></a>';
        }).join('') || '<p class="muted">No conversations yet.</p>') + '</section>';
      }
      view.innerHTML = '<div class="bar"><h1>Emails</h1></div>' +
        '<div class="stats"><a class="stat" href="#/emails/talk"><b>' + c.talk + '</b><span>Conversations</span></a><a class="stat" href="#/emails/replies"><b>' + c.replies + '</b><span>Wrote back</span></a><a class="stat" href="#/emails/unfiled"><b>' + c.unfiled + '</b><span>Not filed</span></a><a class="stat" href="#/emails/all"><b>' + c.mail + '</b><span>Emails filed</span></a></div>' +
        '<form class="search"><input type="search" name="q" placeholder="Search name, company or email text" value="' + esc(q || '') + '"></form>' + tabs + body +
        '<p class="muted small pad">Email you send and get at jaden@jjcoastalcomplete.pro and your Gmail is filed here on the right contact, job and invoice. Replies to cold emails go on your pipeline.</p>';
      view.querySelector('.search').addEventListener('submit', function (e) { e.preventDefault(); emails(v, e.target.q.value.trim()).catch(fail); });
      if (v !== 'unfiled' || !d.unfiled.length) return;
      api('clients').then(function (cl) {
        var o = cl.clients.map(function (x) { return '<option value="' + x.id + '">' + esc(x.name + (x.company && x.company !== x.name ? ' (' + x.company + ')' : '')) + '</option>'; }).join('');
        [].forEach.call(view.querySelectorAll('.mfile'), function (s) { s.insertAdjacentHTML('beforeend', o); });
      }).catch(function () {});
      [].forEach.call(view.querySelectorAll('.mailrow'), function (row) {
        var mid = row.getAttribute('data-mid');
        row.querySelector('.mfile').addEventListener('change', function (e) {
          if (!e.target.value) return;
          api('mail/' + mid + '/file', { method: 'POST', body: { contact_id: e.target.value } }).then(function () { toast('Filed'); emails('unfiled'); }).catch(fail);
        });
        [].forEach.call(row.querySelectorAll('[data-mact]'), function (b) {
          b.addEventListener('click', function () {
            var act = b.getAttribute('data-mact');
            var payload = act === 'hide' ? { sender: confirm('Also hide future email from this sender?') } : { business: curBiz() || null };
            b.disabled = true;
            api('mail/' + mid + '/' + act, { method: 'POST', body: payload }).then(function (r) {
              if (act === 'lead') { toast('Added as a new lead'); location.hash = '#/contact/' + r.contact_id; } else { toast('Hidden'); emails('unfiled'); }
            }).catch(function (err) { b.disabled = false; fail(err); });
          });
        });
      });
    });
  }

  // ---------- Projects and Potential Clients: plant and project leads with their emails ----------
  var PJ_ST = { replied: 'They wrote back', sent: 'Emailed', ready: 'Email ready to send', noemail: 'Not emailed yet', call: 'Call them', bounced: 'Email bounced' };
  function projectMail(q, f) {
    setTab('projects'); f = f || 'all';
    return api('emails?view=projects' + (q ? '&q=' + encodeURIComponent(q) : '')).then(function (d) {
      var c = d.pcounts, list = f === 'all' ? d.projects : d.projects.filter(function (r) { return r.state === f; });
      view.innerHTML = '<div class="bar"><h1>Projects and Potential Clients</h1><a class="btn sm" href="#/emails">All email</a></div>' +
        '<div class="stats">' + [['all', 'Projects and clients'], ['replied', 'Wrote back'], ['sent', 'Emailed'], ['ready', 'Ready to email']].map(function (s) {
          return '<a class="stat" href="#" data-pf="' + s[0] + '"><b>' + (c[s[0]] || 0) + '</b><span>' + s[1] + '</span></a>'; }).join('') + '</div>' +
        '<form class="search"><input type="search" name="q" placeholder="Search company, project or email" value="' + esc(q || '') + '"></form>' +
        '<div class="chips">' + [['all', 'All'], ['replied', 'Wrote back'], ['sent', 'Emailed'], ['ready', 'Ready to email'], ['call', 'Call them'], ['bounced', 'Bounced']].map(function (s) {
          return '<a class="chip' + (f === s[0] ? ' on' : '') + '" href="#" data-pf="' + s[0] + '">' + s[1] + (c[s[0]] && s[0] !== 'all' ? ' (' + c[s[0]] + ')' : '') + '</a>'; }).join('') + '</div>' +
        '<section class="card list">' + (list.map(function (r) {
          var dr = r.draft;
          var drHtml = dr ? '<div class="pjdraft"><span class="sub"><b>Email ready:</b> ' + esc(dr.subject || '(no subject)') + '</span><span class="sub">To ' + esc(dr.to || '') + (r.follow_up ? ' · Follow up ' + esc(nice(r.follow_up)) : '') + '</span>' +
            '<details><summary>Read the email</summary><p class="pre">' + esc(dr.body || '') + '</p></details>' +
            '<div class="mailacts">' + (dr.url ? '<a class="btn sm solid" href="' + esc(dr.url) + '" target="_blank" rel="noopener">Open in Gmail to send</a>' : '') + '<button class="btn sm" data-dsent="' + dr.id + '">I sent it</button></div></div>' : '';
          return '<div class="pjitem"><a class="row" href="#/contact/' + r.id + '"><div class="row-main"><b>' + esc(r.company && r.company !== r.name ? r.company : r.name) + '</b>' +
            (r.company && r.company !== r.name ? '<span class="sub">' + esc(r.name) + '</span>' : '') +
            (r.project ? '<span class="sub clip">' + esc(r.project) + '</span>' : '') +
            (r.subject ? '<span class="sub clip">' + esc((r.replies ? 'Last email: ' : 'Sent: ') + r.subject) + '</span>' : '') + '</div>' +
            '<div class="row-side"><span class="pill em-' + (r.state === 'replied' ? 'replied' : r.state === 'bounced' ? 'bounced' : r.state === 'sent' ? 'sent' : 'not_sent') + '">' + esc(PJ_ST[r.state]) + '</span>' +
            (r.last_at ? '<span class="sub">' + esc(when(r.last_at)) + '</span>' : '') + bizTag(r.business) + '</div></a>' + drHtml + '</div>';
        }).join('') || '<p class="muted">Nothing here yet.</p>') + '</section>' +
        '<p class="muted small pad">Plant and project leads live here with every email you send them and every reply. New project leads land here on their own; open any contact and tap "Add to Projects" to put it here.</p>';
      view.querySelector('.search').addEventListener('submit', function (e) { e.preventDefault(); projectMail(e.target.q.value.trim(), f).catch(fail); });
      [].forEach.call(view.querySelectorAll('[data-pf]'), function (a) { a.addEventListener('click', function (e) { e.preventDefault(); projectMail(q, a.getAttribute('data-pf')).catch(fail); }); });
      [].forEach.call(view.querySelectorAll('[data-dsent]'), function (b) { b.addEventListener('click', function () { b.disabled = true; api('mail/drafts/' + b.getAttribute('data-dsent'), { method: 'POST', body: { status: 'sent' } }).then(function () { toast('Marked sent. Your email check files it on the contact.'); projectMail(q, f); }).catch(function (e) { b.disabled = false; fail(e); }); }); });
    });
  }

  // ---------- maintenance plans (service agreements) ----------
  var PLAN_P = [['week', 'Weekly'], ['2weeks', 'Every 2 weeks'], ['month', 'Monthly'], ['quarter', 'Every 3 months'], ['6months', 'Every 6 months'], ['year', 'Yearly']];
  function plans() {
    setTab('plans');
    return api('agreements').then(function (d) {
      var act = d.agreements.filter(function (a) { return a.status === 'active'; });
      view.innerHTML = '<div class="bar"><h1>Maintenance plans</h1><a class="btn solid sm" href="#/plan/new">+ New plan</a></div>' +
        '<div class="stats"><div class="stat"><b>' + money(d.mrr) + '</b><span>Each month</span></div><div class="stat"><b>' + money(d.mrr * 12) + '</b><span>Each year</span></div><div class="stat"><b>' + act.length + '</b><span>Active plans</span></div></div>' +
        '<section class="card list">' + (d.agreements.map(function (a) {
          return '<a class="row" href="#/plan/' + a.id + '"><div class="row-main"><b>' + esc(a.title) + '</b><span class="sub">' + esc(a.contact_name + (a.company && a.company !== a.contact_name ? ' (' + a.company + ')' : '')) + '</span>' +
            '<span class="sub">' + esc(label(PLAN_P, a.visit_every)) + ' visits' + (a.next_visit ? ', next ' + nice(a.next_visit) : '') + '</span></div>' +
            '<div class="row-side"><b>' + money(a.price) + '</b><span class="sub">' + esc(label(PLAN_P, a.bill_every).toLowerCase()) + '</span>' + (a.status !== 'active' ? '<span class="pill">' + esc(a.status === 'paused' ? 'Paused' : 'Ended') + '</span>' : '') + bizTag(a.business) + '</div></a>';
        }).join('') || '<p class="muted">No plans yet. A maintenance plan books its own visits two weeks ahead and drafts its own invoice each period, so steady monthly work keeps coming in.</p>') + '</section>';
    });
  }
  function planFields(a, clients) {
    a = a || {};
    return '<form class="card form" id="pform">' +
      (clients ? '<label>Customer<select name="contact_id" required><option value="">Pick the customer</option>' + clients.map(function (c) { return '<option value="' + c.id + '"' + (String(c.id) === String(a.contact_id) ? ' selected' : '') + '>' + esc(c.name + (c.company && c.company !== c.name ? ' (' + c.company + ')' : '')) + '</option>'; }).join('') + '</select></label>' : '') +
      '<label>Plan name<input name="title" required maxlength="120" placeholder="Monthly conveyor and pump PM" value="' + esc(a.title) + '"></label>' +
      '<label>Price each billing period ($)<input name="price" inputmode="decimal" value="' + esc(a.price != null ? a.price : '') + '"></label>' +
      '<label>Bill<select name="bill_every">' + opts(PLAN_P, a.bill_every || 'month') + '</select></label>' +
      '<label>Visits<select name="visit_every">' + opts(PLAN_P, a.visit_every || 'month') + '</select></label>' +
      (a.id ? '<label>Next visit<input type="date" name="next_visit" value="' + esc(a.next_visit || '') + '"></label><label>Next invoice<input type="date" name="next_bill" value="' + esc(a.next_bill || '') + '"></label>'
        : '<label>Starts (first invoice)<input type="date" name="start_date" value="' + esc(a.start_date || today()) + '"></label><label>First visit<input type="date" name="first_visit" value="' + esc(today()) + '"></label>') +
      '<label>Visit start time<input type="time" name="start_time" value="' + esc(a.start_time || '') + '"></label>' +
      '<label>Hours per visit<input name="visit_hours" inputmode="decimal" value="' + esc(a.visit_hours || '') + '"></label>' +
      '<label>Where<input name="location" maxlength="200" placeholder="Same as the customer\'s address" value="' + esc(a.location || '') + '"></label>' +
      tradeField(a.service || '') + bizField(a.business, a.service) +
      '<label>Ends (leave empty for no end)<input type="date" name="end_date" value="' + esc(a.end_date || '') + '"></label>' +
      '<label>What each visit covers<textarea name="details" rows="4" maxlength="2000" placeholder="Grease and check conveyors, check pump seals, belt tension, 30-point report">' + esc(a.details || '') + '</textarea></label>' +
      '<label class="check"><input type="checkbox" name="auto_invoice"' + (a.auto_invoice === 0 ? '' : ' checked') + '> Draft the invoice each period (you look it over and send it)</label>' +
      (a.id ? '<label>Status<select name="status">' + opts([['active', 'Active'], ['paused', 'Paused'], ['ended', 'Ended']], a.status) + '</select></label>' : '') +
      '<button class="btn solid wide" type="submit">Save plan</button></form>';
  }
  function planForm(a, cid) {
    setTab('plans');
    return Promise.all([api('clients'), trades()]).then(function (r) {
      view.innerHTML = '<div class="bar"><h1>New maintenance plan</h1><a class="btn sm" href="#/plans">Cancel</a></div>' + planFields({ contact_id: cid }, r[0].clients);
      var f = document.getElementById('pform'); hookBizAuto(f);
      f.addEventListener('submit', function (e) {
        e.preventDefault(); var b = formData(f);
        api('agreements', { method: 'POST', body: b }).then(function (x) { toast('Plan saved. Its visits are on the calendar.'); location.hash = '#/plan/' + x.id; }).catch(fail);
      });
    });
  }
  function planPage(id, editing) {
    setTab('plans');
    return Promise.all([api('agreements/' + id), trades()]).then(function (r) {
      var d = r[0], a = d.agreement;
      if (editing) {
        view.innerHTML = '<div class="bar"><h1>Edit plan</h1><a class="btn sm" href="#/plan/' + id + '">Cancel</a></div>' + planFields(a, null) +
          (ME.role === 'owner' ? '<section class="card"><button class="btn danger wide" id="pdel">Delete this plan</button><p class="muted small">Booked visits still to come are removed. Past jobs and invoices stay.</p></section>' : '');
        var f = document.getElementById('pform'); hookBizAuto(f);
        f.addEventListener('submit', function (e) { e.preventDefault(); api('agreements/' + id, { method: 'PUT', body: formData(f) }).then(function () { toast('Saved'); location.hash = '#/plan/' + id; }).catch(fail); });
        var del = document.getElementById('pdel');
        if (del) del.addEventListener('click', function () { if (!confirm('Delete this plan?')) return; api('agreements/' + id, { method: 'DELETE' }).then(function () { toast('Deleted'); location.hash = '#/plans'; }).catch(fail); });
        return;
      }
      view.innerHTML = '<div class="bar"><h1>' + esc(a.title) + '</h1><a class="btn sm" href="#/plan/' + id + '/edit">Edit</a></div>' +
        '<section class="card"><div class="facts">' +
        '<div><span>Customer</span><a href="#/contact/' + a.contact_id + '"><b>' + esc(a.contact_name) + '</b></a></div>' +
        '<div><span>Price</span><b>' + money(a.price) + '</b><small>' + esc(label(PLAN_P, a.bill_every)) + ', ' + money(a.monthly) + ' a month</small></div>' +
        '<div><span>Next visit</span><b>' + esc(a.next_visit ? nice(a.next_visit) : 'None') + '</b><small>' + esc(label(PLAN_P, a.visit_every)) + '</small></div>' +
        '<div><span>Next invoice</span><b>' + esc(a.auto_invoice && a.next_bill ? nice(a.next_bill) : 'Off') + '</b><small>' + esc(a.status === 'active' ? 'Active' : a.status === 'paused' ? 'Paused' : 'Ended') + '</small></div>' +
        '</div>' + (a.details ? '<p class="pre">' + esc(a.details) + '</p>' : '') + '</section>' +
        '<section class="card list"><h2>Visits</h2>' + (d.jobs.map(function (j) { return '<a class="row" href="#/job/' + j.id + '"><div class="row-main"><b>' + esc(nice(j.scheduled_for)) + (j.start_time ? ', ' + esc(time12(j.start_time)) : '') + '</b><span class="sub">' + esc(j.title) + '</span></div><div class="row-side"><span class="pill js-' + esc(j.status) + '">' + esc(label(JOB_ST, j.status)) + '</span></div></a>'; }).join('') || '<p class="muted">Visits are booked two weeks ahead.</p>') + '</section>' +
        '<section class="card list"><h2>Invoices</h2>' + (d.invoices.map(function (i) { return '<a class="row" href="#/invoice/' + i.id + '"><div class="row-main"><b>' + esc(i.number) + '</b><span class="sub">Due ' + esc(nice(i.due_date)) + '</span></div><div class="row-side"><b>' + money(i.total) + '</b><span class="pill">' + esc(i.status) + '</span></div></a>'; }).join('') || '<p class="muted">Each period\'s invoice shows here as a draft on its day.</p>') + '</section>';
    });
  }

  // ---------- price book ----------
  var PB_KIND = [['service', 'Service'], ['labor', 'Labor'], ['part', 'Part'], ['material', 'Material'], ['equipment', 'Equipment rental'], ['fee', 'Fee']];
  var pbCache = null;
  function priceBook() { if (pbCache) return Promise.resolve(pbCache); return api('pricebook').then(function (d) { pbCache = d.items.filter(function (x) { return x.active; }); return pbCache; }).catch(function () { return []; }); }
  // On invoice and quote lines, typing a price book item fills in its price.
  document.addEventListener('focusin', function (e) {
    var el = e.target; if (!el || !el.classList || !el.classList.contains('idesc') || el.getAttribute('list')) return;
    priceBook().then(function (items) {
      if (!items.length) return;
      var dl = document.getElementById('pblist');
      if (!dl) { dl = document.createElement('datalist'); dl.id = 'pblist'; document.body.appendChild(dl); }
      dl.innerHTML = items.map(function (x) { return '<option value="' + esc(x.name) + '">' + esc(money(x.price) + (x.unit ? ' / ' + x.unit : '')) + '</option>'; }).join('');
      el.setAttribute('list', 'pblist');
    });
  });
  document.addEventListener('change', function (e) {
    var el = e.target; if (!el || !el.classList || !el.classList.contains('idesc') || !pbCache) return;
    var it = pbCache.filter(function (x) { return x.name === el.value; })[0], row = el.closest('.iline'), pr = row && row.querySelector('.iprice');
    if (!it || !pr || (pr.value && parseFloat(pr.value) > 0)) return;
    pr.value = it.price; pr.dispatchEvent(new Event('input', { bubbles: true })); pr.dispatchEvent(new Event('change', { bubbles: true }));
  });
  function pricebook() {
    setTab('pricebook');
    return Promise.all([api('pricebook'), trades()]).then(function (r) {
      var d = r[0];
      function rowHtml(x) {
        return '<div class="row pbrow" data-pid="' + x.id + '"><div class="row-main"><b>' + esc(x.name) + '</b><span class="sub">' + esc([label(PB_KIND, x.kind), x.trade, x.unit ? 'per ' + x.unit : ''].filter(Boolean).join(' · ')) + '</span>' + (x.details ? '<span class="sub">' + esc(x.details) + '</span>' : '') + '</div>' +
          '<div class="row-side"><b>' + money(x.price) + '</b>' + (x.cost != null ? '<span class="sub">Cost ' + money(x.cost) + (x.price > 0 ? ', ' + Math.round((x.price - x.cost) / x.price * 100) + '% margin' : '') + '</span>' : '') + (x.active ? '' : '<span class="pill">Off</span>') + '<button class="btn sm" data-pedit="' + x.id + '">Edit</button></div></div>';
      }
      function formHtml(x) {
        x = x || {};
        return '<form class="card form" id="pbform"><h2>' + (x.id ? 'Edit item' : 'Add an item') + '</h2>' +
          '<label>Name<input name="name" required maxlength="160" placeholder="Pump seal replacement" value="' + esc(x.name) + '"></label>' +
          '<label>Kind<select name="kind">' + opts(PB_KIND, x.kind || 'service') + '</select></label>' +
          '<label>Price ($)<input name="price" inputmode="decimal" value="' + esc(x.price != null ? x.price : '') + '"></label>' +
          '<label>Your cost ($, optional)<input name="cost" inputmode="decimal" value="' + esc(x.cost != null ? x.cost : '') + '"></label>' +
          '<label>Per (optional)<input name="unit" maxlength="20" placeholder="hour, foot, each" value="' + esc(x.unit || '') + '"></label>' +
          tradeField(x.trade || '').replace('name="service"', 'name="trade"') +
          '<label>Notes<textarea name="details" rows="2" maxlength="1000">' + esc(x.details || '') + '</textarea></label>' +
          (x.id ? '<label class="check"><input type="checkbox" name="active"' + (x.active ? ' checked' : '') + '> Show in the list</label>' : '') +
          '<button class="btn solid wide" type="submit">Save</button>' + (x.id ? '<button class="btn danger wide" type="button" id="pbdel">Delete</button>' : '') + '</form>';
      }
      view.innerHTML = '<div class="bar"><h1>Price book</h1></div><p class="muted small pad">Your standard prices for work, labor, parts and rentals. On an invoice or quote, start typing a line and pick one: the price fills in.</p>' +
        '<div id="pbf">' + formHtml() + '</div><section class="card list">' + (d.items.map(rowHtml).join('') || '<p class="muted">No items yet.</p>') + '</section>';
      function hookForm(x) {
        var f = document.getElementById('pbform');
        f.addEventListener('submit', function (e) {
          e.preventDefault(); var b = formData(f); if (!x) b.active = true;
          api('pricebook' + (x ? '/' + x.id : ''), { method: x ? 'PUT' : 'POST', body: b }).then(function () { pbCache = null; toast('Saved'); pricebook(); }).catch(fail);
        });
        var del = document.getElementById('pbdel');
        if (del) del.addEventListener('click', function () { if (!confirm('Delete this item?')) return; api('pricebook/' + x.id, { method: 'DELETE' }).then(function () { pbCache = null; pricebook(); }).catch(fail); });
      }
      hookForm(null);
      [].forEach.call(view.querySelectorAll('[data-pedit]'), function (b) {
        b.addEventListener('click', function () {
          var x = d.items.filter(function (i) { return String(i.id) === b.getAttribute('data-pedit'); })[0];
          document.getElementById('pbf').innerHTML = formHtml(x); hookForm(x); window.scrollTo(0, 0);
        });
      });
    });
  }

  // ---------- dispatch board: who is where today ----------
  function dispatch(day) {
    setTab('dispatch');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '')) day = today();
    var p = day.split('-'), dt = new Date(+p[0], +p[1] - 1, +p[2]);
    var prev = ymd(new Date(+p[0], +p[1] - 1, +p[2] - 1)), next = ymd(new Date(+p[0], +p[1] - 1, +p[2] + 1));
    return api('dispatch?day=' + day).then(function (d) {
      var cols = [{ id: '', name: 'Not assigned' }].concat(d.users.map(function (u) { return { id: String(u.id), name: u.name || u.username }; }));
      function card(j) {
        return '<div class="dcard"><a href="#/job/' + j.id + '"><b>' + (j.start_time ? esc(time12(j.start_time)) + ' ' : '') + esc(j.title) + '</b></a><span class="sub">' + esc([j.contact_name, jobLoc(j)].filter(Boolean).join(' · ')) + '</span>' +
          '<span class="pill js-' + esc(j.status) + '">' + esc(label(JOB_ST, j.status)) + '</span>' +
          '<div class="dctl"><select data-jassign="' + j.id + '" aria-label="Assign to">' + cols.map(function (c) { return '<option value="' + c.id + '"' + (String(j.assigned_to || '') === c.id ? ' selected' : '') + '>' + esc(c.id ? c.name : 'Nobody') + '</option>'; }).join('') + '</select>' +
          '<input type="time" data-jtime="' + j.id + '" value="' + esc(j.start_time || '') + '" aria-label="Start time">' + (j.scheduled_for ? '' : '<button class="btn sm" data-jday="' + j.id + '">Book for this day</button>') + '</div></div>';
      }
      var byCol = {}; cols.forEach(function (c) { byCol[c.id] = []; });
      d.jobs.forEach(function (j) { var k = String(j.assigned_to || ''); (byCol[k] || byCol['']).push(j); });
      view.innerHTML = '<div class="bar"><h1>Dispatch: ' + esc(dt.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })) + '</h1><div class="calnav"><a class="btn sm" href="#/dispatch/' + prev + '">Prev</a><a class="btn sm" href="#/dispatch/' + today() + '">Today</a><a class="btn sm" href="#/dispatch/' + next + '">Next</a></div></div>' +
        '<div class="dboard">' + cols.map(function (c) { return '<section class="card dcol"><h2>' + esc(c.name) + ' <span class="sub">' + byCol[c.id].length + '</span></h2>' + (byCol[c.id].map(card).join('') || '<p class="muted small">Nothing booked.</p>') + '</section>'; }).join('') + '</div>' +
        (d.unscheduled.length ? '<section class="card"><h2>Booked, no day yet</h2>' + d.unscheduled.map(card).join('') + '</section>' : '') +
        '<p class="muted small pad">Pick who goes and the start time; it saves right away. Booking a day gets the customer\'s confirmation text ready on Home.</p>';
      function save(jid, b, msg) { api('jobs/' + jid, { method: 'PUT', body: b }).then(function () { toast(msg); dispatch(day); }).catch(fail); }
      [].forEach.call(view.querySelectorAll('[data-jassign]'), function (s) { s.addEventListener('change', function () { save(s.getAttribute('data-jassign'), { assigned_to: s.value || null }, s.value ? 'Assigned' : 'Unassigned'); }); });
      [].forEach.call(view.querySelectorAll('[data-jtime]'), function (s) { s.addEventListener('change', function () { save(s.getAttribute('data-jtime'), { start_time: s.value || null }, 'Time saved'); }); });
      [].forEach.call(view.querySelectorAll('[data-jday]'), function (b) { b.addEventListener('click', function () { save(b.getAttribute('data-jday'), { scheduled_for: day, status: 'scheduled' }, 'Booked for ' + nice(day)); }); });
    });
  }

  // ---------- calendar: send jobs to Google Calendar ----------
  function calFeedCard() {
    if (ME.role !== 'owner') return;
    var box = document.getElementById('calfeed'); if (!box) return;
    api('calfeed').then(function (d) {
      function draw(on, link) {
        var g = link ? 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(link.replace(/^https:/, 'webcal:')) : '';
        box.innerHTML = '<h2>Google Calendar</h2>' + (on ? '<p class="muted small">Your jobs, plan visits and paid invoices show in Google Calendar as their own calendar, "J&amp;J CRM jobs". Google checks for changes every few hours.</p><div class="acts"><a class="btn solid sm" href="' + esc(g) + '" target="_blank" rel="noopener">Add to Google Calendar</a><button class="btn sm" id="cfcopy">Copy link</button><button class="btn sm" id="cfoff">Turn off</button></div><p class="muted small">Keep this link private: anyone with it can see your job list.</p>'
          : '<p class="muted small">Show every job, plan visit and paid invoice in your Google Calendar, updated on its own.</p><button class="btn solid sm" id="cfon">Turn on</button>');
        var on1 = document.getElementById('cfon'), off = document.getElementById('cfoff'), cp = document.getElementById('cfcopy');
        if (on1) on1.addEventListener('click', function () { api('calfeed', { method: 'POST', body: {} }).then(function (r) { draw(true, r.url); }).catch(fail); });
        if (off) off.addEventListener('click', function () { if (!confirm('Turn off the Google Calendar link? Google stops getting updates.')) return; api('calfeed', { method: 'DELETE' }).then(function () { draw(false); }).catch(fail); });
        if (cp) cp.addEventListener('click', function () { (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function () { toast('Link copied'); }, function () { prompt('Copy this link', link); }); });
      }
      draw(d.on, d.url);
    }).catch(function () {});
  }

  // ---------- reports: where the money comes from ----------
  function funnelCard() {
    var box = document.getElementById('funnel'); if (!box) return;
    api('funnel').then(function (d) {
      var q = d.quotes || {}, inv = d.invoices || {}, rate = (q.won || 0) + (q.lost || 0) ? Math.round((q.won || 0) / ((q.won || 0) + (q.lost || 0)) * 100) + '%' : 'None yet';
      box.innerHTML = '<h2>Sales, last 12 months</h2><div class="facts"><div><span>Quotes won</span><b>' + esc(rate) + '</b><small>' + (q.won || 0) + ' won, ' + (q.lost || 0) + ' lost, ' + Math.max(0, (q.sent || 0) - (q.won || 0) - (q.lost || 0)) + ' waiting</small></div>' +
        '<div><span>Average paid job</span><b>' + money(inv.avg) + '</b><small>' + (inv.n || 0) + ' paid invoices</small></div>' +
        '<div><span>Maintenance plans</span><b>' + money(d.plans.mrr) + '/mo</b><small>' + d.plans.n + ' active</small></div></div>' +
        '<h3 class="day">Where leads come from</h3>' + (d.sources.map(function (s) { return '<div class="row"><div class="row-main"><b>' + esc(s.source) + '</b><span class="sub">' + s.leads + ' leads, ' + s.won + ' won, ' + s.working + ' in progress</span></div><div class="row-side"><b>' + money(s.paid) + '</b><span class="sub">paid</span></div></div>'; }).join('') || '<p class="muted">No leads yet.</p>');
    }).catch(function () {});
  }


  // ---------- Agent: the morning report and Florida projects the Google Cloud agent found ----------
  function mdLite(src) {
    var out = [], list = false;
    String(src || '').split('\n').forEach(function (line) {
      var t = esc(line).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      var li = /^\s*[-*]\s+(.*)$/.exec(t);
      if (li) { if (!list) { out.push('<ul>'); list = true; } out.push('<li>' + li[1] + '</li>'); return; }
      if (list) { out.push('</ul>'); list = false; }
      var hd = /^(#{1,3})\s+(.*)$/.exec(t);
      if (hd) out.push('<h3>' + hd[2] + '</h3>');
      else if (t.trim()) out.push('<p>' + t + '</p>');
    });
    if (list) out.push('</ul>');
    return out.join('');
  }
  function fillAgentCard() {
    var box = document.getElementById('agentcard'); if (!box || ME.role === 'tech') return;
    api('agent').then(function (d) {
      var r = d.reports && d.reports[0]; if (!r || !box.isConnected) return;
      var fresh = (Date.now() - new Date(r.created_at.replace(' ', 'T') + 'Z').getTime()) < 36 * 3600e3;
      if (!fresh) return;
      var newFinds = (d.finds || []).filter(function (f) { return f.status === 'new'; }).length;
      var first = String(r.body).split('\n').filter(function (l) { return l.trim() && !/^#/.test(l); }).slice(0, 3).join('\n');
      box.innerHTML = '<section class="card agentcard"><h2>' + esc(r.title || 'Morning report') + '</h2>' + mdLite(first) + '<div class="acts"><a class="btn solid sm" href="#/agent">Read the full report</a>' + (newFinds ? '<a class="btn sm" href="#/agent/projects">' + newFinds + ' new project' + (newFinds > 1 ? 's' : '') + ' found</a>' : '') + '</div></section>';
    }).catch(function () {});
  }
  var FIND_ST = [['new', 'New'], ['working', 'Working on it'], ['bid', 'Bid sent'], ['dismissed', 'Not for us']];
  function agentChips(tab, nFinds) {
    var chip = function (k, l) { return '<a class="chip' + (tab === k ? ' on' : '') + '" href="#/agent/' + k + '">' + l + '</a>'; };
    return '<div class="bar"><h1>Agent</h1></div><div class="chips">' + chip('today', 'Morning report') + chip('team', 'Team') + chip('bids', 'Bids') + chip('projects', 'Projects found' + (nFinds != null ? ' (' + nFinds + ')' : '')) + chip('past', 'Past reports') + '</div>';
  }
  var BID_ST = [['new', 'New'], ['bidding', 'Bidding it'], ['submitted', 'Bid sent'], ['passed', 'Passing']];
  function teamPage(tab) {
    return api('agent/team').then(function (d) {
      var off = d.connected ? '' : '<section class="card"><p class="muted">The agents are not switched on in Google Cloud yet. Once they are, each one shows its last run here.</p></section>';
      var body;
      if (tab === 'team') {
        body = d.agents.map(function (a) {
          var l = a.last;
          return '<section class="card"><div class="note-h"><b>' + esc(a.name) + '</b><span class="pill">' + esc(a.when) + '</span></div><p class="sub">' + esc(a.what) + '</p>' +
            (l ? '<p class="small"><b>Last run ' + esc(when(l.created_at)) + ':</b> ' + esc(l.summary || '') + '</p>' : '<p class="muted small">Has not run yet.</p>') + '</section>';
        }).join('') +
          '<h3 class="day">Drafts waiting for you (' + d.drafts.length + ')</h3>' +
          (d.drafts.length ? d.drafts.map(function (m) {
            return '<a class="row" href="#/texts/' + m.contact_id + '"><div class="row-main"><b>' + esc(m.company || m.name) + '</b><span class="sub clip">' + esc((m.channel === 'sms' ? 'Text: ' : (m.subject ? m.subject + ': ' : '')) + m.body) + '</span></div><div class="row-side"><span class="sub">' + esc(String(m.author || '').replace(/^Agent: /, '')) + '</span></div></a>';
          }).join('') : '<p class="muted pad">No drafts waiting.</p>') +
          '<p class="muted small pad">The agents never send anything. Open a draft, check it, then press Open in Gmail or Send yourself.</p>';
      } else {
        body = d.bids.length ? d.bids.map(function (b) {
          var est = b.est_high ? money(b.est_low || 0) + ' to ' + money(b.est_high) : '';
          return '<section class="card find"><div class="note-h"><b>' + esc(b.title) + '</b>' + (b.score ? '<span class="pill">Fit ' + b.score + '/10</span>' : '') + '</div>' +
            '<p class="sub">' + esc([b.agency, b.number ? '#' + b.number : '', b.location, est].filter(Boolean).join(' · ')) + '</p>' +
            '<p class="small"><b>Due ' + esc(nice(b.due_date)) + '</b>' + (b.prebid_date ? ' · ' + (b.prebid_mandatory ? 'Required pre-bid ' : 'Pre-bid ') + esc(nice(b.prebid_date)) : '') + '</p>' +
            (b.scope ? '<p>' + esc(b.scope) + '</p>' : '') + (b.how_to_bid ? '<p class="muted small">' + esc(b.how_to_bid) + '</p>' : '') +
            '<div class="acts">' + (b.source_url ? '<a class="btn sm" href="' + esc(b.source_url) + '" target="_blank" rel="noopener noreferrer">Bid notice</a>' : '') + (b.docs_url ? '<a class="btn sm" href="' + esc(b.docs_url) + '" target="_blank" rel="noopener noreferrer">Documents</a>' : '') + (b.contact_id ? '<a class="btn sm" href="#/contact/' + b.contact_id + '">Agency</a>' : '') +
            '<select data-bst="' + b.id + '">' + opts(BID_ST, b.status) + '</select></div></section>';
        }).join('') + '<p class="muted small pad">Open public bids the bid watcher found. Due dates and pre-bid meetings are on your task list.</p>' : '<section class="card"><p class="muted">No open bids found yet.</p></section>';
      }
      view.innerHTML = agentChips(tab) + off + body;
      [].forEach.call(view.querySelectorAll('[data-bst]'), function (sel) { sel.addEventListener('change', function () { api('agent/bid/' + sel.getAttribute('data-bst'), { method: 'POST', body: { status: sel.value } }).then(function () { toast('Saved'); }).catch(fail); }); });
    });
  }
  function agentPage(which) {
    if (ME.role === 'tech') { location.hash = '#/'; return; }
    setTab('agent');
    if (which === 'team' || which === 'bids') return teamPage(which);
    return api('agent').then(function (d) {
      var tab = which === 'projects' ? 'projects' : which === 'past' ? 'past' : 'today';
      var head = agentChips(tab, (d.finds || []).length);
      var off = d.connected ? '' : '<section class="card"><p class="muted">The agent is not switched on yet. Once it runs in Google Cloud, a report lands here every morning and the projects it finds show under Projects found.</p></section>';
      var body = '';
      if (tab === 'today') {
        var r = d.reports[0];
        body = r ? '<section class="card report"><p class="muted small">' + esc(when(r.created_at)) + '</p>' + mdLite(r.body) + '</section>' : '<section class="card"><p class="muted">No report yet.</p></section>';
      } else if (tab === 'past') {
        body = d.reports.length ? d.reports.map(function (r) { return '<details class="card"><summary><b>' + esc(r.title || 'Report') + '</b> <span class="muted small">' + esc(when(r.created_at)) + '</span></summary>' + mdLite(r.body) + '</details>'; }).join('') : '<section class="card"><p class="muted">No reports yet.</p></section>';
      } else {
        body = (d.finds || []).length ? d.finds.map(function (f) {
          var est = f.est_high ? money(f.est_low || 0) + ' to ' + money(f.est_high) : '';
          return '<section class="card find"><div class="note-h"><b>' + esc(f.title) + '</b>' + (f.score ? '<span class="pill">Fit ' + f.score + '/10</span>' : '') + '</div>' +
            '<p class="sub">' + esc([f.client, f.location, est].filter(Boolean).join(' · ')) + '</p>' +
            (f.scope ? '<p>' + esc(f.scope) + '</p>' : '') + (f.why ? '<p class="muted small">' + esc(f.why) + '</p>' : '') +
            (f.timing || f.deadline ? '<p class="small">' + esc([f.timing, f.deadline ? 'Due ' + nice(f.deadline) : ''].filter(Boolean).join(' · ')) + '</p>' : '') +
            '<div class="acts">' + (f.source_url ? '<a class="btn sm" href="' + esc(f.source_url) + '" target="_blank" rel="noopener noreferrer">Source</a>' : '') + (f.contact_id ? '<a class="btn sm" href="#/contact/' + f.contact_id + '">Lead</a>' : '') + (f.draft_body ? '<button class="btn sm" data-draft="' + f.id + '">Copy email draft</button>' : '') +
            '<select data-fst="' + f.id + '">' + opts(FIND_ST, f.status) + '</select></div></section>';
        }).join('') + '<p class="muted small pad">Found by searching Google from your Google Cloud agent. Email drafts are never sent by the agent. Copy one, check it and send it yourself.</p>' : '<section class="card"><p class="muted">No projects found yet.</p></section>';
      }
      view.innerHTML = head + off + body;
      [].forEach.call(view.querySelectorAll('[data-fst]'), function (sel) { sel.addEventListener('change', function () { api('agent/find/' + sel.getAttribute('data-fst'), { method: 'POST', body: { status: sel.value } }).then(function () { toast('Saved'); if (sel.value === 'dismissed') agentPage('projects'); }).catch(fail); }); });
      [].forEach.call(view.querySelectorAll('[data-draft]'), function (b) { b.addEventListener('click', function () {
        var f = d.finds.filter(function (x) { return String(x.id) === b.getAttribute('data-draft'); })[0]; if (!f) return;
        var t = (f.draft_subject ? 'Subject: ' + f.draft_subject + '\n\n' : '') + f.draft_body;
        if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { toast('Copied'); }).catch(function () { prompt('Copy this', t); }); else prompt('Copy this', t);
      }); });
    });
  }

  // ---------- live updates: every 25 seconds while the CRM is open and on screen ----------
  var liveV = null, liveBusy = false, liveTimer = null;
  var LIVE_SKIP = /^#\/(brain|map|tracker|scan|addleads|import|newjob|new\b|plan\/new)|\/edit/;
  function livePing() {
    if (liveBusy || document.visibilityState === 'hidden' || (navigator.onLine === false)) return;
    liveBusy = true;
    api('ping').then(function (d) {
      var changed = liveV !== null && d.v !== liveV; liveV = d.v;
      if (!changed) return;
      CACHE = {};
      var a = document.activeElement;
      if (LIVE_SKIP.test(location.hash || '') || (a && view.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || view.querySelector('form.dirty')) return;
      route(null, true);
    }).catch(function () {}).then(function () { liveBusy = false; });
  }
  function liveStart() { clearInterval(liveTimer); liveTimer = setInterval(livePing, 25000); livePing(); }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') livePing(); });
  window.addEventListener('focus', livePing);
  window.addEventListener('online', livePing);

  // ---------- Gmail sync card (Settings) ----------
  function gmailCard() {
    var box = document.getElementById('gmailcard'); if (!box) return;
    var m = /[?&]gmail=([^&]*)/.exec(location.hash || ''), msg = m ? decodeURIComponent(m[1]) : '';
    api('gmail').then(function (d) {
      var rows = d.accounts.map(function (a) {
        return '<div class="row"><div class="row-main"><b>' + esc(a.email) + '</b><span class="sub">' + (a.last_error ? '<span class="tag late">' + esc(a.last_error) + '</span>' : a.last_ok_at ? 'Checked ' + esc(when(a.last_ok_at)) : 'Waiting for the first check') + '</span></div>' +
          '<div class="row-side"><button class="btn sm" data-greconn="' + esc(a.email) + '">Reconnect</button><button class="btn sm" data-gdel="' + esc(a.email) + '">Disconnect</button></div></div>';
      }).join('');
      box.innerHTML = '<h2>Email sync (Gmail)</h2>' +
        (msg ? '<p class="small ' + (msg.indexOf('ok:') === 0 ? '' : 'tag late') + '">' + esc(msg.indexOf('ok:') === 0 ? 'Connected ' + msg.slice(3) + '. Your email starts showing in the CRM within a minute.' : msg.slice(4)) + '</p>' : '') +
        '<p class="muted small">The CRM reads your Gmail itself (it never sends, changes or deletes anything) and files every email you send or get on the right contact, job and invoice. While the CRM is open it checks every 25 seconds.</p>' +
        (rows ? '<div class="list">' + rows + '</div>' : '') +
        (d.keys ? '<div class="acts"><button class="btn solid sm" id="gconn">Connect a Gmail</button>' + (d.accounts.length ? '<button class="btn sm" id="gsync">Check now</button>' : '') + '</div>' +
          (d.waiting ? '<p class="muted small">' + d.waiting + ' emails waiting to be filed.</p>' : '') : '') +
        '<details' + (d.keys ? '' : ' open') + '><summary>Google keys' + (d.keys ? ' (saved, ' + esc(d.client_id_end) + ')' : '') + '</summary>' +
        '<ol class="small"><li>In Google Cloud (project JJ CRM), turn on the Gmail API.</li><li>Google Auth Platform: audience Internal (for jaden@jjcoastalcomplete.pro).</li><li>Clients, Create client, Web application. Authorized redirect URI: <b>' + esc(d.redirect) + '</b></li><li>Paste the Client ID and Client secret here.</li></ol>' +
        '<form class="form" id="gkeys"><label>Client ID<input name="client_id" autocomplete="off" spellcheck="false" placeholder="....apps.googleusercontent.com"></label><label>Client secret<input name="client_secret" type="password" autocomplete="off"></label><button class="btn sm solid" type="submit">Save keys</button></form></details>';
      var f = document.getElementById('gkeys');
      f.addEventListener('submit', function (e) { e.preventDefault(); api('gmail/keys', { method: 'PUT', body: formData(f) }).then(function () { toast('Google keys saved'); gmailCard(); }).catch(fail); });
      function connect(hint) { api('gmail/start' + (hint ? '?hint=' + encodeURIComponent(hint) : '')).then(function (r) { location.href = r.url; }).catch(fail); }
      var c = document.getElementById('gconn'); if (c) c.addEventListener('click', function () { connect(''); });
      var sy = document.getElementById('gsync'); if (sy) sy.addEventListener('click', function () { sy.disabled = true; api('gmail/sync', { method: 'POST', body: {} }).then(function (r) { toast(r.filed ? r.filed + ' emails filed' : (r.errors && r.errors.length ? r.errors[0] : 'All caught up')); gmailCard(); }).catch(function (e) { sy.disabled = false; fail(e); }); });
      [].forEach.call(box.querySelectorAll('[data-greconn]'), function (b) { b.addEventListener('click', function () { connect(b.getAttribute('data-greconn')); }); });
      [].forEach.call(box.querySelectorAll('[data-gdel]'), function (b) { b.addEventListener('click', function () { if (!confirm('Stop reading ' + b.getAttribute('data-gdel') + '?')) return; api('gmail/' + encodeURIComponent(b.getAttribute('data-gdel')), { method: 'DELETE' }).then(gmailCard).catch(fail); }); });
    }).catch(function () {});
  }

  // ---------- router ----------
  function route(ev, soft) {
    routePaths = {};
    var keepY = soft ? window.scrollY : 0;
    var raw = (location.hash || '#/').slice(2), qi = raw.indexOf('?'), trade = '';
    if (qi >= 0) { var m = /(?:^|&)trade=([^&]*)/.exec(raw.slice(qi + 1)); trade = m ? decodeURIComponent(m[1]) : ''; raw = raw.slice(0, qi); }
    var h = raw.split('/');
    var p;
    if (!soft) window.scrollTo(0, 0);
    syncGeo();
    if (fab && fab.isConnected) fab.style.display = h[0] === 'brain' ? 'none' : '';
    if (ME.role === 'tech' && ['', 'job', 'jobs', 'invoices', 'invoice', 'settings', 'contact', 'time'].indexOf(h[0]) < 0) h = [''];
    if (ME.role !== 'owner' && h[0] === 'bank') h = [''];
    switch (h[0]) {
      case '': p = home(); break;
      case 'leads': p = contacts('lead', h[1] || '', '', trade); break;
      case 'customers': p = contacts('customer', '', '', trade); break;
      case 'all': p = contacts('', 'all', '', trade); break;
      case 'contact': p = contact(h[1], h[2] === 'edit'); break;
      case 'new': p = h[1] ? newContact(h[1] === 'customer' ? 'customer' : 'lead') : newMenu(); break;
      case 'newjob': p = newJob(h[1]); break;
      case 'job': p = job(h[1], h[2] === 'edit'); break;
      case 'jobs': p = jobs(h[1], trade); break;
      case 'settings': p = settings(); break;
      case 'emails': p = emails(h[1]); break;
      case 'plans': p = plans(); break;
      case 'plan': p = h[1] === 'new' ? planForm(null, h[2]) : planPage(h[1], h[2] === 'edit'); break;
      case 'pricebook': p = pricebook(); break;
      case 'dispatch': p = dispatch(h[1]); break;
      case 'pipeline': p = pipeline(); break;
      case 'invoices': p = invoices(h[1]); break;
      case 'texts': p = h[1] ? thread(h[1]) : texts(); break;
      case 'campaigns': p = campaigns(); break;
      case 'campaign': p = campaign(h[1]); break;
      case 'invoice': p = invoice(h[1]); break;
      case 'quotes': p = quotes(h[1]); break;
      case 'time': p = timesheets(h[1]); break;
      case 'reports': p = reports(); break;
      case 'money': p = moneyPage(h[1]); break;
      case 'map': p = teamMap(); break;
      case 'agent': p = agentPage(h[1]); break;
      case 'tracker': p = tracker(); break;
      case 'bank': p = bank(); break;
      case 'scan': p = scanner(h[1]); break;
      case 'addleads': p = scanner(h[1], true); break;
      case 'ads': p = ads(); break;
      case 'ad': p = ad(h[1]); break;
      case 'quote': p = quote(h[1]); break;
      case 'calls': p = calls(h[1], h[2]); break;
      case 'calendar': p = calendar(h[1]); break;
      case 'import': p = importLeads(); break;
      case 'brain': var cm = /(?:^|[?&])c=(\d+)/.exec((location.hash || '').split('?')[1] ? '?' + location.hash.split('?')[1] : ''); p = brain(cm ? +cm[1] : null); break;
      default: p = home();
    }
    if (soft) Promise.resolve(p).then(function () { window.scrollTo(0, keepY); }, function () {});
    Promise.resolve(p).catch(function (e) { if (e && e.message === 'signed out') return; view.innerHTML = '<section class="card"><p>' + esc(e && e.message ? e.message : 'Something went wrong.') + '</p><a class="btn" href="#/">Back to home</a></section>'; });
  }
  var side = document.getElementById('side'), scrim = document.getElementById('scrim'), mb = document.getElementById('menubtn');
  function menu(open) { document.body.classList.toggle('menu-open', open); mb.setAttribute('aria-expanded', open ? 'true' : 'false'); }
  mb.addEventListener('click', function () { menu(!document.body.classList.contains('menu-open')); });
  scrim.addEventListener('click', function () { menu(false); });
  side.addEventListener('click', function (e) { if (e.target.closest('a')) menu(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') menu(false); });
  var bs = document.getElementById('bizswitch');
  if (bs) { bs.value = curBiz(); bs.addEventListener('change', function () { try { localStorage.setItem('jjcrm_biz', bs.value); } catch (e) {} menu(false); route(); }); }
  window.addEventListener('hashchange', route);
  var BOOT = {}; try { BOOT = JSON.parse(document.body.getAttribute('data-boot') || '{}'); } catch (e) {}
  (BOOT.user ? Promise.resolve({ user: BOOT.user, boot: true }) : api('me')).then(function (d) {
    ME = d.user;
    document.body.classList.add('role-' + ME.role);
    if (ME.role === 'tech') [].forEach.call(document.querySelectorAll('.sidenav a, .top .add'), function (a) { var t = a.getAttribute('data-tab'); if (t === 'money') { a.setAttribute('href', '#/invoices'); a.textContent = 'Invoices'; } if (t === 'team') { a.textContent = 'Timesheets'; a.setAttribute('href', '#/time'); } if (['home', 'jobs', 'money', 'settings', 'team'].indexOf(t) < 0) a.style.display = 'none'; });
    if (ME.role === 'tech' && fab) fab.remove();
    if (ME.role === 'tech' && bs) bs.style.display = 'none';
    if (d.boot && BOOT.stages) { applyStages(BOOT.stages); return; }
    return api('pipelines').then(function (p) { applyStages(p.stages); }).catch(function () {});
  }).catch(function () {}).then(function () { route(); liveStart(); });
})();
