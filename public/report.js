// Report: on-time % by day, shift, restroom and team member.
(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  const me = await RC.requireMe('manager');

  const params = new URLSearchParams(location.search);
  const from = el('input', { class: 'ch-input', type: 'date', value: params.get('from') || '' });
  const to = el('input', { class: 'ch-input', type: 'date', value: params.get('to') || '' });
  const run = el('button', { class: 'ch-btn', type: 'submit' }, 'Run report');
  const csv = el('a', { class: 'ch-btn ch-btn--secondary', href: '#' }, 'Download CSV');
  const out = el('div', {});
  const form = el('form', { class: 'rc-form-grid' },
    el('label', {}, el('span', { class: 'rc-label' }, 'From'), from),
    el('label', {}, el('span', { class: 'rc-label' }, 'To'), to),
    el('div', { class: 'rc-row' }, run, csv));

  app.append(
    RC.topbar('/report', me),
    el('h1', { class: 'ch-title' }, 'Restroom report'), el('div', { class: 'ch-rule' }),
    form, out);

  form.addEventListener('submit', (ev) => { ev.preventDefault(); load(); });

  const metric = (label, value, sub, navy) => el('div', { class: `ch-card ch-metric${navy ? ' ch-card--navy' : ''}` },
    el('span', { class: 'ch-label' }, label),
    el('span', { class: 'ch-stat' }, value),
    sub ? el('p', { class: 'ch-plan' }, sub) : null);
  const pctText = (v) => (v === null || v === undefined ? '\u2014' : `${v}%`);
  const word = (v) => (v === null || v === undefined ? '' : v >= 90 ? 'Good' : v >= 75 ? 'Watch' : 'Miss');
  const table = (heads, rows, numericFrom = 1) => el('div', { class: 'ch-tablewrap' },
    el('table', { class: 'ch-table' },
      el('thead', {}, el('tr', {}, heads.map((h, i) => el('th', { class: i >= numericFrom ? 'num' : null }, h)))),
      el('tbody', {}, rows)));

  async function load() {
    const q = new URLSearchParams();
    if (from.value) q.set('from', from.value);
    if (to.value) q.set('to', to.value);
    run.disabled = true;
    try {
      const r = await RC.api('/api/report?' + q);
      from.value = r.from; to.value = r.to;
      history.replaceState(null, '', `/report?from=${r.from}&to=${r.to}`);
      csv.href = `/api/export.csv?from=${r.from}&to=${r.to}`;
      render(r);
    } catch (e) {
      RC.toast(e.message, true);
    } finally {
      run.disabled = false;
    }
  }

  function render(r) {
    const s = r.summary;
    out.replaceChildren(
      el('p', { class: 'rc-sub', style: null }, r.label),
      el('div', { class: 'ch-grid' },
        metric('On time', pctText(s.onTime), word(s.onTime) ? `${word(s.onTime)} \u00b7 all restrooms` : 'No open hours yet', true),
        metric('Lunch', pctText(s.lunch), word(s.lunch)),
        metric('Dinner', pctText(s.dinner), word(s.dinner)),
        metric('Checks logged', String(s.checks), s.partial ? `${s.partial} partial` : 'All full resets'),
        metric('Guest reports', String(s.guestReports), `${s.teamIssues} flagged by team`),
        metric('Avg time to fix', s.avgFixMin === null ? '\u2014' : RC.dur(s.avgFixMin), 'From report to Mark fixed')),

      el('section', { class: 'rc-section' },
        el('h2', { class: 'ch-title' }, 'By restroom'), el('div', { class: 'ch-rule' }),
        table(['Restroom', 'On time', 'Lunch', 'Dinner'], r.restrooms.map((x) => el('tr', {},
          el('td', {}, x.name),
          el('td', { class: 'num' }, RC.pctCell(x.onTime)),
          el('td', { class: 'num' }, RC.pctCell(x.lunch)),
          el('td', { class: 'num' }, RC.pctCell(x.dinner)))))),

      el('section', { class: 'rc-section' },
        el('h2', { class: 'ch-title' }, 'By day'), el('div', { class: 'ch-rule' }),
        table(['Day', 'Restroom', 'On time', 'Lunch', 'Dinner', 'Longest gap', 'Checks'], r.days.flatMap((d) => {
          if (d.closed) return [el('tr', {}, el('td', {}, d.label), el('td', { colspan: '6', class: 'rc-muted' }, 'Closed'))];
          if (!d.restrooms.length) return [el('tr', {}, el('td', {}, d.label), el('td', { colspan: '6', class: 'rc-muted' }, 'Not open yet'))];
          return d.restrooms.map((x, i) => el('tr', {},
            el('td', {}, i === 0 ? d.label : ''),
            el('td', {}, x.name),
            el('td', { class: 'num' }, RC.pctCell(x.onTime)),
            el('td', { class: 'num' }, RC.pctCell(x.lunch)),
            el('td', { class: 'num' }, RC.pctCell(x.dinner)),
            el('td', { class: 'num' }, x.longestGapMin ? RC.dur(x.longestGapMin) : '\u2014'),
            el('td', { class: 'num' }, String(x.checks))));
        }))),

      el('section', { class: 'rc-section' },
        el('h2', { class: 'ch-title' }, 'By team member'), el('div', { class: 'ch-rule' }),
        r.people.length
          ? table(['Name', 'Checks', 'Partial', 'Issues flagged'], r.people.map((p) => el('tr', {},
            el('td', {}, p.name),
            el('td', { class: 'num' }, String(p.checks)),
            el('td', { class: 'num' }, String(p.partial)),
            el('td', { class: 'num' }, String(p.issues)))))
          : el('p', { class: 'rc-muted' }, 'No checks in this date range.')),

      el('p', { class: 'rc-fine' },
        '*On time is the share of check windows (every 30 minutes by default) with at least one logged check. A window that\u2019s still running doesn\u2019t count until it ends. Good is 90% and up, Watch is 75\u201389%, Miss is under 75%.'));
  }

  load();
})();
