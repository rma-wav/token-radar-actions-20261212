// Decision-first rendering: actions first, model honesty second, board last.
// All numbers come from window.RADAR, written by main.ts from the sealed
// snapshot. No network, no framework; state is only the board filters.
(function () {
  var R = window.RADAR;
  var rows = R.rows;
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var money = function (v) {
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
    return '$' + Math.round(v / 1e3) + 'k';
  };
  var pct = function (v) {
    if (v === null || v === undefined) return 'n/a';
    return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
  };
  var chipClass = function (verdict) {
    return verdict === 'Start now' ? 'start' : verdict === 'Probe small' ? 'probe' : 'watch';
  };
  var ageText = function (days) {
    return days >= 365 ? (days / 365).toFixed(1) + ' yrs tracked' : days + ' days tracked';
  };

  // Why this action, in one sentence, from its own figures.
  function why(r) {
    var bits = [];
    bits.push(money(r.tvl_usd) + ' TVL in ' + r.category);
    if (r.change_7d !== null && r.change_7d >= 3) bits.push('growing ' + pct(r.change_7d) + ' this week');
    else if (r.change_7d !== null && r.change_7d <= -3) bits.push('but TVL ' + pct(r.change_7d) + ' this week, so size it carefully');
    else bits.push('TVL steady at ' + pct(r.change_7d) + ' this week');
    bits.push(ageText(r.age_days) + ' with no token recorded');
    if (!r.watchlist) bits.push('below the $50M watchlist floor, found early');
    return bits.join('; ') + '.';
  }

  // ---- header: the ten-second version ----
  var v = R.validation;
  $('lede').textContent =
    R.eligible_total + ' protocols record no token and pass the eligibility checks, holding ' +
    money(R.eligible_tvl_usd) + ' of TVL. The model prices each one, is graded against the ' +
    v.comps + ' protocols whose token already trades, and admits its own error: typically ' +
    'within a factor of ' + v.median_error_factor + '. Snapshot as of ' + R.as_of + '.';
  var kpis = [
    ['Eligible pre-token', String(R.eligible_total),
      'of ' + R.protocols_total + ' protocols; watchlist ' + R.watchlist_total + '/' + R.watchlist_total + ' covered'],
    ['Eligible TVL', money(R.eligible_tvl_usd), 'the capital already parked before any token'],
    ['Model error (holdout)', 'x' + v.median_error_factor,
      'median leave-one-out miss; naive multiple x' + v.naive_median_error_factor],
    ['Within 3x of actual', Math.round(v.within_3x_share * 100) + '%',
      'of traded peers, held out one at a time; naive ' + Math.round(v.naive_within_3x_share * 100) + '%'],
  ];
  $('kpis').innerHTML = kpis.map(function (k) {
    return '<div class="kpi"><div class="label">' + k[0] + '</div><div class="value">' + k[1] +
      '</div><div class="note">' + k[2] + '</div></div>';
  }).join('');

  // ---- top 10 actions ----
  $('actions').innerHTML = R.top_actions.map(function (slug, i) {
    var r = bySlug[slug];
    var flags = r.flags.slice(0, 2).map(function (f) {
      return '<span class="chip flag">' + esc(f) + '</span>';
    }).join('');
    return '<article class="action" data-slug="' + r.slug + '" tabindex="0">' +
      '<div class="pos">' + (i + 1) + '</div>' +
      '<div><h3>' + esc(r.name) + ' <span class="chip ' + chipClass(r.verdict) + '">' + r.verdict + '</span></h3>' +
      '<p class="why">' + esc(why(r)) + '</p>' +
      '<div class="meta">Value rank <b>#' + r.rank + '</b> (scenario range #' + r.rank_range[0] + '-#' + r.rank_range[1] + ')' +
      ' &middot; implied <b>' + money(r.implied_value_usd) + '</b> <span class="range">(' + money(r.value_low_usd) +
      ' to ' + money(r.value_high_usd) + ')</span> &middot; ' + esc(r.chains.slice(0, 3).join(', ')) +
      (r.chains.length > 3 ? ' +' + (r.chains.length - 3) + ' more' : '') + '</div>' +
      '<div>' + flags + '</div></div>' +
      '<div class="score"><div class="big">' + r.action_score.toFixed(0) + '</div>' +
      '<div class="bar"><i style="width:' + r.action_score + '%"></i></div>' +
      '<div class="meta">action score / 100<br>first step: ' + esc(r.farm_steps[1].split(':')[0].toLowerCase()) + '</div></div>' +
      '</article>';
  }).join('');

  // ---- model honesty panel ----
  var c = v.coefficients;
  $('model-lede').textContent =
    'The implied value is a fitted claim, not a promise. Here is the fit, its held-out ' +
    'error against protocols that already trade, and what happens when its assumptions move.';
  $('model').innerHTML =
    '<div class="formula">log10(implied) = ' + c[0] + ' + ' + c[1] + ' x log10(TVL) ' +
    (c[2] < 0 ? '- ' + Math.abs(c[2]) : '+ ' + c[2]) + ' x clipped 7d change ' +
    (c[3] < 0 ? '- ' : '+ ') + Math.abs(c[3]) + ' x log10(age days)</div>' +
    '<div class="model-grid" style="margin-top:16px"><div><h3>Held-out check on ' + v.comps + ' traded protocols</h3>' +
    '<table class="mini"><tr><th></th><th class="num">This model</th><th class="num">Naive ' + v.naive_multiple + 'x TVL</th></tr>' +
    '<tr><td>Median error factor</td><td class="num">x' + v.median_error_factor + '</td><td class="num">x' + v.naive_median_error_factor + '</td></tr>' +
    '<tr><td>Within 3x of actual mcap</td><td class="num">' + Math.round(v.within_3x_share * 100) + '%</td><td class="num">' + Math.round(v.naive_within_3x_share * 100) + '%</td></tr>' +
    '<tr><td>Within 10x</td><td class="num">' + Math.round(v.within_10x_share * 100) + '%</td><td class="num">-</td></tr>' +
    '<tr><td>Rank correlation (Spearman)</td><td class="num">' + v.spearman + '</td><td class="num">-</td></tr></table>' +
    '<p class="meta">Leave-one-out: each traded protocol is priced by a model fit without it. ' +
    'Value grows slower than TVL (exponent ' + c[1] + '), hot TVL is discounted because new ' +
    'deposits are not yet priced, and long tokenless age is discounted too.</p></div>' +
    '<div><h3>Sensitivity: does the top 10 survive?</h3>' +
    '<table class="mini"><tr><th>Scenario</th><th class="num">Top-10 overlap</th></tr>' +
    '<tr><td>Growth term removed</td><td class="num">' + R.sensitivity.growth_zero_top10_overlap + ' / 10</td></tr>' +
    '<tr><td>Age term removed</td><td class="num">' + R.sensitivity.age_zero_top10_overlap + ' / 10</td></tr>' +
    '<tr><td>Naive multiple instead</td><td class="num">' + R.sensitivity.naive_top10_overlap + ' / 10</td></tr>' +
    '<tr><td>Median rank shift, naive vs model</td><td class="num">' + R.sensitivity.median_rank_shift_naive + ' places</td></tr></table>' +
    '<p class="meta">Every row shows its rank range across these scenarios. A wide range ' +
    'means the rank is an assumption, not a fact; farm the verdict, not the decimal.</p></div></div>' +
    '<div class="honest"><b>What this is not:</b> a backtest of past launches. The sealed snapshot ' +
    'holds one date (' + R.as_of + ') and no launch outcomes, so a launch backtest cannot be ' +
    'computed from it honestly. The leave-one-out check above is the strongest validation the ' +
    'data supports, and every value range on this page is widened by its median error.</div>';

  // ---- alerts ----
  var a = R.alerts;
  var alertCards = [
    [a.falling_fast, 'TVL falling fast', 'Down 10% or more in 7 days. Farming into an exit is how points become worthless.'],
    [a.slipping, 'TVL slipping', 'Down 3-10% in 7 days. Probe small or wait for a steadier week.'],
    [a.thin_tvl, 'Thin TVL', 'Under $10M parked. Early can mean undiscovered, or simply unwanted.'],
    [a.single_chain, 'Single chain', 'One chain carries the whole protocol; a bridge or chain incident is total.'],
    [a.missing_data, 'Missing data', 'No 7-day change or no listing date recorded; the model falls back and says so.'],
    [a.old_no_token, 'Old and still tokenless', 'Running over 3 years with no token recorded. Age is evidence against a launch, priced in.'],
  ];
  $('alerts').innerHTML = alertCards.map(function (x) {
    return '<div class="alert"><div class="n">' + x[0] + '</div><div class="t">' + x[1] +
      '</div><p>' + x[2] + '</p></div>';
  }).join('');

  // ---- full board ----
  $('board-lede').textContent =
    'All ' + R.eligible_total + ' eligible protocols ranked by implied value, watchlist included ' +
    'and marked. ' + a.below_floor_in_top_actions + ' of the top 10 actions sit below the $50M ' +
    'watchlist floor: the floor is a starting list, not the radar. Click any row for its ' +
    'eligibility checklist, score breakdown and costed farm plan.';
  var cats = [];
  rows.forEach(function (r) { if (cats.indexOf(r.category) < 0) cats.push(r.category); });
  cats.sort();
  $('category').innerHTML = '<option value="">All categories</option>' + cats.map(function (cat) {
    return '<option>' + esc(cat) + '</option>';
  }).join('');

  function renderBoard() {
    var q = $('q').value.toLowerCase();
    var verdict = $('verdict').value;
    var category = $('category').value;
    var watchOnly = $('watchlist-only').checked;
    var sort = $('sort').value;
    var shown = rows.filter(function (r) {
      if (verdict && r.verdict !== verdict) return false;
      if (category && r.category !== category) return false;
      if (watchOnly && !r.watchlist) return false;
      if (q && (r.name + ' ' + r.category + ' ' + r.chains.join(' ')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    shown.sort(function (x, y) {
      if (sort === 'action') return y.action_score - x.action_score;
      if (sort === 'tvl') return y.tvl_usd - x.tvl_usd;
      if (sort === 'change') return (y.change_7d || -999) - (x.change_7d || -999);
      return x.rank - y.rank;
    });
    $('count').textContent = shown.length + ' of ' + rows.length + ' shown';
    document.querySelector('#board tbody').innerHTML = shown.map(function (r) {
      var change = r.change_7d === null ? 'n/a'
        : '<span class="' + (r.change_7d >= 0 ? 'pos' : 'neg') + '">' + pct(r.change_7d) + '</span>';
      return '<tr data-slug="' + r.slug + '"><td>' + r.rank + '</td>' +
        '<td><span class="name">' + esc(r.name) + '</span>' + (r.watchlist ? ' <span class="chip start">watchlist</span>' : '') +
        '<div class="sub">' + esc(r.category) + ' &middot; ' + esc(r.chains.slice(0, 2).join(', ')) +
        ' &middot; ' + ageText(r.age_days) + '</div></td>' +
        '<td><span class="chip ' + chipClass(r.verdict) + '">' + r.verdict + '</span></td>' +
        '<td class="num"><b>' + r.action_score.toFixed(0) + '</b></td>' +
        '<td class="num"><b>' + money(r.implied_value_usd) + '</b><div class="sub">' +
        money(r.value_low_usd) + ' to ' + money(r.value_high_usd) + '</div></td>' +
        '<td class="num">' + money(r.tvl_usd) + '</td><td class="num">' + change + '</td>' +
        '<td>' + r.flags.slice(0, 2).map(function (f) {
          return '<span class="chip flag">' + esc(f) + '</span>';
        }).join('') + '</td></tr>';
    }).join('');
  }
  ['q', 'verdict', 'category', 'watchlist-only', 'sort'].forEach(function (id) {
    $(id).addEventListener('input', renderBoard);
    $(id).addEventListener('change', renderBoard);
  });
  renderBoard();

  // ---- detail drawer ----
  function openDetail(slug) {
    var r = bySlug[slug];
    if (!r) return;
    var p = r.action_parts;
    var parts = [
      ['Value percentile', p.value], ['Momentum', p.momentum], ['Age fit', p.age_fit],
      ['Chain breadth', p.breadth], ['Size', p.size], ['Risk penalty', '-' + p.penalty],
    ];
    $('drawer-body').innerHTML =
      '<p class="eyebrow" style="color:var(--amber)">Value rank #' + r.rank +
      ' &middot; scenario range #' + r.rank_range[0] + '-#' + r.rank_range[1] + '</p>' +
      '<h2 id="drawer-title">' + esc(r.name) + '</h2>' +
      '<p class="meta">' + esc(r.category) + ' &middot; ' + esc(r.chains.join(', ')) + ' &middot; ' +
      ageText(r.age_days) + (r.watchlist ? ' &middot; on the house watchlist' : ' &middot; below the watchlist floor') + '</p>' +
      '<p><span class="chip ' + chipClass(r.verdict) + '">' + r.verdict + '</span> ' +
      '<b>Action ' + r.action_score.toFixed(0) + '/100</b></p>' +
      '<p class="why">' + esc(why(r)) + '</p>' +
      '<table class="mini"><tr><td>Implied value</td><td class="num"><b>' + money(r.implied_value_usd) +
      '</b> (' + money(r.value_low_usd) + ' to ' + money(r.value_high_usd) + ')</td></tr>' +
      '<tr><td>TVL</td><td class="num">' + money(r.tvl_usd) + ' (' + pct(r.change_7d) + ' in 7d)</td></tr>' +
      '<tr><td>Traded peers in category</td><td class="num">' + r.peers_trading + '</td></tr></table>' +
      (r.flags.length ? '<h3>Risk flags</h3><div>' + r.flags.map(function (f) {
        return '<span class="chip flag">' + esc(f) + '</span>';
      }).join('') + '</div>' : '<h3>Risk flags</h3><p class="meta">None raised by the snapshot.</p>') +
      '<h3>Eligibility checklist</h3><ul class="checks">' + r.checks.map(function (chk) {
        return '<li><span class="' + (chk.pass ? 'ok' : 'no') + '">' + (chk.pass ? 'PASS' : 'FAIL') +
          '</span><span><b>' + esc(chk.label) + '</b><br><span class="sub">' + esc(chk.note) + '</span></span></li>';
      }).join('') + '</ul>' +
      '<h3>Action score breakdown</h3><div class="parts">' + parts.map(function (x) {
        return '<div class="part"><div class="v">' + x[1] + '</div><div class="l">' + x[0] + '</div></div>';
      }).join('') + '</div>' +
      '<h3>Farm plan</h3><ol>' + r.farm_steps.map(function (s) {
        return '<li>' + esc(s) + '</li>';
      }).join('') + '</ol>' +
      '<p class="meta">Nothing here promises a token, points, or a date. The snapshot records ' +
      'no token; that is evidence, not proof, and the first farm step is always to verify.</p>';
    $('drawer').hidden = false;
    $('drawer').scrollTop = 0;
  }
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-slug]') : null;
    if (el) openDetail(el.getAttribute('data-slug'));
  });
  $('drawer-close').addEventListener('click', function () { $('drawer').hidden = true; });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') $('drawer').hidden = true;
  });

  $('foot').textContent =
    'Source: ' + R.source + '. Eligible means the snapshot records no token (gecko_id and ' +
    'symbol null) and the protocol is not a wrapped, staked, bridged, versioned or exchange ' +
    'product of a traded token; protocols whose token already trades are used only to fit and ' +
    'validate the model, never ranked. Implied values are this entry\u2019s claim under the stated ' +
    'model, with ranges widened by its held-out error. Farming carries smart-contract, bridge ' +
    'and opportunity-cost risk; amounts in the plans are sizing examples, not advice.';
})();
