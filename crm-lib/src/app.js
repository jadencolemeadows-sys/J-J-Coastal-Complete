// J&J CRM app (runs only for signed-in users). Plain JavaScript, no libraries.
(function () {
  'use strict';
  var view = document.getElementById('view');
  var LEAD_ST = [['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost']];
  var JOB_ST = [['quote', 'Quote'], ['scheduled', 'Scheduled'], ['in_progress', 'In progress'], ['done', 'Done'], ['invoiced', 'Invoiced'], ['paid', 'Paid'], ['lost', 'Lost']];
  var SERVICES = ['Industrial', 'Mobile mechanic', 'Marine', 'Handyman / home', 'Cleaning', 'Junk removal', 'Other'];
  var SOURCES = ['Phone call', 'Text', 'Email', 'Website form', 'Emergency form', 'Facebook', 'Google', 'Referral', 'Walk-up', 'Other'];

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

  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || 'GET', credentials: 'same-origin', headers: { 'X-CRM': '1' } };
    if (opts.body) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    return fetch('/crm/api/' + path, init).then(function (r) {
      if (r.status === 401) { location.replace('/crm/login'); throw new Error('signed out'); }
      return r.json().catch(function () { return { ok: false, error: 'Something went wrong.' }; });
    }).then(function (j) { if (!j.ok) throw new Error(j.error || 'Something went wrong.'); return j; });
  }
  function toast(msg, bad) {
    var t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 2600);
  }
  function fail(e) { toast(e && e.message ? e.message : 'Something went wrong.', true); }
  function formData(f) { var d = {}; [].forEach.call(f.elements, function (el) { if (!el.name) return; d[el.name] = el.type === 'checkbox' ? el.checked : el.value; }); return d; }
  function opts(list, cur, blank) {
    return (blank ? '<option value="">' + esc(blank) + '</option>' : '') + list.map(function (o) {
      var v = Array.isArray(o) ? o[0] : o, l = Array.isArray(o) ? o[1] : o;
      return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(l) + '</option>';
    }).join('');
  }
  function setTab(t) { [].forEach.call(document.querySelectorAll('[data-tab]'), function (a) { a.classList.toggle('on', a.getAttribute('data-tab') === t); }); }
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
      '<div class="row-side">' + (c.kind === 'lead' ? '<span class="pill st-' + esc(c.status) + '">' + esc(label(LEAD_ST, c.status)) + '</span>' : '<span class="pill cust">Customer</span>') + followTag(c.follow_up) + '</div></a>';
  }
  function jobRow(j) {
    return '<a class="row" href="#/job/' + j.id + '">' +
      '<div class="row-main"><b>' + esc(j.title) + '</b><span class="sub">' + esc([j.contact_name, j.service].filter(Boolean).join(' · ')) + '</span>' +
      (j.scheduled_for ? '<span class="sub">Scheduled ' + esc(nice(j.scheduled_for)) + '</span>' : '') + '</div>' +
      '<div class="row-side"><span class="pill js-' + esc(j.status) + '">' + esc(label(JOB_ST, j.status)) + '</span>' + (j.amount != null ? '<span class="amt">' + money(j.amount) + '</span>' : '') + followTag(j.follow_up) + '</div></a>';
  }
  function section(title, inner, empty) { return '<section class="card"><h2>' + title + '</h2>' + (inner || '<p class="muted">' + empty + '</p>') + '</section>'; }

  // ---------- screens ----------
  function home() {
    setTab('home');
    return api('dashboard?today=' + today()).then(function (d) {
      var follow = d.follow_contacts.map(contactRow).join('') + d.follow_jobs.map(jobRow).join('');
      view.innerHTML =
        '<div class="stats">' +
        '<a class="stat" href="#/leads"><b>' + d.counts.open_leads + '</b><span>Open leads</span></a>' +
        '<a class="stat" href="#/jobs/quote"><b>' + money(d.money.quoted) + '</b><span>' + d.money.quotes + ' open quotes</span></a>' +
        '<a class="stat" href="#/jobs/owed"><b>' + money(d.money.owed) + '</b><span>Owed on ' + d.money.owed_jobs + ' jobs</span></a>' +
        '<a class="stat" href="#/jobs/paid"><b>' + money(d.money.paid_month) + '</b><span>Paid this month</span></a></div>' +
        section('Follow up today', follow, 'Nothing due. You are caught up.') +
        section('New leads', d.new_leads.map(contactRow).join(''), 'No new leads right now. Requests from the website land here.') +
        section('Coming up', d.upcoming.map(jobRow).join(''), 'No jobs on the schedule yet.');
    });
  }

  function contacts(kind, status, q) {
    setTab(kind === 'customer' ? 'customers' : 'leads');
    var qs = 'contacts?kind=' + kind + (status ? '&status=' + status : '') + (q ? '&q=' + encodeURIComponent(q) : '');
    return api(qs).then(function (d) {
      var chips = kind === 'lead' ? '<div class="chips">' + [['', 'Open'], ['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['won', 'Won'], ['lost', 'Lost'], ['all', 'All']].map(function (s) {
        return '<a class="chip' + ((status || '') === s[0] ? ' on' : '') + '" href="#/leads' + (s[0] ? '/' + s[0] : '') + '">' + s[1] + '</a>';
      }).join('') + '</div>' : '';
      view.innerHTML = '<div class="bar"><h1>' + (kind === 'lead' ? 'Leads' : 'Customers') + '</h1><a class="btn solid sm" href="#/new/' + kind + '">+ New ' + (kind === 'lead' ? 'lead' : 'customer') + '</a></div>' +
        '<form class="search"><input type="search" name="q" placeholder="Search name, phone, email, address" value="' + esc(q || '') + '"></form>' + chips +
        '<section class="card list">' + (d.contacts.map(contactRow).join('') || '<p class="muted">Nobody here yet.</p>') + '</section>';
      view.querySelector('.search').addEventListener('submit', function (e) {
        e.preventDefault(); var v = e.target.q.value.trim();
        contacts(kind, status, v).catch(fail);
      });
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
      '<div class="two"><label>Service<select name="service">' + opts(SERVICES, c.service, 'Pick one') + '</select></label>' +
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
    setTab(kind === 'customer' ? 'customers' : 'leads');
    view.innerHTML = '<div class="bar"><h1>New ' + (kind === 'customer' ? 'customer' : 'lead') + '</h1></div>' + contactForm(null, kind);
    var f = document.getElementById('cform');
    f.querySelector('[name=follow_up]').value = today();
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      api('contacts', { method: 'POST', body: formData(f) }).then(function (j) { toast('Saved'); location.hash = '#/contact/' + j.id; }).catch(fail);
    });
    return Promise.resolve();
  }

  function newMenu() {
    setTab('');
    view.innerHTML = '<div class="bar"><h1>Add</h1></div><section class="card menu">' +
      '<a class="btn solid wide" href="#/new/lead">New lead</a><a class="btn wide" href="#/new/customer">New customer</a>' +
      '<p class="muted">To add a job or quote, open the customer or lead first, then tap New job or quote.</p></section>';
    return Promise.resolve();
  }

  function contact(id, editing) {
    return api('contacts/' + id).then(function (d) {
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
      if (c.phone) acts += '<a class="btn solid" href="tel:' + esc(tel(c.phone)) + '">Call</a><a class="btn" href="sms:' + esc(tel(c.phone)) + '">Text</a>';
      if (c.email) acts += '<a class="btn" href="mailto:' + esc(c.email) + '">Email</a>';
      if (c.address) acts += '<a class="btn" target="_blank" rel="noopener" href="https://maps.google.com/?q=' + encodeURIComponent(c.address) + '">Map</a>';
      var statusChips = c.kind === 'lead' ? '<div class="chips st">' + LEAD_ST.map(function (s) {
        return '<button class="chip' + (c.status === s[0] ? ' on' : '') + '" data-st="' + s[0] + '">' + s[1] + '</button>';
      }).join('') + '</div>' : '';
      view.innerHTML =
        '<div class="bar"><h1>' + (c.urgent ? '<span class="urgent">URGENT</span> ' : '') + esc(c.name) + '</h1><a class="btn sm" href="#/contact/' + c.id + '/edit">Edit</a></div>' +
        '<section class="card">' +
        '<p class="kv">' + (c.kind === 'lead' ? '<span class="pill st-' + esc(c.status) + '">' + esc(label(LEAD_ST, c.status)) + ' lead</span>' : '<span class="pill cust">Customer</span>') +
        (c.service ? ' <span class="pill">' + esc(c.service) + '</span>' : '') + (c.source ? ' <span class="muted small">from ' + esc(c.source) + '</span>' : '') + '</p>' +
        (c.company ? '<p><b>' + esc(c.company) + '</b></p>' : '') +
        (c.phone ? '<p>' + esc(c.phone) + '</p>' : '') + (c.email ? '<p>' + esc(c.email) + '</p>' : '') + (c.address ? '<p>' + esc(c.address) + '</p>' : '') +
        (c.details ? '<p class="details">' + esc(c.details) + '</p>' : '') +
        (acts ? '<div class="acts">' + acts + '</div>' : '') + statusChips +
        (c.kind === 'lead' ? '<button class="btn wide" id="mkcust">Make them a customer</button>' : '') + '</section>' +
        '<section class="card"><h2>Follow up</h2><div class="follow"><input type="date" id="fu" value="' + esc(c.follow_up) + '">' +
        '<button class="chip" data-fu="1">Tomorrow</button><button class="chip" data-fu="3">3 days</button><button class="chip" data-fu="7">1 week</button><button class="chip" data-fu="">Clear</button></div>' +
        (c.follow_up ? '<p>' + followTag(c.follow_up) + '</p>' : '<p class="muted small">No follow-up set.</p>') + '</section>' +
        '<section class="card"><div class="bar"><h2>Jobs and quotes</h2><a class="btn solid sm" href="#/newjob/' + c.id + '">+ New job or quote</a></div>' +
        (d.jobs.map(jobRow).join('') || '<p class="muted">No jobs yet.</p>') + '</section>' +
        '<section class="card"><h2>Notes</h2><form id="nform" class="note-form"><textarea name="body" rows="3" maxlength="4000" placeholder="Add a note: what was said, what was promised..." required></textarea><button class="btn solid" type="submit">Add note</button></form>' +
        '<div class="notes">' + (d.notes.map(function (n) {
          return '<div class="note"><div class="note-h"><span>' + esc(when(n.created_at)) + (n.author ? ' · ' + esc(n.author) : '') + (n.job_title ? ' · ' + esc(n.job_title) : '') + '</span><button class="x" data-del="' + n.id + '" aria-label="Delete note">×</button></div><p>' + esc(n.body) + '</p></div>';
        }).join('') || '<p class="muted">No notes yet.</p>') + '</div></section>' +
        '<p class="muted small pad">Added ' + esc(when(c.created_at)) + '</p>';

      function put(body, msg) { return api('contacts/' + c.id, { method: 'PUT', body: body }).then(function () { toast(msg || 'Saved'); return contact(c.id); }).catch(fail); }
      [].forEach.call(view.querySelectorAll('[data-st]'), function (b) { b.addEventListener('click', function () { put({ status: b.getAttribute('data-st') }); }); });
      var mk = document.getElementById('mkcust'); if (mk) mk.addEventListener('click', function () { put({ kind: 'customer', status: 'won' }, 'Now a customer'); });
      document.getElementById('fu').addEventListener('change', function (e) { put({ follow_up: e.target.value }, 'Follow-up set'); });
      [].forEach.call(view.querySelectorAll('[data-fu]'), function (b) { b.addEventListener('click', function () { var n = b.getAttribute('data-fu'); put({ follow_up: n === '' ? '' : today(+n) }, n === '' ? 'Follow-up cleared' : 'Follow-up set'); }); });
      var nf = document.getElementById('nform');
      nf.addEventListener('submit', function (e) {
        e.preventDefault();
        api('contacts/' + c.id + '/notes', { method: 'POST', body: { body: nf.body.value } }).then(function () { toast('Note added'); return contact(c.id); }).catch(fail);
      });
      [].forEach.call(view.querySelectorAll('[data-del]'), function (b) {
        b.addEventListener('click', function () { if (!confirm('Delete this note?')) return; api('notes/' + b.getAttribute('data-del'), { method: 'DELETE' }).then(function () { return contact(c.id); }).catch(fail); });
      });
    });
  }

  function jobForm(j) {
    return '<form class="card form" id="jform">' +
      '<label>Job title<input name="title" required maxlength="160" placeholder="Replace starter on F-150" value="' + esc(j.title) + '"></label>' +
      '<div class="two"><label>Status<select name="status">' + opts(JOB_ST, j.status || 'quote') + '</select></label>' +
      '<label>Amount ($)<input name="amount" inputmode="decimal" maxlength="14" value="' + esc(j.amount == null ? '' : j.amount) + '"></label></div>' +
      '<div class="two"><label>Service<select name="service">' + opts(SERVICES, j.service, 'Pick one') + '</select></label>' +
      '<label>Scheduled for<input name="scheduled_for" type="date" value="' + esc(j.scheduled_for) + '"></label></div>' +
      '<label>Follow up on<input name="follow_up" type="date" value="' + esc(j.follow_up) + '"></label>' +
      '<label>Details (parts, scope, what was agreed)<textarea name="details" rows="4" maxlength="4000">' + esc(j.details) + '</textarea></label>' +
      '<button class="btn solid wide" type="submit">' + (j.id ? 'Save changes' : 'Save job') + '</button></form>';
  }

  function newJob(cid) {
    return api('contacts/' + cid).then(function (d) {
      setTab('jobs');
      view.innerHTML = '<div class="bar"><h1>New job for ' + esc(d.contact.name) + '</h1><a class="btn sm" href="#/contact/' + cid + '">Cancel</a></div>' + jobForm({ service: d.contact.service });
      var f = document.getElementById('jform');
      f.addEventListener('submit', function (e) {
        e.preventDefault(); var b = formData(f); b.contact_id = cid;
        api('jobs', { method: 'POST', body: b }).then(function (j) { toast('Job saved'); location.hash = '#/job/' + j.id; }).catch(fail);
      });
    });
  }

  function job(id, editing) {
    return api('jobs/' + id).then(function (d) {
      var j = d.job; setTab('jobs');
      if (editing) {
        view.innerHTML = '<div class="bar"><h1>Edit job</h1><a class="btn sm" href="#/job/' + j.id + '">Cancel</a></div>' + jobForm(j) +
          '<section class="card"><button class="btn danger wide" id="del">Delete this job</button></section>';
        var f = document.getElementById('jform');
        f.addEventListener('submit', function (e) {
          e.preventDefault();
          api('jobs/' + j.id, { method: 'PUT', body: formData(f) }).then(function () { toast('Saved'); location.hash = '#/job/' + j.id; }).catch(fail);
        });
        document.getElementById('del').addEventListener('click', function () {
          if (!confirm('Delete this job? Its notes stay on the customer.')) return;
          api('jobs/' + j.id, { method: 'DELETE' }).then(function () { toast('Deleted'); location.hash = '#/contact/' + j.contact_id; }).catch(fail);
        });
        return;
      }
      view.innerHTML = '<div class="bar"><h1>' + esc(j.title) + '</h1><a class="btn sm" href="#/job/' + j.id + '/edit">Edit</a></div>' +
        '<section class="card"><p><a href="#/contact/' + j.contact_id + '"><b>' + esc(j.contact_name) + '</b></a>' + (j.contact_phone ? ' · <a href="tel:' + esc(tel(j.contact_phone)) + '">' + esc(j.contact_phone) + '</a>' : '') + '</p>' +
        '<p class="kv"><span class="pill js-' + esc(j.status) + '">' + esc(label(JOB_ST, j.status)) + '</span>' + (j.service ? ' <span class="pill">' + esc(j.service) + '</span>' : '') + (j.amount != null ? ' <span class="amt big">' + money(j.amount) + '</span>' : '') + '</p>' +
        (j.scheduled_for ? '<p>Scheduled: <b>' + esc(nice(j.scheduled_for)) + '</b></p>' : '') + (j.follow_up ? '<p>' + followTag(j.follow_up) + '</p>' : '') +
        (j.details ? '<p class="details">' + esc(j.details) + '</p>' : '') +
        '<h2>Move it along</h2><div class="chips st">' + JOB_ST.map(function (s) { return '<button class="chip' + (j.status === s[0] ? ' on' : '') + '" data-js="' + s[0] + '">' + s[1] + '</button>'; }).join('') + '</div></section>' +
        '<section class="card"><h2>Job notes</h2><form id="nform" class="note-form"><textarea name="body" rows="3" maxlength="4000" required placeholder="Parts ordered, time on site, what is left..."></textarea><button class="btn solid" type="submit">Add note</button></form>' +
        '<div class="notes">' + (d.notes.map(function (n) { return '<div class="note"><div class="note-h"><span>' + esc(when(n.created_at)) + (n.author ? ' · ' + esc(n.author) : '') + '</span></div><p>' + esc(n.body) + '</p></div>'; }).join('') || '<p class="muted">No notes yet.</p>') + '</div></section>';
      [].forEach.call(view.querySelectorAll('[data-js]'), function (b) {
        b.addEventListener('click', function () { api('jobs/' + j.id, { method: 'PUT', body: { status: b.getAttribute('data-js') } }).then(function () { toast('Updated'); return job(j.id); }).catch(fail); });
      });
      var nf = document.getElementById('nform');
      nf.addEventListener('submit', function (e) {
        e.preventDefault();
        api('contacts/' + j.contact_id + '/notes', { method: 'POST', body: { body: nf.body.value, job_id: j.id } }).then(function () { toast('Note added'); return job(j.id); }).catch(fail);
      });
    });
  }

  function jobs(status) {
    setTab('jobs');
    status = status || 'open';
    return api('jobs?status=' + status).then(function (d) {
      var total = d.jobs.reduce(function (s, j) { return s + (Number(j.amount) || 0); }, 0);
      view.innerHTML = '<div class="bar"><h1>Jobs and quotes</h1></div><div class="chips">' +
        [['open', 'Open'], ['quote', 'Quotes'], ['scheduled', 'Scheduled'], ['in_progress', 'In progress'], ['owed', 'Owed'], ['paid', 'Paid'], ['lost', 'Lost'], ['all', 'All']].map(function (s) {
          return '<a class="chip' + (status === s[0] ? ' on' : '') + '" href="#/jobs/' + s[0] + '">' + s[1] + '</a>';
        }).join('') + '</div>' +
        (d.jobs.length ? '<p class="muted pad">' + d.jobs.length + ' jobs · ' + money(total) + '</p>' : '') +
        '<section class="card list">' + (d.jobs.map(jobRow).join('') || '<p class="muted">No jobs here. Open a lead or customer and tap New job or quote.</p>') + '</section>';
    });
  }

  function settings() {
    setTab('settings');
    return Promise.all([api('me'), api('users')]).then(function (r) {
      var me = r[0].user, us = r[1];
      view.innerHTML = '<div class="bar"><h1>Settings</h1></div>' +
        '<section class="card"><p>Signed in as <b>' + esc(me.name) + '</b> (' + esc(me.username) + ')</p><button class="btn wide" id="out">Sign out</button></section>' +
        '<section class="card"><h2>Download your contacts</h2><p class="muted">A spreadsheet file of every lead and customer.</p><a class="btn wide" href="/crm/api/export">Download CSV</a></section>' +
        '<section class="card"><h2>Change password</h2><form id="pw" class="form"><label>Current password<input type="password" name="current" required autocomplete="current-password"></label><label>New password (10 characters or more)<input type="password" name="password" minlength="10" required autocomplete="new-password"></label><button class="btn solid wide" type="submit">Change password</button></form></section>' +
        '<section class="card"><h2>People who can sign in</h2>' + us.users.map(function (u) {
          return '<div class="row"><div class="row-main"><b>' + esc(u.name) + '</b><span class="sub">' + esc(u.username) + '</span></div>' + (u.id === us.me ? '<span class="muted small">You</span>' : '<button class="btn sm danger" data-rm="' + u.id + '">Remove</button>') + '</div>';
        }).join('') +
        '<form id="adduser" class="form"><h3>Add a person</h3><label>Name<input name="name" required maxlength="60"></label><label>Username<input name="username" required maxlength="40" autocapitalize="none" autocomplete="off"></label><label>Password for them (10 characters or more)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label><button class="btn wide" type="submit">Add person</button></form></section>';
      document.getElementById('out').addEventListener('click', function () { api('logout', { method: 'POST' }).then(function () { location.replace('/crm/login'); }).catch(fail); });
      var pw = document.getElementById('pw');
      pw.addEventListener('submit', function (e) { e.preventDefault(); api('password', { method: 'POST', body: formData(pw) }).then(function () { toast('Password changed'); pw.reset(); }).catch(fail); });
      var au = document.getElementById('adduser');
      au.addEventListener('submit', function (e) { e.preventDefault(); api('users', { method: 'POST', body: formData(au) }).then(function () { toast('Added'); return settings(); }).catch(fail); });
      [].forEach.call(view.querySelectorAll('[data-rm]'), function (b) {
        b.addEventListener('click', function () { if (!confirm('Remove this person? They will be signed out.')) return; api('users/' + b.getAttribute('data-rm'), { method: 'DELETE' }).then(function () { return settings(); }).catch(fail); });
      });
    });
  }

  // ---------- router ----------
  function route() {
    var h = (location.hash || '#/').slice(2).split('/');
    var p;
    window.scrollTo(0, 0);
    switch (h[0]) {
      case '': p = home(); break;
      case 'leads': p = contacts('lead', h[1] || ''); break;
      case 'customers': p = contacts('customer', ''); break;
      case 'contact': p = contact(h[1], h[2] === 'edit'); break;
      case 'new': p = h[1] ? newContact(h[1] === 'customer' ? 'customer' : 'lead') : newMenu(); break;
      case 'newjob': p = newJob(h[1]); break;
      case 'job': p = job(h[1], h[2] === 'edit'); break;
      case 'jobs': p = jobs(h[1]); break;
      case 'settings': p = settings(); break;
      default: p = home();
    }
    Promise.resolve(p).catch(function (e) { if (e && e.message === 'signed out') return; view.innerHTML = '<section class="card"><p>' + esc(e && e.message ? e.message : 'Something went wrong.') + '</p><a class="btn" href="#/">Back to home</a></section>'; });
  }
  window.addEventListener('hashchange', route);
  route();
})();
