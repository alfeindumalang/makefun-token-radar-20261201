// Token Radar's plain dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and
// renders the ranked board, a filterable table, a per-protocol detail view with the model's own
// breakdown and the farm plan, the benchmark multiples and the live-token set. No network: every
// byte it shows is in data.js. A detail or a filter can be deep-linked with the hash, so a
// screenshot can open exactly the view it shows: #detail=<slug>, #category=<name>, #q=<text>.

var DATA = window.RADAR || { rows: [], live: [], benchmarks: [] };

/** A dollar amount, shortened: $1.23B, $45.6M, $789K, $12. */
function fmtUsd(n) {
  if (n === null || n === undefined) return '—';
  var abs = Math.abs(n);
  if (abs >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (abs >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n);
}

/** A whole-dollar amount with commas: $1,234,567. */
function fmtUsdFull(n) {
  if (n === null || n === undefined) return '—';
  return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** A per-cent change with a sign and one decimal, or a dash when unknown. */
function fmtPct(n) {
  if (n === null || n === undefined) return '—';
  return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
}

/** An age in days as years and days, or a dash when unknown. */
function fmtAge(days) {
  if (days === null || days === undefined) return '—';
  if (days < 365) return days + 'd';
  var y = Math.floor(days / 365);
  var d = days % 365;
  return y + 'y ' + d + 'd';
}

function el(tag, attrs, children) {
  var node = document.createElement(tag);
  attrs = attrs || {};
  for (var k in attrs) {
    if (k === 'text') node.textContent = attrs[k];
    else if (k === 'html') node.innerHTML = attrs[k];
    else if (k === 'class') node.className = attrs[k];
    else node.setAttribute(k, attrs[k]);
  }
  (children || []).forEach(function (c) { if (c !== null && c !== undefined) node.appendChild(c); });
  return node;
}

var state = { q: '', category: 'all', chain: 'all', minTvl: 0, sort: 'implied', dir: -1, tab: 'pre-token', selected: null };

/** The pre-token rows after the search, category, chain and TVL filters. */
function filteredRows() {
  var q = state.q.trim().toLowerCase();
  return DATA.rows.filter(function (r) {
    if (state.category !== 'all' && (r.category || 'Other') !== state.category) return false;
    if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
    if (r.tvl_usd < state.minTvl) return false;
    if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
    return true;
  });
}

var SORT_KEYS = {
  implied: function (r) { return r.implied_value_usd; },
  tvl: function (r) { return r.tvl_usd; },
  growth: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; },
  age: function (r) { return r.age_days === null ? -1 : r.age_days; },
  name: function (r) { return r.name.toLowerCase(); },
};

/** The filtered rows in the chosen order; rank order is the default and never a tie-break away. */
function sortedRows(list) {
  var key = SORT_KEYS[state.sort] || SORT_KEYS.implied;
  var dir = state.dir;
  return list.slice().sort(function (a, b) {
    var va = key(a), vb = key(b);
    if (va < vb) return -dir;
    if (va > vb) return dir;
    return a.rank - b.rank;
  });
}

function renderStats() {
  var box = document.getElementById('stats');
  box.innerHTML = '';
  var top = DATA.rows[0];
  var facts = [
    ['Watchlist covered', DATA.watchlist_size + ' of ' + DATA.watchlist_size],
    ['Board rows', String(DATA.rows.length)],
    ['Early finds below the floor', String(DATA.early_size)],
    ['Live tokens set aside', String(DATA.live_size)],
    ['Top implied value', top ? fmtUsd(top.implied_value_usd) + ' · ' + top.name : '—'],
  ];
  facts.forEach(function (f) {
    box.appendChild(el('div', { class: 'stat' }, [
      el('span', { text: f[0] }), el('b', { text: f[1] }),
    ]));
  });
  document.getElementById('as-of').textContent = DATA.as_of;
  document.getElementById('as-of-2').textContent = DATA.as_of;
}

function fillSelect(id, values, allLabel) {
  var sel = document.getElementById(id);
  sel.innerHTML = '';
  sel.appendChild(el('option', { value: 'all', text: allLabel }));
  values.forEach(function (v) { sel.appendChild(el('option', { value: v, text: v })); });
}

function renderControls() {
  var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
  fillSelect('category', categories, 'All categories');
  var chains = Array.from(new Set(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains); }, []))).sort();
  fillSelect('chain', chains, 'All chains');
  document.getElementById('category').value = state.category;
  document.getElementById('chain').value = state.chain;
  document.getElementById('min-tvl').value = String(state.minTvl);
  document.getElementById('sort').value = state.sort;
  document.getElementById('q').value = state.q;
}

function sortHeader(key, label) {
  var btn = el('button', { type: 'button' }, [
    document.createTextNode(label + (state.sort === key ? (state.dir < 0 ? ' ↓' : ' ↑') : '')),
  ]);
  btn.addEventListener('click', function () {
    if (state.sort === key) state.dir = -state.dir;
    else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
    render();
  });
  return el('th', { class: key === 'tvl' || key === 'growth' || key === 'age' || key === 'implied' ? 'num' : '' }, [btn]);
}

