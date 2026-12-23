  // ---------- AI quotes: photos + prints + description -> takeoff, bid, supplier links; price book; job budget ----------
  // (crm-lib/build.py puts this file inside app.js, so it shares app.js helpers: api, esc, money, toast, fail, opts, setTab, view.)
  (function () {
    if (document.getElementById('est-css')) return;
    var st = document.createElement('style'); st.id = 'est-css';
    st.textContent =
      '.etbl{width:100%;border-collapse:collapse;font-size:.92rem}.etbl th{text-align:left;font-weight:600;font-size:.78rem;color:#5B6066;padding:.3rem .25rem;border-bottom:1px solid #dde3e6}' +
      '.etbl td{padding:.3rem .25rem;border-bottom:1px solid #eef1f2;vertical-align:top}.etbl input,.etbl select{width:100%;min-width:0;padding:.35rem .4rem;font-size:.9rem}' +
      '.etbl .n{width:4.6rem}.etbl .u{width:4rem}.etbl .tot{white-space:nowrap;text-align:right;font-weight:600}.etbl .x{background:none;border:0;color:#a33;font-size:1.1rem;cursor:pointer}' +
      '.eleft{display:flex;flex-wrap:wrap;gap:.3rem;margin-top:.25rem}.eleft a{font-size:.75rem;padding:.12rem .45rem;border:1px solid #9FD3DC;border-radius:999px;text-decoration:none;color:#0A5C6B;background:#f2fafb}' +
      '.eleft a.pick{background:#0A5C6B;color:#fff;border-color:#0A5C6B}.esrc{font-size:.7rem;color:#5B6066}.esrc.book{color:#0A5C6B;font-weight:600}' +
      '.ewrap{overflow-x:auto}.ebid{font-size:2rem;font-weight:700;color:#0A5C6B}.efiles{display:flex;flex-wrap:wrap;gap:.5rem}.efiles .ef{position:relative;width:88px}' +
      '.efiles img{width:88px;height:88px;object-fit:cover;border-radius:8px;border:1px solid #dde3e6}.efiles .pdf{width:88px;height:88px;border-radius:8px;border:1px solid #dde3e6;display:flex;align-items:center;justify-content:center;font-size:.75rem;text-align:center;padding:.3rem;background:#f5f7f8}' +
      '.efiles .ef button{position:absolute;top:-6px;right:-6px;width:22px;height:22px;border-radius:50%;border:0;background:#5B6066;color:#fff;cursor:pointer;line-height:22px;padding:0}' +
      '.esets{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:.5rem}.ebar{height:10px;border-radius:5px;background:#eef1f2;overflow:hidden;margin:.2rem 0 .6rem}.ebar i{display:block;height:100%;background:#9FD3DC}.ebar i.over{background:#c0392b}' +
      '.ebrow{display:flex;justify-content:space-between;font-size:.9rem}.ewait{padding:1.2rem;text-align:center}.ewait .spin{width:34px;height:34px;border:4px solid #9FD3DC;border-top-color:#0A5C6B;border-radius:50%;margin:0 auto .7rem;animation:espin 1s linear infinite}@keyframes espin{to{transform:rotate(360deg)}}';
    document.head.appendChild(st);
  })();
  var SUP = ['Home Depot', "Lowe's", 'Harbor Freight', 'Linde', 'Sunbelt', 'Home Depot rental', 'Zoro', 'Other'];
  function supUrl(s, q) {
    q = String(q || '').trim(); var e = encodeURIComponent(q);
    if (s === 'Home Depot') return 'https://www.homedepot.com/s/' + e;
    if (s === "Lowe's") return 'https://www.lowes.com/search?searchTerm=' + e;
    if (s === 'Harbor Freight') return 'https://www.harborfreight.com/search?q=' + e;
    if (s === 'Linde') return 'https://www.google.com/search?q=' + encodeURIComponent('Linde Gas & Equipment ' + q);
    if (s === 'Sunbelt') return 'https://www.google.com/search?q=' + encodeURIComponent('site:sunbeltrentals.com ' + q);
    if (s === 'Zoro') return 'https://www.google.com/search?q=' + encodeURIComponent('site:zoro.com ' + q);
    if (s === 'Home Depot rental') return 'https://www.google.com/search?q=' + encodeURIComponent('site:homedepot.com tool rental ' + q);
    return 'https://www.google.com/search?q=' + e;
  }
  function supLinks(kind, it) {
    var list = kind === 'rental' ? ['Sunbelt', 'Home Depot rental'] : ['Home Depot', "Lowe's"];
    if (list.indexOf(it.supplier) < 0 && it.supplier !== 'Other') list.push(it.supplier);
    if (kind !== 'rental' && list.indexOf('Harbor Freight') < 0 && /tool|disc|grind|abrasive|tarp|glove|brush|blade|clamp/i.test(it.desc)) list.push('Harbor Freight');
    return '<div class="eleft">' + list.map(function (s) { return '<a target="_blank" rel="noopener" class="' + (s === it.supplier ? 'pick' : '') + '" href="' + esc(supUrl(s, it.search || it.desc)) + '">' + esc(s === 'Home Depot rental' ? 'HD rental' : s) + '</a>'; }).join('') + '</div>';
  }
  function srcTag(src, w) {
    if (src === 'book') return '<span class="esrc book">Your saved ' + w + '</span>';
    if (src === 'you') return '<span class="esrc">Your ' + w + '</span>';
    if (src === 'starter') return '<span class="esrc">Starter ' + w + ' from My prices, check it</span>';
    return '<span class="esrc">AI estimate, check it</span>';
  }
  function num(v) { var n = parseFloat(String(v == null ? '' : v).replace(/[$,%\s]/g, '')); return isFinite(n) ? n : 0; }
  function r2(n) { return Math.round(n * 100) / 100; }
  function estTotals(res, s) {
    var mat = r2(res.materials.reduce(function (a, m) { return a + num(m.qty) * num(m.cost); }, 0));
    var rent = r2(res.rentals.reduce(function (a, m) { return a + num(m.qty) * num(m.days) * num(m.rate); }, 0));
    var hours = r2(res.labor.reduce(function (a, m) { return a + num(m.hours) * Math.max(1, num(m.crew)); }, 0));
    var lab = r2(hours * num(s.labor_cost)), base = mat + rent + lab, cont = r2(base * num(s.contingency_pct) / 100), cost = r2(base + cont);
    var mp = Math.min(90, Math.max(0, num(s.margin_pct))), bid = Math.ceil(cost / (1 - mp / 100) / 5) * 5;
    return { materials: mat, rentals: rent, hours: hours, labor: lab, contingency: cont, cost: cost, bid: bid, profit: r2(bid - cost) };
  }
  // Images: keep prints readable (up to 2000px), and under the upload limit.
  function shrinkFor(file, max) {
    return new Promise(function (resolve, reject) {
      var rd = new FileReader();
      rd.onerror = function () { reject(new Error('That photo could not be read.')); };
      rd.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('That photo could not be read.')); };
        img.onload = function () {
          var q = 0.82, size = max, out;
          for (var t = 0; t < 5; t++) {
            var k = Math.min(1, size / Math.max(img.width, img.height));
            var cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
            cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
            out = cv.toDataURL('image/jpeg', q);
            if (out.length < 1200000) break;
            q -= 0.1; size = Math.round(size * 0.85);
          }
          resolve(out);
        };
        img.src = rd.result;
      };
      rd.readAsDataURL(file);
    });
  }
  function uploadFiles(eid, files, note) {
    var list = [].slice.call(files || []), i = 0;
    function next() {
      if (i >= list.length) return Promise.resolve();
      var f = list[i++]; if (note) note('Uploading ' + i + ' of ' + list.length + '...');
      var p;
      if (/pdf$/i.test(f.type) || /\.pdf$/i.test(f.name)) {
        p = fetch('/crm/api/estimates/' + eid + '/files', { method: 'POST', credentials: 'same-origin', headers: { 'X-CRM': '1', 'Content-Type': 'application/pdf', 'X-File-Name': String(f.name || 'print.pdf').replace(/[^\x20-\x7e]/g, '').slice(0, 120) }, body: f })
          .then(function (r) { return r.json().catch(function () { return { ok: false, error: 'Upload failed.' }; }); })
          .then(function (j) { if (!j.ok) throw new Error((f.name ? f.name + ': ' : '') + (j.error || 'Upload failed.')); });
      } else if (/^image\//.test(f.type)) {
        p = shrinkFor(f, 1800).then(function (data) { return api('estimates/' + eid + '/files', { method: 'POST', body: { name: f.name, data: data } }); });
      } else p = Promise.reject(new Error((f.name || 'That file') + ' is not a photo or PDF.'));
      return p.catch(function (e) { toast(e.message, true, 5000); }).then(next);
    }
    return next();
  }
  function waitBox(msg) { return '<section class="card ewait"><div class="spin"></div><p><b id="ewmsg">' + esc(msg) + '</b></p><p class="muted small">The AI is reading the photos and prints and pricing the job. This can take up to a minute.</p></section>'; }
  function runEstimate(eid) {
    view.innerHTML = waitBox('Writing the estimate...');
    return api('estimates/' + eid + '/run', { method: 'POST', body: {} }).then(function () { toast('Estimate ready'); location.hash = '#/estimate/' + eid; route(); })
      .catch(function (e) { fail(e); location.hash = '#/estimate/' + eid; route(); });
  }

  function estimates() {
    setTab('estimates');
    return api('estimates').then(function (d) {
      view.innerHTML = '<div class="bar"><h1>AI quotes</h1><div class="acts"><a class="btn sm" href="#/pricebook">My prices</a><a class="btn solid sm" href="#/newestimate">+ New AI quote</a></div></div>' +
        '<section class="card"><p class="small">Upload photos, prints or a spec sheet and say what the job is. The AI writes the materials list, rentals and labor hours, prices it, and adds your margin. You check it, then make the quote in one tap.</p></section>' +
        '<section class="card list">' + (d.estimates.map(function (e) {
          var who = e.contact_company && e.contact_company !== e.contact_name ? e.contact_company : e.contact_name;
          return '<a class="row" href="#/estimate/' + e.id + '"><div class="row-main"><b>' + esc(e.title) + '</b><span class="sub">' + esc([who || 'No client yet', e.trade, when(e.created_at)].filter(Boolean).join(' · ')) + '</span></div><div class="row-side">' + bizTag(e.business) +
            (e.quote_number ? '<span class="pill q-' + esc(e.quote_status || 'draft') + '">' + esc(e.quote_number) + '</span>' : '<span class="pill">' + (e.status === 'draft' ? 'Not priced' : 'Priced') + '</span>') + (e.bid ? '<span class="amt">' + money(e.bid) + '</span>' : '') + '</div></a>';
        }).join('') || '<p class="muted">No AI quotes yet.</p>') + '</section>';
    });
  }

  function newEstimate(c, jj) {
    setTab('estimates');
    var cid = /^c(\d+)$/.exec(c || ''), jid = /^j(\d+)$/.exec(jj || '');
    cid = cid ? cid[1] : ''; jid = jid ? jid[1] : '';
    return Promise.all([api('clients').catch(function () { return { clients: [] }; }), trades(), jid ? api('jobs/' + jid).catch(function () { return null; }) : null]).then(function (x) {
      var clients = x[0].clients || [], j = x[2] && x[2].job;
      view.innerHTML = '<div class="bar"><h1>New AI quote</h1><a class="btn sm" href="#/estimates">Cancel</a></div>' +
        '<form id="nef" class="card form">' +
        '<label>What is the job<input name="title" maxlength="160" required placeholder="Like: Replace conveyor drive and guards, line 2" value="' + esc(j ? j.title : '') + '"></label>' +
        '<label>Client<select name="contact_id">' + opts(clients.map(function (k) { return [String(k.id), k.name + (k.company && k.company !== k.name ? ' (' + k.company + ')' : '')]; }), String(cid || (j && j.contact_id) || ''), 'Pick later') + '</select></label>' +
        tradeField(j ? j.service : '') + bizField(j ? j.business : '', j ? j.service : '') +
        '<label>Job location<input name="location" maxlength="200" placeholder="Address or city" value="' + esc(j ? (j.location || j.contact_address || '') : '') + '"></label>' +
        '<label>Describe the work<textarea name="description" rows="6" maxlength="6000" placeholder="What needs doing, sizes, materials you want, access, deadlines. Talk into the mic if that is easier.">' + esc(j && j.details ? j.details : '') + '</textarea></label>' +
        '<label>Photos, prints or spec sheets (PDF)<input type="file" id="nefiles" multiple accept="image/*,application/pdf,.pdf"></label>' +
        '<p class="muted small">Up to 8 files. Clear, straight-on photos of prints read best. A scanned PDF has no text, so take photos of its pages instead.</p>' +
        '<button class="btn solid wide" type="submit">Write the estimate</button></form>';
      hookBizAuto(document.getElementById('nef'));
      var f = document.getElementById('nef');
      f.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var b = formData(f); if (jid) b.job_id = jid;
        var files = document.getElementById('nefiles').files;
        if (!b.description.trim() && !files.length) { toast('Add a description or at least one photo or print.', true); return; }
        f.querySelector('button[type=submit]').disabled = true;
        api('estimates', { method: 'POST', body: b }).then(function (r) {
          view.innerHTML = waitBox('Uploading...');
          return uploadFiles(r.id, files, function (t) { var m = document.getElementById('ewmsg'); if (m) m.textContent = t; }).then(function () { return runEstimate(r.id); });
        }).catch(function (e) { f.querySelector('button[type=submit]').disabled = false; fail(e); });
      });
    });
  }

  function estimate(id) {
    setTab('estimates');
    return Promise.all([api('estimates/' + id), api('clients').catch(function () { return { clients: [] }; })]).then(function (x) {
      var d = x[0], e = d.estimate, clients = x[1].clients || [], s = e.settings, res = e.result;
      var locked = !!e.quote_id && ['sent', 'approved'].indexOf(e.quote_status) >= 0;
      var dis = locked ? ' disabled' : '';
      function matRow(m, i) {
        return '<tr data-i="' + i + '"><td><input class="mdesc" value="' + esc(m.desc) + '" maxlength="160"' + dis + '>' + supLinks('material', m) + srcTag(m.src, 'price') + '</td>' +
          '<td class="n"><input class="mqty" inputmode="decimal" value="' + esc(m.qty) + '"' + dis + '></td><td class="u"><input class="munit" value="' + esc(m.unit) + '" maxlength="16"' + dis + '></td>' +
          '<td class="n"><input class="mcost" inputmode="decimal" value="' + esc(m.cost) + '"' + dis + '></td><td><select class="msup"' + dis + '>' + opts(SUP, m.supplier) + '</select></td>' +
          '<td class="tot">' + money(num(m.qty) * num(m.cost)) + (locked ? '' : '<br><button type="button" class="btn sm" data-save="m' + i + '">Save price</button><button type="button" class="x" data-rm="m' + i + '" aria-label="Remove">×</button>') + '</td></tr>';
      }
      function rentRow(m, i) {
        return '<tr data-i="' + i + '"><td><input class="rdesc" value="' + esc(m.desc) + '" maxlength="160"' + dis + '>' + supLinks('rental', m) + srcTag(m.src, 'rate') + '</td>' +
          '<td class="n"><input class="rqty" inputmode="decimal" value="' + esc(m.qty) + '"' + dis + '></td><td class="n"><input class="rdays" inputmode="decimal" value="' + esc(m.days) + '"' + dis + '></td>' +
          '<td class="n"><input class="rrate" inputmode="decimal" value="' + esc(m.rate) + '"' + dis + '></td><td><select class="rsup"' + dis + '>' + opts(SUP, m.supplier) + '</select></td>' +
          '<td class="tot">' + money(num(m.qty) * num(m.days) * num(m.rate)) + (locked ? '' : '<br><button type="button" class="btn sm" data-save="r' + i + '">Save rate</button><button type="button" class="x" data-rm="r' + i + '" aria-label="Remove">×</button>') + '</td></tr>';
      }
      function labRow(m, i) {
        return '<tr data-i="' + i + '"><td><input class="ldesc" value="' + esc(m.desc) + '" maxlength="160"' + dis + '></td><td class="n"><input class="lhrs" inputmode="decimal" value="' + esc(m.hours) + '"' + dis + '></td>' +
          '<td class="n"><input class="lcrew" inputmode="numeric" value="' + esc(m.crew) + '"' + dis + '></td><td class="tot">' + (num(m.hours) * Math.max(1, num(m.crew))) + ' h' + (locked ? '' : '<button type="button" class="x" data-rm="l' + i + '" aria-label="Remove">×</button>') + '</td></tr>';
      }
      function totalsHtml(t) {
        return '<div class="facts"><div><span>Materials</span><b>' + money(t.materials) + '</b></div><div><span>Rentals</span><b>' + money(t.rentals) + '</b></div>' +
          '<div><span>Labor</span><b>' + money(t.labor) + '</b><small>' + t.hours + ' h × ' + money(num(s.labor_cost)) + '</small></div><div><span>Contingency</span><b>' + money(t.contingency) + '</b></div>' +
          '<div><span>Your cost</span><b>' + money(t.cost) + '</b></div><div><span>Profit</span><b>' + money(t.profit) + '</b><small>' + (t.bid ? Math.round(t.profit / t.bid * 100) : 0) + '% margin</small></div></div>' +
          '<p>Bid <span class="ebid">' + money(t.bid) + '</span></p>';
      }
      var who = e.contact_company && e.contact_company !== e.contact_name ? e.contact_company : e.contact_name;
      var priced = res.materials.length || res.labor.length || res.rentals.length;
      view.innerHTML = '<div id="estpage"><div class="bar"><h1>' + esc(e.title) + '</h1><a class="btn sm" href="#/estimates">All AI quotes</a></div>' +
        '<section class="card"><div class="facts"><div><span>Client</span>' + (e.contact_id ? '<a href="#/contact/' + e.contact_id + '"><b>' + esc(who) + '</b></a>' : '<select id="ecli">' + opts(clients.map(function (k) { return [String(k.id), k.name + (k.company && k.company !== k.name ? ' (' + k.company + ')' : '')]; }), '', 'Pick the client') + '</select>') + '</div>' +
        '<div><span>Trade</span><b>' + esc(e.trade || 'Not set') + '</b><small>' + esc(e.business || '') + '</small></div>' +
        '<div><span>Job</span>' + (e.job_id ? '<a href="#/job/' + e.job_id + '"><b>Open the job</b></a>' : '<b>Not booked yet</b>') + '</div>' +
        '<div><span>Quote</span>' + (e.quote_id ? '<a href="#/quote/' + e.quote_id + '"><b>' + esc(e.quote_number) + '</b></a><small>' + esc(label(Q_ST, e.quote_status)) + '</small>' : '<b>Not made yet</b>') + '</div></div>' +
        (e.description ? '<h2>What you asked for</h2><p class="details">' + esc(e.description) + '</p>' : '') +
        (e.location ? '<p class="small">' + esc(e.location) + '</p>' : '') + '</section>' +
        '<section class="card"><div class="bar"><h2>Photos and prints</h2>' + (locked ? '' : '<label class="btn sm">Add<input type="file" id="eadd" multiple accept="image/*,application/pdf,.pdf" hidden></label>') + '</div><div class="efiles">' +
        (d.files.map(function (f) { return '<div class="ef">' + (f.has_img ? '<a target="_blank" rel="noopener" href="/crm/api/estimates/file/' + f.id + '"><img src="/crm/api/estimates/file/' + f.id + '" alt="' + esc(f.name || 'photo') + '"></a>' : '<div class="pdf">' + esc(f.name || 'PDF') + '</div>') + (locked ? '' : '<button type="button" data-rmf="' + f.id + '" aria-label="Remove file">×</button>') + '</div>'; }).join('') || '<p class="muted small">No photos or prints.</p>') + '</div>' +
        (locked ? '' : '<button class="btn wide" id="erun">' + (priced ? 'Run the AI again (replaces the lines below)' : 'Write the estimate') + '</button>') + '</section>' +
        (e.ai_error && !priced ? '<section class="card"><p class="muted">' + esc(e.ai_error) + '</p></section>' : '') +
        (priced ? (
          (res.summary ? '<section class="card"><h2>Scope for the customer</h2><textarea id="esum" rows="4" maxlength="2000"' + dis + '>' + esc(res.summary) + '</textarea>' +
            (res.questions.length ? '<h2>Check before you send it</h2><ul>' + res.questions.map(function (q) { return '<li>' + esc(q) + '</li>'; }).join('') + '</ul>' : '') +
            (res.assumptions.length ? '<h2>What the AI assumed</h2><ul class="small">' + res.assumptions.map(function (q) { return '<li>' + esc(q) + '</li>'; }).join('') + '</ul>' : '') + '</section>' : '') +
          '<section class="card"><h2>Your numbers</h2><div class="esets">' +
          '<label>Labor cost per hour<input id="slab" inputmode="decimal" value="' + esc(s.labor_cost) + '"' + dis + '></label>' +
          '<label>Margin %<input id="smar" inputmode="decimal" value="' + esc(s.margin_pct) + '"' + dis + '></label>' +
          '<label>Contingency %<input id="scon" inputmode="decimal" value="' + esc(s.contingency_pct) + '"' + dis + '></label>' +
          '<label>Sales tax %<input id="stax" inputmode="decimal" value="' + esc(s.tax_rate) + '"' + dis + '></label>' +
          '<label>On the quote<select id="sshow"' + dis + '>' + opts([['grouped', 'Labor, materials, rentals'], ['detail', 'Every item']], s.show) + '</select></label></div>' +
          '<p class="muted small">Bid = your cost ÷ (1 − margin). Labor cost is what an hour of work costs you, not what you charge.</p><div id="etot">' + totalsHtml(e.totals) + '</div></section>' +
          '<section class="card"><h2>Materials</h2><div class="ewrap"><table class="etbl"><thead><tr><th>Item</th><th>Qty</th><th>Unit</th><th>Cost each</th><th>Buy at</th><th></th></tr></thead><tbody id="emat">' + res.materials.map(matRow).join('') + '</tbody></table></div>' +
          (locked ? '' : '<button class="btn sm" type="button" id="eaddm">+ Add material</button>') + '</section>' +
          '<section class="card"><h2>Equipment rentals</h2><div class="ewrap"><table class="etbl"><thead><tr><th>Equipment</th><th>Qty</th><th>Days</th><th>Per day</th><th>Rent from</th><th></th></tr></thead><tbody id="erent">' + res.rentals.map(rentRow).join('') + '</tbody></table></div>' +
          (res.rentals.length ? '' : '<p class="muted small">No rentals on this job.</p>') + (locked ? '' : '<button class="btn sm" type="button" id="eaddr">+ Add rental</button>') + '</section>' +
          '<section class="card"><h2>Labor</h2><div class="ewrap"><table class="etbl"><thead><tr><th>Task</th><th>Hours</th><th>Crew</th><th></th></tr></thead><tbody id="elab">' + res.labor.map(labRow).join('') + '</tbody></table></div>' +
          (locked ? '' : '<button class="btn sm" type="button" id="eaddl">+ Add task</button>') + '</section>' +
          '<section class="card"><h2>Shopping list</h2><div id="eshop"></div><p class="muted small">Links open a search for each item on the store\'s own site. Home Depot, Lowe\'s and Harbor Freight open their site search. Sunbelt and Linde open a Google search of their site. Prices are your saved prices or the AI\'s estimate, so check them in the store before you buy.</p></section>' +
          '<section class="card"><div class="acts">' + (locked ? '' : '<button class="btn" id="esave">Save changes</button>') +
          (e.quote_id ? '<a class="btn solid" href="#/quote/' + e.quote_id + '">Open quote ' + esc(e.quote_number) + '</a>' : '<button class="btn solid" id="equote">Make the quote</button>') +
          '<button class="btn" id="edel">Delete</button></div>' + (locked ? '<p class="muted small">The quote was sent, so this estimate is locked. It stays as the job budget.</p>' : '') + '</section>'
        ) : '<section class="card"><button class="btn" id="edel">Delete</button></section>') + '</div>';
      var pg = document.getElementById('estpage');

      // read the screen back into an object
      function readRes() {
        var out = { summary: (document.getElementById('esum') || {}).value || res.summary, assumptions: res.assumptions, questions: res.questions, trade: res.trade, materials: [], rentals: [], labor: [] };
        [].forEach.call(view.querySelectorAll('#emat tr'), function (tr) { var i = +tr.getAttribute('data-i'), o = res.materials[i] || {}; var it = { desc: tr.querySelector('.mdesc').value, qty: num(tr.querySelector('.mqty').value), unit: tr.querySelector('.munit').value, cost: num(tr.querySelector('.mcost').value), supplier: tr.querySelector('.msup').value, search: o.search, src: o.src }; if (o.cost !== it.cost || o.desc !== it.desc) { it.src = o.cost === it.cost && o.src !== 'ai' ? o.src : (o.cost !== it.cost ? 'you' : o.src); if (o.desc !== it.desc) it.search = it.desc; } out.materials.push(it); });
        [].forEach.call(view.querySelectorAll('#erent tr'), function (tr) { var i = +tr.getAttribute('data-i'), o = res.rentals[i] || {}; var it = { desc: tr.querySelector('.rdesc').value, qty: num(tr.querySelector('.rqty').value), days: num(tr.querySelector('.rdays').value), rate: num(tr.querySelector('.rrate').value), supplier: tr.querySelector('.rsup').value, search: o.search, src: o.src }; if (o.rate !== it.rate) it.src = 'you'; if (o.desc !== it.desc) it.search = it.desc; out.rentals.push(it); });
        [].forEach.call(view.querySelectorAll('#elab tr'), function (tr) { out.labor.push({ desc: tr.querySelector('.ldesc').value, hours: num(tr.querySelector('.lhrs').value), crew: Math.max(1, num(tr.querySelector('.lcrew').value)) }); });
        return out;
      }
      function readSet() { return { labor_cost: num(document.getElementById('slab').value), margin_pct: num(document.getElementById('smar').value), contingency_pct: num(document.getElementById('scon').value), tax_rate: num(document.getElementById('stax').value), show: document.getElementById('sshow').value }; }
      function shop() {
        var box = document.getElementById('eshop'); if (!box) return;
        var r = readRes(), by = {};
        r.materials.forEach(function (m) { (by[m.supplier] = by[m.supplier] || []).push({ k: 'm', m: m, t: m.qty * m.cost }); });
        r.rentals.forEach(function (m) { (by[m.supplier] = by[m.supplier] || []).push({ k: 'r', m: m, t: m.qty * m.days * m.rate }); });
        box.innerHTML = Object.keys(by).map(function (sname) {
          var sum = by[sname].reduce(function (a, x) { return a + x.t; }, 0);
          return '<h3>' + esc(sname) + ' <span class="muted small">' + money(r2(sum)) + '</span></h3>' + by[sname].map(function (x) {
            return '<div class="row"><div class="row-main"><a target="_blank" rel="noopener" href="' + esc(supUrl(sname, x.m.search || x.m.desc)) + '"><b>' + esc(x.m.desc) + '</b></a><span class="sub">' + (x.k === 'r' ? esc(x.m.qty + ' × ' + x.m.days + ' day' + (x.m.days === 1 ? '' : 's')) : esc(x.m.qty + ' ' + x.m.unit)) + '</span></div><div class="row-side"><span class="amt">' + money(r2(x.t)) + '</span></div></div>';
          }).join('');
        }).join('') || '<p class="muted small">Nothing to buy or rent.</p>';
      }
      function recalc() {
        var r = readRes(), s2 = readSet(), t = estTotals(r, s2);
        s = s2; document.getElementById('etot').innerHTML = totalsHtml(t);
        [].forEach.call(view.querySelectorAll('#emat tr'), function (tr, i) { var m = r.materials[i]; tr.querySelector('.tot').firstChild.nodeValue = money(r2(m.qty * m.cost)); });
        [].forEach.call(view.querySelectorAll('#erent tr'), function (tr, i) { var m = r.rentals[i]; tr.querySelector('.tot').firstChild.nodeValue = money(r2(m.qty * m.days * m.rate)); });
        [].forEach.call(view.querySelectorAll('#elab tr'), function (tr, i) { var m = r.labor[i]; tr.querySelector('.tot').firstChild.nodeValue = (m.hours * m.crew) + ' h'; });
        shop();
      }
      function save(silent) {
        var b = { result: readRes(), settings: readSet() };
        var cl = document.getElementById('ecli'); if (cl && cl.value) b.contact_id = cl.value;
        return api('estimates/' + e.id, { method: 'PUT', body: b }).then(function (x) { if (!silent) toast('Saved'); return x; });
      }
      function reload() { return save(true).then(function () { return estimate(e.id); }); }
      if (priced) {
        shop();
        pg.addEventListener('input', function (ev) { if (ev.target.closest('.etbl') || ev.target.closest('.esets')) recalc(); });
        pg.addEventListener('change', function (ev) { if (ev.target.closest('.etbl') || ev.target.closest('.esets')) recalc(); });
      }
      pg.addEventListener('click', function (ev) {
        var b = ev.target.closest('button'); if (!b) return;
        var rm = b.getAttribute('data-rm'), sv = b.getAttribute('data-save'), rf = b.getAttribute('data-rmf');
        if (rm) { var r = readRes(), k = rm[0], i = +rm.slice(1); (k === 'm' ? r.materials : k === 'r' ? r.rentals : r.labor).splice(i, 1); res = r; api('estimates/' + e.id, { method: 'PUT', body: { result: r, settings: readSet() } }).then(function () { return estimate(e.id); }).catch(fail); }
        if (sv) {
          var r2_ = readRes(), it = sv[0] === 'm' ? r2_.materials[+sv.slice(1)] : r2_.rentals[+sv.slice(1)];
          if (!it || !it.desc) return;
          var price = sv[0] === 'm' ? it.cost : it.rate;
          if (!price) { toast('Type the real price first, then save it.', true); return; }
          api('pricebook', { method: 'POST', body: { name: it.desc, cost: price, unit: it.unit || (sv[0] === 'r' ? 'day' : ''), supplier: it.supplier, kind: sv[0] === 'm' ? 'material' : 'rental' } }).then(function () { toast('Saved to My prices. Next estimates use it.'); }).catch(fail);
        }
        if (rf) { if (!confirm('Remove this file?')) return; api('estimates/' + e.id + '/files/' + rf, { method: 'DELETE' }).then(function () { return estimate(e.id); }).catch(fail); }
      });
      var add = function (key, blank) { var bt = document.getElementById(key); if (bt) bt.addEventListener('click', function () { var r = readRes(); blank(r); res = r; api('estimates/' + e.id, { method: 'PUT', body: { result: r, settings: readSet() } }).then(function () { return estimate(e.id); }).catch(fail); }); };
      add('eaddm', function (r) { r.materials.push({ desc: 'New item', qty: 1, unit: 'ea', cost: 0, supplier: 'Home Depot', src: 'you' }); });
      add('eaddr', function (r) { r.rentals.push({ desc: 'New rental', qty: 1, days: 1, rate: 0, supplier: 'Sunbelt', src: 'you' }); });
      add('eaddl', function (r) { r.labor.push({ desc: 'New task', hours: 1, crew: 1 }); });
      var ea = document.getElementById('eadd'); if (ea) ea.addEventListener('change', function () { var fl = ea.files; if (!fl.length) return; toast('Uploading...'); (priced ? save(true) : Promise.resolve()).then(function () { return uploadFiles(e.id, fl); }).then(function () { return estimate(e.id); }).catch(fail); });
      var er = document.getElementById('erun'); if (er) er.addEventListener('click', function () { if (priced && !confirm('Run the AI again? Your edits to the lines below will be replaced. Saved prices in My prices still apply.')) return; (priced ? save(true) : Promise.resolve()).then(function () { return runEstimate(e.id); }).catch(fail); });
      var es = document.getElementById('esave'); if (es) es.addEventListener('click', function () { save().then(function () { return estimate(e.id); }).catch(fail); });
      var eq = document.getElementById('equote'); if (eq) eq.addEventListener('click', function () {
        var cl = document.getElementById('ecli');
        if (!e.contact_id && !(cl && cl.value)) { toast('Pick the client first.', true); if (cl) cl.focus(); return; }
        eq.disabled = true;
        save(true).then(function () { return api('estimates/' + e.id + '/quote', { method: 'POST', body: {} }); }).then(function (r) { toast('Quote drafted. Check it and send it.'); location.hash = '#/quote/' + r.id; }).catch(function (x) { eq.disabled = false; fail(x); });
      });
      var ed = document.getElementById('edel'); if (ed) ed.addEventListener('click', function () { if (!confirm('Delete this AI quote and its photos? A quote you already made from it stays.')) return; api('estimates/' + e.id, { method: 'DELETE' }).then(function () { toast('Deleted'); location.hash = '#/estimates'; }).catch(fail); });
      var ec = document.getElementById('ecli'); if (ec) ec.addEventListener('change', function () { if (ec.value) api('estimates/' + e.id, { method: 'PUT', body: { contact_id: ec.value } }).then(function () { toast('Client set'); }).catch(fail); });
    });
  }

  function priceBook() {
    setTab('pricebook');
    return api('pricebook').then(function (d) {
      var row = function (p) { return '<div class="row"><div class="row-main"><b>' + esc(p.name) + (p.source === 'starter' ? ' <span class="tag later">Starter</span>' : '') + '</b><span class="sub">' + esc([p.kind === 'rental' ? 'Rental per day' : 'Material', p.supplier, p.unit, p.source === 'starter' ? p.note : 'updated ' + when(p.updated_at)].filter(Boolean).join(' · ')) + '</span></div><div class="row-side"><span class="amt">' + money(p.cost) + '</span><button class="btn sm" data-pdel="' + p.id + '">Remove</button></div></div>'; };
      view.innerHTML = '<div id="pbpage"><div class="bar"><h1>My prices</h1><a class="btn sm" href="#/estimates">AI quotes</a></div>' +
        '<section class="card"><p class="small">Your real costs for things you buy or rent often. Every new AI quote uses these first, in place of the AI\'s guess. Tap Save price on any line of an AI quote to add it here. Prices marked Starter came from store websites and a public Sunbelt price sheet so first quotes are not guesses; your own price replaces a starter price.</p>' +
        '<form id="pbf" class="form"><label>Item<input name="name" maxlength="160" required placeholder="Like: 2x4x8 pressure treated"></label>' +
        '<div class="esets"><label>Your cost<input name="cost" inputmode="decimal" required></label><label>Unit<input name="unit" maxlength="16" placeholder="ea, ft, lb, day"></label>' +
        '<label>Kind<select name="kind">' + opts([['material', 'Material'], ['rental', 'Rental (per day)']], 'material') + '</select></label><label>Supplier<select name="supplier">' + opts(SUP, 'Home Depot') + '</select></label></div>' +
        '<button class="btn solid" type="submit">Add price</button></form></section>' +
        '<section class="card list">' + (d.items.map(row).join('') || '<p class="muted">No saved prices yet.</p>') + '</section>' +
        '<section class="card"><button class="btn" id="pbst">Add any missing starter prices</button></section></div>';
      document.getElementById('pbst').addEventListener('click', function () { api('pricebook/starter', { method: 'POST', body: {} }).then(function (r) { toast(r.added ? 'Added ' + r.added + ' starter prices' : 'All starter prices are already here'); return priceBook(); }).catch(fail); });
      var f = document.getElementById('pbf');
      f.addEventListener('submit', function (ev) { ev.preventDefault(); api('pricebook', { method: 'POST', body: formData(f) }).then(function () { toast('Saved'); return priceBook(); }).catch(fail); });
      document.getElementById('pbpage').addEventListener('click', function (ev) { var b = ev.target.closest('[data-pdel]'); if (!b) return; api('pricebook/' + b.getAttribute('data-pdel'), { method: 'DELETE' }).then(function () { return priceBook(); }).catch(fail); });
    });
  }

  // Job page: budget from the AI quote vs what has been spent so far.
  function jobBudget(jobId, el) {
    if (!el) return;
    api('estimates/budget/' + jobId).then(function (d) {
      if (!el.isConnected) return;
      var b = d.estimate, a = d.actual;
      if (!b) { el.innerHTML = '<section class="card"><h2>Budget</h2><p class="muted small">No AI quote on this job yet, so there is no budget to track.</p><a class="btn sm" href="#/newestimate/c/j' + jobId + '">Make an AI quote</a></section>'; return; }
      var t = b.totals, lc = b.settings.labor_cost || 0;
      var line = function (name, plan, used, unit) {
        var pct = plan ? Math.round(used / plan * 100) : (used ? 100 : 0);
        return '<div class="ebrow"><span>' + name + '</span><span>' + (unit === 'h' ? used + ' h of ' + plan + ' h' : money(used) + ' of ' + money(plan)) + '</span></div><div class="ebar"><i class="' + (pct > 100 ? 'over' : '') + '" style="width:' + Math.min(100, pct) + '%"></i></div>';
      };
      var spent = a.materials + a.rentals + a.helper + a.other + a.hours * lc;
      var tax = b.settings.tax_rate || 0, price = d.price != null ? r2(d.price / (1 + tax / 100)) : t.bid;
      el.innerHTML = '<section class="card"><div class="bar"><h2>Budget vs actual</h2><a class="btn sm" href="#/estimate/' + b.id + '">Open AI quote</a></div>' +
        line('Materials and parts', t.materials, a.materials) + line('Equipment rental', t.rentals, a.rentals) + line('Labor hours', t.hours, a.hours, 'h') +
        (a.helper || a.other ? '<p class="small">Also spent: ' + (a.helper ? money(a.helper) + ' helper labor' : '') + (a.helper && a.other ? ', ' : '') + (a.other ? money(a.other) + ' other' : '') + '</p>' : '') +
        '<div class="facts"><div><span>Planned cost</span><b>' + money(t.cost) + '</b></div><div><span>Spent so far</span><b>' + money(r2(spent)) + '</b><small>labor at ' + money(lc) + '/h</small></div>' +
        '<div><span>Price before tax</span><b>' + money(price) + '</b></div><div><span>Profit if it ends now</span><b>' + money(r2(price - spent)) + '</b></div></div>' +
        '<p class="muted small">Spent comes from Parts and costs and the job timer on this page.</p></section>';
    }).catch(function () {});
  }
