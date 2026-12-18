// Manager / host-stand board: live status, open issues, today's log.
(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  const me = await RC.requireMe();

  const statusLine = el('p', { class: 'rc-sub' });
  const rooms = el('div', { class: 'rc-rooms' });
  const issuesWrap = el('div', { class: 'rc-issues' });
  const issuesTitle = el('h2', { class: 'ch-title' }, 'Needs attention');
  const logBody = el('tbody');
  const soundBtn = el('button', { class: 'ch-btn ch-btn--secondary rc-small', type: 'button' }, 'Turn on alerts');
  const alertText = el('span', {}, 'Sound alerts are off on this screen.');

  app.append(
    RC.topbar('/board', me),
    el('div', { class: 'rc-title-row' },
      el('div', {}, el('h1', { class: 'ch-title' }, 'Right now'), el('div', { class: 'ch-rule' }))),
    statusLine,
    el('div', { class: 'rc-alertbar' }, alertText, soundBtn),
    rooms,
    el('section', { class: 'rc-section' }, issuesTitle, el('div', { class: 'ch-rule' }), issuesWrap),
    el('section', { class: 'rc-section' },
      el('h2', { class: 'ch-title' }, 'Today\u2019s log'), el('div', { class: 'ch-rule' }),
      el('div', { class: 'ch-tablewrap' },
        el('table', { class: 'ch-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Time'), el('th', {}, 'Restroom'), el('th', {}, 'Team member'), el('th', {}, 'Reset'))),
          logBody))));

  // ---- alerts (sound + desktop notification) for this screen
  let audio = null;
  let alertsOn = false;
  soundBtn.addEventListener('click', async () => {
    if (alertsOn) {
      alertsOn = false;
      soundBtn.textContent = 'Turn on alerts';
      alertText.textContent = 'Sound alerts are off on this screen.';
      return;
    }
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); await audio.resume(); } catch { audio = null; }
    if ('Notification' in window && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch { /* ignore */ }
    }
    alertsOn = true;
    soundBtn.textContent = 'Turn off alerts';
    alertText.replaceChildren(el('strong', {}, 'Alerts on. '), 'This screen chimes when a restroom hits Miss or a new issue comes in.');
    chime();
  });
  function chime() {
    if (!audio) return;
    const t = audio.currentTime;
    [0, 0.22].forEach((d, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine';
      o.frequency.value = i ? 660 : 880;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.35, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.2);
      o.connect(g).connect(audio.destination);
      o.start(t + d);
      o.stop(t + d + 0.22);
    });
  }
  function alertUser(title, body) {
    if (!alertsOn) return;
    chime();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      try { new Notification(title, { body }); } catch { /* ignore */ }
    }
  }

  // ---- data + rendering
  let data = null;
  let fetchedAt = 0;
  let firstLoad = true;
  const seenIssues = new Set();
  const lastStatus = new Map();

  function liveStatus(r) {
    if (r.status === 'closed') return { status: 'closed', mins: null };
    const since = r.since + (Date.now() - fetchedAt);
    const t = data.thresholds;
    const mins = RC.mins(since);
    const status = since <= t.watch * 60000 ? 'good' : since <= t.miss * 60000 ? 'watch' : 'miss';
    return { status, mins };
  }

  function renderRooms() {
    const t = data.thresholds;
    if (data.open) {
      statusLine.textContent = `Open until ${RC.time(data.window.end)} \u00b7 Checks every ${t.interval} min \u00b7 Watch after ${t.watch} min, Miss after ${t.miss} min`;
    } else {
      statusLine.textContent = data.nextOpen ? `Closed \u00b7 Opens ${new Date(data.nextOpen).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Closed';
    }
    if (!data.restrooms.length) {
      rooms.replaceChildren(el('div', { class: 'ch-callout' }, 'No restrooms set up yet. Add them on the Admin page.'));
      return;
    }
    rooms.replaceChildren(...data.restrooms.map((r) => {
      const live = liveStatus(r);
      const prev = lastStatus.get(r.id);
      if (!firstLoad && live.status === 'miss' && prev && prev !== 'miss') alertUser(`${r.name} restroom is overdue`, `No check in ${live.mins} min.`);
      lastStatus.set(r.id, live.status);
      const overdueBy = live.mins !== null ? live.mins - t.interval : 0;
      return el('article', { class: `rc-room rc-room--${live.status}` },
        el('div', { class: 'rc-spread' }, el('h3', { class: 'rc-name' }, r.name), RC.statusChip(live.status)),
        live.status === 'closed'
          ? el('span', { class: 'ch-stat' }, 'Closed')
          : [el('span', { class: 'ch-label', style: null }, 'Since last check'), el('span', { class: 'ch-stat' }, live.mins < 1 ? 'Just now' : RC.dur(live.mins))],
        live.status !== 'closed'
          ? el('p', { class: 'rc-meta' }, overdueBy > 0
            ? el('span', { class: live.status === 'miss' ? 'rc-due-miss' : 'rc-due-watch' }, `Overdue by ${RC.dur(overdueBy)}`)
            : `Next due by ${RC.time(r.dueAt)}`)
          : null,
        el('p', { class: 'rc-meta' }, r.last ? `Last: ${RC.time(r.last)}${r.lastBy ? ' \u00b7 ' + r.lastBy : ''}` : 'No checks logged yet'),
        el('p', { class: 'rc-meta' }, `Today: ${r.onTimeToday === null ? '\u2014' : r.onTimeToday + '% on time'} \u00b7 ${r.checksToday} check${r.checksToday === 1 ? '' : 's'}`),
        r.openIssues ? el('p', { class: 'rc-meta rc-due-miss' }, `${r.openIssues} open issue${r.openIssues === 1 ? '' : 's'}`) : null);
    }));
  }

  function renderIssues() {
    issuesTitle.textContent = data.issues.length ? `Needs attention (${data.issues.length})` : 'Needs attention';
    let fresh = null;
    for (const i of data.issues) {
      if (!seenIssues.has(i.id)) { if (!firstLoad) fresh = i; seenIssues.add(i.id); }
    }
    if (fresh) alertUser(`${fresh.source === 'guest' ? 'Guest report' : 'Team report'}: ${fresh.restroom}`, fresh.category);
    if (!data.issues.length) {
      issuesWrap.replaceChildren(el('div', { class: 'ch-catch' }, 'All clear. No open issues.'));
      return;
    }
    issuesWrap.replaceChildren(...data.issues.map((i) => {
      const resolve = me.role === 'manager'
        ? el('button', { class: 'ch-btn ch-btn--secondary rc-small', type: 'button' }, 'Mark fixed')
        : null;
      if (resolve) {
        resolve.addEventListener('click', async () => {
          resolve.disabled = true;
          try {
            await RC.api(`/api/issues/${i.id}/resolve`, { method: 'POST' });
            RC.toast('Marked fixed.');
            await refresh();
          } catch (e) { RC.toast(e.message, true); resolve.disabled = false; }
        });
      }
      return el('article', { class: 'rc-issue' },
        el('div', {},
          el('div', { class: 'rc-row' },
            el('span', { class: i.source === 'guest' ? 'ch-chip ch-chip--bad' : 'ch-chip' }, i.source === 'guest' ? 'Guest' : 'Team'),
            el('span', { class: 'rc-muted' }, `${i.restroom} \u00b7 ${RC.time(i.at)} (${RC.ago(i.at)})`)),
          el('h3', {}, i.category),
          i.note ? el('p', {}, `\u201c${i.note}\u201d`) : null,
          i.by ? el('p', { class: 'rc-muted' }, `Flagged by ${i.by}`) : null,
          i.hasPhoto ? el('img', { src: `/api/photo/${i.id}`, alt: `Photo of ${i.category}`, loading: 'lazy', onclick: (ev) => RC.viewPhoto(ev.currentTarget.src) }) : null),
        resolve);
    }));
  }

  function renderLog() {
    if (!data.log.length) {
      logBody.replaceChildren(el('tr', {}, el('td', { colspan: '4', class: 'rc-muted' }, 'No checks logged yet today.')));
      return;
    }
    logBody.replaceChildren(...data.log.map((c) => el('tr', {},
      el('td', {}, RC.time(c.ts)),
      el('td', {}, c.restroom),
      el('td', {}, c.by),
      el('td', { class: 'wrap' }, c.complete
        ? el('span', { class: 'ch-status' }, el('span', { class: 'ch-dot ch-dot--good' }), 'Full')
        : el('span', { class: 'ch-status' }, el('span', { class: 'ch-dot ch-dot--watch' }), `Partial \u00b7 missed: ${c.missed.join(', ')}`)))));
  }

  async function refresh() {
    try {
      data = await RC.api('/api/board');
      fetchedAt = Date.now();
      renderRooms();
      renderIssues();
      renderLog();
      firstLoad = false;
    } catch (e) {
      if (e.status === 401) { location.replace('/?next=/board'); return; }
      RC.toast(e.message, true);
    }
  }

  await refresh();
  setInterval(refresh, 20000);
  setInterval(() => { if (data) renderRooms(); }, 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