/** The ranked board table: rank, protocol, category, TVL, 7-day growth, age, implied value. */
function boardTable() {
  var list = sortedRows(filteredRows());
  var maxImplied = DATA.rows.length ? DATA.rows[0].implied_value_usd : 1;
  var table = el('table', {}, [
    el('caption', { text: list.length + ' of ' + DATA.rows.length + ' pre-token protocols shown · ranked by implied value' }),
  ]);
  var head = el('tr', {}, [
    sortHeader('implied', 'Rank'), sortHeader('name', 'Protocol'), sortHeader('implied', 'Category'),
    sortHeader('tvl', 'TVL'), sortHeader('growth', '7d'), sortHeader('age', 'Age'), sortHeader('implied', 'Implied value'),
  ]);
  table.appendChild(el('thead', {}, [head]));
  var body = el('tbody', {});
  list.slice(0, 200).forEach(function (r) {
    var row = el('tr', { class: state.selected === r.slug ? 'selected' : '', tabindex: '0' });
    row.addEventListener('click', function () { openDetail(r.slug); });
    row.addEventListener('keydown', function (e) { if (e.key === 'Enter') openDetail(r.slug); });
    var growth = el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'up' : 'down'), text: fmtPct(r.change_7d) });
    var valueCell = el('td', { class: 'num' }, [
      el('b', { text: fmtUsd(r.implied_value_usd) }),
      el('div', { class: 'bar' }, [el('i', { style: 'width:' + Math.max(2, Math.round((r.implied_value_usd / maxImplied) * 100)) + '%' })]),
    ]);
    row.appendChild(el('td', { class: 'rank', text: '#' + r.rank }));
    row.appendChild(el('td', { class: 'name' }, [el('b', { text: r.name }), el('span', { text: r.slug })]));
    row.appendChild(el('td', {}, [el('span', { class: 'pill', text: r.category || 'Other' })]));
    row.appendChild(el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }));
    row.appendChild(growth);
    row.appendChild(el('td', { class: 'num', text: fmtAge(r.age_days) }));
    row.appendChild(valueCell);
    body.appendChild(row);
  });
  table.appendChild(body);
  var wrap = el('div', {});
  wrap.appendChild(table);
  if (list.length === 0) wrap.appendChild(el('p', { class: 'empty', text: 'No protocol matches that filter.' }));
  if (list.length > 200) wrap.appendChild(el('p', { class: 'muted', text: 'Showing the first 200 of ' + list.length + ' matches — narrow the filter to see the rest.' }));
  return wrap;
}

/** The live-token table: market values, never a model's. */
function liveTable() {
  var table = el('table', {}, [
    el('caption', { text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking.' }),
  ]);
  table.appendChild(el('thead', {}, [el('tr', {}, [
    el('th', { text: 'Protocol' }), el('th', { text: 'Category' }),
    el('th', { class: 'num', text: 'TVL' }), el('th', { class: 'num', text: 'Market cap' }),
    el('th', { class: 'num', text: 'Mcap / TVL' }), el('th', { class: 'num', text: '7d' }),
  ])]));
  var body = el('tbody', {});
  DATA.live.forEach(function (r) {
    var row = el('tr', {});
    row.appendChild(el('td', { class: 'name' }, [el('b', { text: r.name }), el('span', { text: r.slug })]));
    row.appendChild(el('td', {}, [el('span', { class: 'pill', text: r.category || 'Other' })]));
    row.appendChild(el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }));
    row.appendChild(el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }));
    row.appendChild(el('td', { class: 'num', text: r.mcap_tvl === null ? '—' : r.mcap_tvl.toFixed(2) + '×' }));
    row.appendChild(el('td', { class: 'num ' + (r.change_7d === null ? '' : r.change_7d >= 0 ? 'up' : 'down'), text: fmtPct(r.change_7d) }));
    body.appendChild(row);
  });
  table.appendChild(body);
  return table;
}

function renderBoard() {
  var box = document.getElementById('board');
  box.innerHTML = '';
  box.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
  document.getElementById('tab-pre').setAttribute('aria-selected', state.tab === 'pre-token' ? 'true' : 'false');
  document.getElementById('tab-live').setAttribute('aria-selected', state.tab === 'live' ? 'true' : 'false');
}

/** The model's own breakdown for one row, as the page shows it: TVL x multiple x growth x maturity. */
function describeModel(r) {
  var mult = r.benchmark_source === 'category'
    ? r.benchmark_multiple.toFixed(3) + '× from ' + r.benchmark_peers + ' live peers in its category'
    : r.benchmark_multiple.toFixed(3) + '× global median (' + r.benchmark_peers + ' live protocols, too few peers in its category)';
  return fmtUsdFull(r.tvl_usd) + ' TVL × ' + mult +
    ' × growth ' + r.growth_multiplier.toFixed(2) +
    ' × maturity ' + r.maturity_multiplier.toFixed(2) +
    ' = ' + fmtUsdFull(r.implied_value_usd);
}

