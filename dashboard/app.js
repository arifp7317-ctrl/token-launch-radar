// Token Radar's dashboard. It reads window.RADAR (written beside dashboard/ by main.ts)
// and renders the ranked board, a filterable and sortable table, a per-protocol detail
// view with the model's own decomposition and the protocol's farm plan, a live-token
// comparison, and the model's validation. No network: every byte it shows is in data.js.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;

  var state = { q: '', category: 'all', chain: 'all', watchlistOnly: false, minTvl: 0, sort: 'rank', dir: 1, selected: null, view: 'board' };
  // The watchlist is the snapshot's own list: rows on it are the floor, the rest are early.
  var watchlistSet = {};
  (DATA.watchlist_slugs || []).forEach(function (s) { watchlistSet[s] = true; });

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(id) { return document.getElementById(id); }

  // The model, recomputed in the page from the fitted coefficients, so the page's
  // arithmetic and the board's numbers are visibly the same model.
  function recompute(row) {
    var m = DATA.model;
    var age = row.age_days === null || row.age_days === undefined ? m.median_age_days : row.age_days;
    var growth = row.change_7d === null || row.change_7d === undefined ? 0 : Math.min(120, Math.max(-60, row.change_7d)) / 100;
    var x = [1, Math.log(row.tvl_usd), growth, Math.log(age + 30), Math.log(row.chains.length + 1)];
    var logVal = 0;
    for (var i = 0; i < 5; i++) logVal += m.coefficients[i] * x[i];
    logVal += m.category_effects[row.category || 'Unknown'] || 0;
    return { logVal: logVal, implied: Math.max(1, Math.round(Math.exp(logVal))), terms: x };
  }

  // ---- header stats -------------------------------------------------------
  (function header() {
    var early = DATA.rows.filter(function (r) { return !watchlistSet[r.slug]; }).length;
    $('stats').innerHTML =
      '<div class="stat"><b>' + DATA.board_size + '</b><span>protocols ranked</span></div>' +
      '<div class="stat"><b>' + DATA.watchlist_size + '</b><span>watchlist covered</span></div>' +
      '<div class="stat"><b>' + early + '</b><span>early finds below the floor</span></div>' +
      '<div class="stat"><b>' + esc(DATA.as_of) + '</b><span>snapshot date</span></div>';
  })();

  // ---- tabs ---------------------------------------------------------------
  var tabs = document.querySelectorAll('.tab');
  function showView(view) {
    state.view = view;
    tabs.forEach(function (t) {
      var on = t.getAttribute('data-view') === view;
      t.classList.toggle('active', on);
      if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
    });
    ['board', 'live', 'model'].forEach(function (v) { $('view-' + v).hidden = v !== view; });
    if (view === 'model') renderModel();
    if (view === 'live') renderLive();
  }
  tabs.forEach(function (t) { t.addEventListener('click', function () { showView(t.getAttribute('data-view')); }); });

  // ---- controls -----------------------------------------------------------
  (function controls() {
    var cats = [];
    var chains = [];
    DATA.rows.forEach(function (r) {
      if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category);
      r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
    });
    cats.sort();
    chains.sort();
    var html = '<input type="search" id="q" placeholder="Search name or slug" aria-label="Search protocols">';
    html += '<label>Category <select id="cat"><option value="all">All categories</option>' +
      cats.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') + '</select></label>';
    html += '<label>Chain <select id="chain"><option value="all">All chains</option>' +
      chains.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('') + '</select></label>';
    html += '<label>Min TVL <select id="mintvl"><option value="0">Any</option><option value="100000000">$100M+</option><option value="500000000">$500M+</option><option value="1000000000">$1B+</option></select></label>';
    html += '<label><input type="checkbox" id="wlon"> Watchlist only</label>';
    $('controls').innerHTML = html;
    $('q').addEventListener('input', function (e) { state.q = e.target.value.toLowerCase(); renderBoard(); });
    $('cat').addEventListener('change', function (e) { state.category = e.target.value; renderBoard(); });
    $('chain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
    $('mintvl').addEventListener('change', function (e) { state.minTvl = Number(e.target.value); renderBoard(); });
    $('wlon').addEventListener('change', function (e) { state.watchlistOnly = e.target.checked; renderBoard(); });
  })();

  // ---- board --------------------------------------------------------------
  var COLUMNS = [
    { key: 'rank', label: '#', num: false },
    { key: 'name', label: 'Protocol', num: false },
    { key: 'category', label: 'Category', num: false },
    { key: 'chains', label: 'Chains', num: false },
    { key: 'tvl_usd', label: 'TVL', num: true },
    { key: 'change_7d', label: '7d', num: true },
    { key: 'age_days', label: 'Age', num: true },
    { key: 'implied_value_usd', label: 'Implied value', num: true },
    { key: 'confidence', label: 'Confidence', num: false },
  ];
  function filtered() {
    var rows = DATA.rows.filter(function (r) {
      if (state.q && (r.name + ' ' + r.slug).toLowerCase().indexOf(state.q) < 0) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.watchlistOnly && !watchlistSet[r.slug]) return false;
      if (r.tvl_usd < state.minTvl) return false;
      return true;
    });
    var dir = state.dir;
    rows.sort(function (a, b) {
      var k = state.sort;
      var av = a[k], bv = b[k];
      if (av === null || av === undefined) av = -Infinity;
      if (bv === null || bv === undefined) bv = -Infinity;
      if (typeof av === 'string') return dir * (av < bv ? -1 : av > bv ? 1 : 0);
      return dir * (av - bv);
    });
    return rows;
  }
  function renderBoard() {
    var rows = filtered();
    var head = '<tr>' + COLUMNS.map(function (c) {
      var arrow = state.sort === c.key ? (state.dir === 1 ? ' ▲' : ' ▼') : '';
      return '<th class="' + (c.num ? 'num' : '') + '"><button type="button" data-sort="' + c.key + '">' + esc(c.label) + arrow + '</button></th>';
    }).join('') + '</tr>';
    $('board-head').innerHTML = head;
    $('board-head').querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.getAttribute('data-sort');
        if (state.sort === k) state.dir = -state.dir; else { state.sort = k; state.dir = k === 'name' || k === 'category' ? 1 : -1; }
        renderBoard();
      });
    });
    $('board-body').innerHTML = rows.map(function (r) {
      var onWatch = watchlistSet[r.slug];
      var chg = r.change_7d === null ? 'n/a' : '<span class="' + (r.change_7d >= 0 ? 'up' : 'down') + '">' + fmtPct(r.change_7d) + '</span>';
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (state.selected === r.slug ? 'selected' : '') + '">' +
        '<td class="rank">' + r.rank + '</td>' +
        '<td><b>' + esc(r.name) + '</b> <span class="pill ' + (onWatch ? 'watch' : 'early') + '">' + (onWatch ? 'watchlist' : 'early') + '</span><br><span style="color:var(--muted);font-size:12px">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td>' +
        '<td>' + esc(r.chains.slice(0, 3).join(', ')) + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num">' + chg + '</td>' +
        '<td class="num">' + fmtAge(r.age_days) + '</td>' +
        '<td class="num"><b>' + fmtUsd(r.implied_value_usd) + '</b><br><span style="color:var(--muted);font-size:12px">' + fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) + '</span></td>' +
        '<td><span class="pill ' + r.confidence + '">' + r.confidence + '</span></td></tr>';
    }).join('');
    $('board-body').querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () { select(tr.getAttribute('data-slug')); });
    });
    $('count-note').textContent = rows.length + ' of ' + DATA.rows.length + ' protocols shown. ' +
      'Implied value is the model’s fitted market cap; the range under it is the 80% prediction interval. ' +
      'Click a row for the model breakdown and farm plan.';
  }

  // ---- detail -------------------------------------------------------------
  function select(slug) {
    state.selected = slug;
    var row = null;
    DATA.rows.forEach(function (r) { if (r.slug === slug) row = r; });
    renderBoard();
    var box = $('detail');
    if (!row) { box.hidden = true; return; }
    var m = DATA.model;
    var rec = recompute(row);
    var age = row.age_days === null || row.age_days === undefined ? m.median_age_days : row.age_days;
    var growth = row.change_7d === null || row.change_7d === undefined ? 0 : Math.min(120, Math.max(-60, row.change_7d)) / 100;
    var names = ['Intercept', 'log(TVL)', '7d growth', 'log(age + 30)', 'log(chains + 1)'];
    var values = [1, Math.log(row.tvl_usd), growth, Math.log(age + 30), Math.log(row.chains.length + 1)];
    var catEff = m.category_effects[row.category || 'Unknown'] || 0;
    var decomp = names.map(function (n, i) {
      var contrib = m.coefficients[i] * values[i];
      var mult = i === 0 ? '—' : '×' + Math.exp(contrib).toFixed(2);
      return '<tr><td>' + esc(n) + '</td><td class="num">' + values[i].toFixed(3) + '</td><td class="num">' + m.coefficients[i].toFixed(4) + '</td><td class="num">' + (contrib >= 0 ? '+' : '') + contrib.toFixed(3) + '</td><td class="num">' + mult + '</td></tr>';
    }).join('') +
      '<tr><td>Category effect (' + esc(row.category || 'Unknown') + ')</td><td class="num">—</td><td class="num">—</td><td class="num">' + (catEff >= 0 ? '+' : '') + catEff.toFixed(3) + '</td><td class="num">×' + Math.exp(catEff).toFixed(2) + '</td></tr>' +
      '<tr><td><b>Predicted log market cap</b></td><td class="num">—</td><td class="num">—</td><td class="num"><b>' + rec.logVal.toFixed(3) + '</b></td><td class="num"><b>' + fmtUsd(rec.implied) + '</b></td></tr>';
    var confNote = row.confidence === 'high' ? 'Its record is complete and its TVL sits inside the range the model was fitted on.' :
      row.confidence === 'medium' ? 'Part of its record is missing or its TVL sits near the edge of the fitted range, so treat the value as a rough guide.' :
      'Its record is incomplete or its TVL sits far outside the fitted range, so the value is the least certain on the board.';
    box.hidden = false;
    box.innerHTML =
      '<button type="button" class="close-btn" id="detail-close">Close</button>' +
      '<h2>#' + row.rank + ' ' + esc(row.name) + '</h2>' +
      '<div class="facts"><span>Slug <b>' + esc(row.slug) + '</b></span><span>Category <b>' + esc(row.category || '—') + '</b></span>' +
      '<span>Chains <b>' + esc(row.chains.join(', ')) + '</b></span><span>TVL <b>' + fmtUsd(row.tvl_usd) + '</b></span>' +
      '<span>7d <b>' + fmtPct(row.change_7d) + '</b></span><span>Age <b>' + fmtAge(row.age_days) + '</b></span>' +
      '<span>' + (watchlistSet[row.slug] ? 'On the watchlist' : 'Early find below the floor') + '</span></div>' +
      '<p class="value-line">Implied value <b>' + fmtUsd(row.implied_value_usd) + '</b> <span class="interval">80% interval ' + fmtUsd(row.implied_low_usd) + ' – ' + fmtUsd(row.implied_high_usd) + '</span></p>' +
      '<p class="interval">Confidence: <b>' + row.confidence + '</b> — ' + confNote + ' The board states the implied value as the entry’s own claim, never as a prediction that a token will be issued or when.</p>' +
      '<h3>How the model reaches this value</h3>' +
      '<table class="decomp"><thead><tr><th>Term</th><th class="num">Value</th><th class="num">Coefficient</th><th class="num">Log points</th><th class="num">Multiplier</th></tr></thead><tbody>' + decomp + '</tbody></table>' +
      '<p class="interval">Recomputed in this page from the fitted coefficients: ' + fmtUsd(rec.implied) + ' — the same number the board carries.</p>' +
      '<h3>Farm plan</h3><ol class="farm">' +
      row.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>' +
      '<p class="interval">Each step states what it costs and how long it takes. Nothing here is a promise of a token or an airdrop: farm only money you can afford to leave in the position, and never pay anyone to claim.</p>';
    $('detail-close').addEventListener('click', function () { state.selected = null; box.hidden = true; renderBoard(); });
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---- live ---------------------------------------------------------------
  function renderLive() {
    $('live-body').innerHTML = DATA.live.map(function (r) {
      return '<tr><td><b>' + esc(r.name) + '</b><br><span style="color:var(--muted);font-size:12px">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td><td>' + esc(r.chains.slice(0, 3).join(', ')) + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td><td class="num">' + fmtUsd(r.mcap_usd) + '</td>' +
        '<td class="num">' + fmtPct(r.change_7d) + '</td></tr>';
    }).join('');
  }

  // ---- model --------------------------------------------------------------
  function renderModel() {
    var m = DATA.model;
    var v = m.validation;
    $('model-formula').innerHTML =
      '<h2>The model</h2>' +
      '<p>Implied value is a fitted market cap. The program fits this regression on the snapshot’s own token-bearing protocols, excluding wrapped, staked and bridged products:</p>' +
      '<p><code>log(market cap) = ' + m.coefficients[0].toFixed(3) + ' + ' + m.coefficients[1].toFixed(3) + '·log(TVL) + ' + m.coefficients[2].toFixed(3) + '·growth + ' + m.coefficients[3].toFixed(3) + '·log(age+30) + ' + m.coefficients[4].toFixed(3) + '·log(chains+1) + category effect</code></p>' +
      '<p>Fitted by Huber iteratively reweighted least squares (delta 1.345) with a ridge penalty of 2 on the standardised coefficients, on <b>' + v.training_n + '</b> protocols. Category effects are shrunk means of the residuals, n/(n+10). The coefficients are computed from the snapshot at run time, never hardcoded, and no protocol name is ever special-cased.</p>' +
      '<p>Missing seven-day growth counts as 0; a missing listing date counts as the training median age of <b>' + m.median_age_days + '</b> days.</p>';
    $('model-validation').innerHTML =
      '<h2>Validation</h2>' +
      '<p>Repeated 5-fold cross-validation (' + v.cv_repeats + ' repeats, ' + (v.cv_repeats * v.cv_folds * v.training_n) + ' out-of-sample predictions):</p>' +
      '<table><tbody>' +
      '<tr><td>Out-of-sample R²</td><td class="num"><b>' + v.out_of_sample_r2 + '</b></td></tr>' +
      '<tr><td>In-sample R²</td><td class="num">' + v.in_sample_r2 + '</td></tr>' +
      '<tr><td>Median absolute error</td><td class="num">' + v.median_abs_log_error + ' log points (' + v.median_abs_pct_error + '%)</td></tr>' +
      '<tr><td>80% interval coverage</td><td class="num">' + (v.interval_coverage_80 * 100).toFixed(1) + '%</td></tr>' +
      '<tr><td>Residual sigma</td><td class="num">' + v.residual_sigma + '</td></tr>' +
      '<tr><td>Median market cap / TVL of the training set</td><td class="num">' + v.median_mcap_tvl_ratio + '</td></tr>' +
      '</tbody></table>' +
      '<p class="honest"><b>Read honestly:</b> TVL, growth and age explain only a small part of market cap across protocols — the out-of-sample R² is ' + v.out_of_sample_r2 + ' and the median prediction is off by ' + v.median_abs_pct_error + '%. That is why every row carries a wide 80% interval and a confidence tier instead of a single confident number. The ranking is the best fit the snapshot supports, not a forecast.</p>';
    // Fit chart: actual vs fitted log market cap, training set.
    var pts = m.fit_points;
    var xs = pts.map(function (p) { return p.fitted_log_mcap; });
    var ys = pts.map(function (p) { return p.actual_log_mcap; });
    var lo = Math.floor(Math.min.apply(null, xs.concat(ys))) - 1;
    var hi = Math.ceil(Math.max.apply(null, xs.concat(ys))) + 1;
    var W = 640, H = 360, PL = 44, PR = 12, PT = 14, PB = 36;
    function X(v) { return PL + ((v - lo) / (hi - lo)) * (W - PL - PR); }
    function Y(v) { return H - PB - ((v - lo) / (hi - lo)) * (H - PT - PB); }
    var dots = pts.map(function (p) {
      return '<circle cx="' + X(p.fitted_log_mcap).toFixed(1) + '" cy="' + Y(p.actual_log_mcap).toFixed(1) + '" r="3" fill="#2dd4bf" opacity="0.75"><title>' + esc(p.name) + '</title></circle>';
    }).join('');
    $('model-chart').innerHTML =
      '<h2>Fit chart — actual against fitted log market cap (' + pts.length + ' training protocols)</h2>' +
      '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Scatter of actual against fitted log market cap">' +
      '<line x1="' + X(lo) + '" y1="' + Y(lo) + '" x2="' + X(hi) + '" y2="' + Y(hi) + '" stroke="#f5b942" stroke-width="1.5" stroke-dasharray="5 4"/>' +
      dots +
      '<text x="' + (W / 2) + '" y="' + (H - 8) + '" fill="#9fb0cc" font-size="12" text-anchor="middle">fitted log market cap</text>' +
      '<text x="12" y="' + (H / 2) + '" fill="#9fb0cc" font-size="12" text-anchor="middle" transform="rotate(-90 12 ' + (H / 2) + ')">actual log market cap</text>' +
      '</svg>' +
      '<p>Points on the amber diagonal are fitted exactly; the scatter around it is the residual sigma of ' + m.residual_sigma + ' log points. The spread is the honest picture: market cap is noisy against TVL.</p>';
    var effs = Object.entries(m.category_effects).sort(function (a, b) { return b[1] - a[1]; });
    $('model-categories').innerHTML =
      '<h2>Category effects (log points)</h2>' +
      '<p>Each category’s shrunk mean residual from the regression. Positive means the category’s tokens trade richer than their TVL, growth and age predict; negative means poorer.</p>' +
      '<table><thead><tr><th>Category</th><th class="num">Effect</th><th class="num">Multiplier</th></tr></thead><tbody>' +
      effs.map(function (e) {
        return '<tr><td>' + esc(e[0]) + '</td><td class="num">' + (e[1] >= 0 ? '+' : '') + e[1].toFixed(3) + '</td><td class="num">×' + Math.exp(e[1]).toFixed(2) + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  // ---- footer -------------------------------------------------------------
  $('method').textContent = 'Method: the board ranks protocols that record no token and are not a wrapped, staked or bridged product of a token that already trades. ' +
    'Wrapped products, bridges, liquid-staking products and exchange products are excluded, as are versioned pools. ' +
    '“Records no token” is what the snapshot says — a protocol on the board may still have a token its record does not carry. ' +
    'Implied value is the model’s fitted market cap, never a prediction that a token will be issued or when.';
  $('source-line').textContent = 'Source: ' + DATA.source + '. Snapshot date ' + DATA.as_of + '. Floor $' + DATA.floor_usd.toLocaleString('en-US') + '.';

  // ---- hash routing (for screenshots and deep links) -----------------------
  function fromHash() {
    var h = window.location.hash || '';
    var m = h.match(/detail=([^&]+)/);
    var c = h.match(/category=([^&]+)/);
    var w = h.match(/watchlist=1/);
    if (c) { state.category = decodeURIComponent(c[1]); var sel = $('cat'); if (sel) sel.value = state.category; }
    if (w) { state.watchlistOnly = true; var box = $('wlon'); if (box) box.checked = true; }
    renderBoard();
    if (m) select(decodeURIComponent(m[1]));
    else { state.selected = null; $('detail').hidden = true; }
  }

  renderBoard();
  renderLive();
  fromHash();
  window.addEventListener('hashchange', fromHash);
})();