/** Open the detail view for one protocol: its figures, the model's breakdown, and its farm plan. */
function openDetail(slug) {
  var r = null;
  DATA.rows.forEach(function (row) { if (row.slug === slug) r = row; });
  if (!r) return;
  state.selected = slug;
  var box = document.getElementById('detail');
  box.hidden = false;
  box.innerHTML = '';
  var close = el('button', { class: 'close', type: 'button', text: 'Close' });
  close.addEventListener('click', function () { closeDetail(); });
  box.appendChild(close);
  box.appendChild(el('h2', { text: '#' + r.rank + ' · ' + r.name }));
  box.appendChild(el('p', { class: 'muted', text: r.slug + ' · ' + (r.category || 'No category') + ' · ' + r.chains.join(', ') + ' · records no token' }));
  var facts = el('div', { class: 'facts' });
  [
    ['TVL', fmtUsd(r.tvl_usd)],
    ['7-day growth', fmtPct(r.change_7d)],
    ['Age with no token', fmtAge(r.age_days)],
    ['Implied value', fmtUsd(r.implied_value_usd)],
  ].forEach(function (f) {
    facts.appendChild(el('div', {}, [el('span', { text: f[0] }), el('b', { text: f[1] })]));
  });
  box.appendChild(facts);
  box.appendChild(el('h3', { text: 'Why this value' }));
  box.appendChild(el('p', { class: 'formula', text: describeModel(r) }));
  box.appendChild(el('p', { class: 'muted', text: 'The benchmark multiple is the median market-cap-to-TVL ratio of live-token protocols in the same category, recomputed from this snapshot. Growth is the seven-day TVL change clamped to −50%…+100% and weighted 0.6. Maturity rises from 0.55 to 1.00 over four years listed with no token.' }));
  box.appendChild(el('h3', { text: 'How to farm it' }));
  var steps = el('ol', { class: 'steps' });
  r.farm_steps.forEach(function (s) { steps.appendChild(el('li', { text: s })); });
  box.appendChild(steps);
  renderBoard();
  box.scrollIntoView({ block: 'start' });
}

function closeDetail() {
  state.selected = null;
  var box = document.getElementById('detail');
  box.hidden = true;
  box.innerHTML = '';
  renderBoard();
}

/** The benchmark table: every category's multiple, its peer count, and where it came from. */
function renderBenchmarks() {
  var box = document.getElementById('bench-table');
  box.innerHTML = '';
  var table = el('table', {}, [
    el('caption', { text: 'The model reads these multiples from the snapshot at run time; no category is hardcoded.' }),
  ]);
  table.appendChild(el('thead', {}, [el('tr', {}, [
    el('th', { text: 'Category' }), el('th', { class: 'num', text: 'Multiple' }),
    el('th', { class: 'num', text: 'Live peers' }), el('th', { text: 'Source' }),
  ])]));
  var body = el('tbody', {});
  (DATA.benchmarks || []).forEach(function (b) {
    var row = el('tr', {});
    row.appendChild(el('td', { text: b.category }));
    row.appendChild(el('td', { class: 'num', text: b.multiple.toFixed(3) + '×' }));
    row.appendChild(el('td', { class: 'num', text: String(b.peers) }));
    row.appendChild(el('td', { text: b.source === 'category' ? 'Category median' : 'Global median' }));
    body.appendChild(row);
  });
  table.appendChild(body);
  box.appendChild(table);
}

/** Read a #detail=<slug>, #category=<name> or #q=<text> hash, for deep links and screenshots. */
function readHash() {
  var hash = window.location.hash.replace(/^#/, '');
  if (!hash) return;
  hash.split('&').forEach(function (part) {
    var kv = part.split('=');
    var k = decodeURIComponent(kv[0] || '');
    var v = decodeURIComponent(kv[1] || '');
    if (k === 'detail' && v) state.selected = v;
    if (k === 'category' && v) state.category = v;
    if (k === 'q' && v) state.q = v;
  });
}

function render() {
  renderStats();
  renderControls();
  renderBoard();
  renderBenchmarks();
  if (state.selected) openDetail(state.selected);
}

function init() {
  readHash();
  document.getElementById('q').addEventListener('input', function (e) { state.q = e.target.value; renderBoard(); });
  document.getElementById('category').addEventListener('change', function (e) { state.category = e.target.value; renderBoard(); });
  document.getElementById('chain').addEventListener('change', function (e) { state.chain = e.target.value; renderBoard(); });
  document.getElementById('min-tvl').addEventListener('change', function (e) { state.minTvl = Number(e.target.value); renderBoard(); });
  document.getElementById('sort').addEventListener('change', function (e) { state.sort = e.target.value; renderBoard(); });
  document.getElementById('tab-pre').addEventListener('click', function () { state.tab = 'pre-token'; renderBoard(); });
  document.getElementById('tab-live').addEventListener('click', function () { state.tab = 'live'; renderBoard(); });
  render();
}

init();

