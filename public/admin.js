// Admin: team logins, restrooms + QR codes, hours, checklist, phone alerts.
(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  const me = await RC.requireMe('manager');
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const teamBody = el('tbody');
  const roomBody = el('tbody');
  const pinNote = el('div', { hidden: true });
  let data;

  // ---------- Team
  const newName = el('input', { class: 'ch-input', type: 'text', maxlength: '40', placeholder: 'First and last name' });
  const newRole = el('select', { class: 'ch-select' }, el('option', { value: 'team' }, 'Team (4-digit PIN)'), el('option', { value: 'manager' }, 'Manager (6-digit PIN)'));
  const newPin = el('input', { class: 'ch-input', type: 'text', inputmode: 'numeric', maxlength: '6', placeholder: 'Leave blank to auto-pick' });
  const addMemberBtn = el('button', { class: 'ch-btn ch-btn--secondary', type: 'submit' }, 'Add to team');
  const memberForm = el('form', { class: 'rc-form-grid' },
    el('label', {}, el('span', { class: 'rc-label' }, 'Name'), newName),
    el('label', {}, el('span', { class: 'rc-label' }, 'Role'), newRole),
    el('label', {}, el('span', { class: 'rc-label' }, 'PIN'), newPin),
    el('div', {}, addMemberBtn));
  memberForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    addMemberBtn.disabled = true;
    try {
      const r = await RC.api('/api/admin/members', { method: 'POST', body: { name: newName.value, role: newRole.value, pin: newPin.value } });
      showPin(r.name, r.pin);
      newName.value = ''; newPin.value = '';
      await reload();
    } catch (e) { RC.toast(e.message, true); }
    addMemberBtn.disabled = false;
  });

  function showPin(name, pin) {
    pinNote.className = 'ch-callout';
    pinNote.replaceChildren(
      el('span', { class: 'rc-label' }, `PIN for ${name}`),
      el('div', { class: 'rc-pinshow' }, pin),
      el('p', { class: 'rc-fine' }, 'Give it to them now. It won\u2019t be shown again, but you can always reset it.'));
    pinNote.hidden = false;
    pinNote.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function memberAction(m, body, okMsg) {
    try {
      const r = await RC.api(`/api/admin/members/${m.id}`, { method: 'POST', body });
      if (r.pin) showPin(r.name, r.pin); else if (okMsg) RC.toast(okMsg);
      await reload();
    } catch (e) { RC.toast(e.message, true); }
  }

  function renderTeam() {
    teamBody.replaceChildren(...data.members.map((m) => el('tr', {},
      el('td', {}, m.name, m.id === me.id ? el('span', { class: 'rc-muted' }, ' (you)') : null),
      el('td', {}, m.role === 'manager' ? 'Manager' : 'Team'),
      el('td', {}, m.active ? el('span', { class: 'ch-status' }, el('span', { class: 'ch-dot ch-dot--good' }), 'Active') : el('span', { class: 'rc-muted' }, 'Off')),
      el('td', {}, el('div', { class: 'rc-row' },
        el('button', { class: 'ch-btn ch-btn--secondary rc-small', type: 'button', onclick: () => memberAction(m, { action: 'reset' }) }, 'New PIN'),
        el('button', { class: 'ch-btn ch-btn--ghost rc-small', type: 'button', onclick: () => memberAction(m, { action: 'role', role: m.role === 'manager' ? 'team' : 'manager' }) },
          m.role === 'manager' ? 'Make team' : 'Make manager'),
        m.id !== me.id
          ? el('button', { class: 'ch-btn ch-btn--ghost rc-small', type: 'button', onclick: () => memberAction(m, { action: m.active ? 'deactivate' : 'activate' }, m.active ? `${m.name} turned off.` : `${m.name} turned back on.`) },
            m.active ? 'Turn off' : 'Turn on')
          : null)))));
  }

  // ---------- Restrooms
  const newRoom = el('input', { class: 'ch-input', type: 'text', maxlength: '40', placeholder: 'e.g. Family restroom' });
  const roomForm = el('form', { class: 'rc-form-grid' },
    el('label', {}, el('span', { class: 'rc-label' }, 'Add a restroom'), newRoom),
    el('div', {}, el('button', { class: 'ch-btn ch-btn--secondary', type: 'submit' }, 'Add restroom')));
  roomForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await RC.api('/api/admin/restrooms', { method: 'POST', body: { name: newRoom.value } });
      newRoom.value = '';
      RC.toast('Restroom added. Print its QR codes.');
      await reload();
    } catch (e) { RC.toast(e.message, true); }
  });
  async function roomAction(r, body, msg) {
    try {
      await RC.api(`/api/admin/restrooms/${r.id}`, { method: 'POST', body });
      if (msg) RC.toast(msg);
      await reload();
    } catch (e) { RC.toast(e.message, true); }
  }
  function renderRooms() {
    roomBody.replaceChildren(...data.restrooms.map((r) => {
      const name = el('input', { class: 'ch-input', type: 'text', maxlength: '40', value: r.name, 'aria-label': 'Restroom name' });
      return el('tr', {},
        el('td', { class: 'wrap' }, el('div', { class: 'rc-row' }, name,
          el('button', { class: 'ch-btn ch-btn--secondary rc-small', type: 'button', onclick: () => roomAction(r, { action: 'rename', name: name.value }, 'Saved.') }, 'Save name'))),
        el('td', {}, r.active ? 'Active' : el('span', { class: 'rc-muted' }, 'Off')),
        el('td', {}, el('div', { class: 'rc-row' },
          el('a', { class: 'ch-btn ch-btn--ghost rc-small', href: `/r/${r.team_token}`, target: '_blank', rel: 'noopener' }, 'Open team page'),
          el('button', { class: 'ch-btn ch-btn--ghost rc-small', type: 'button', onclick: () => roomAction(r, { action: 'rotate-team' }, 'New team QR made. Print it and swap the old one.') }, 'New team QR'),
          el('button', { class: 'ch-btn ch-btn--ghost rc-small', type: 'button', onclick: () => roomAction(r, { action: 'rotate-guest' }, 'New guest QR made. Print it and swap the old one.') }, 'New guest QR'),
          el('button', { class: 'ch-btn ch-btn--ghost rc-small', type: 'button', onclick: () => roomAction(r, { action: r.active ? 'deactivate' : 'activate' }) }, r.active ? 'Turn off' : 'Turn on'))));
    }));
  }

  // ---------- Settings
  const hourInputs = DAYS.map(() => ({
    open: el('input', { class: 'ch-input', type: 'time', step: '1800' }),
    close: el('input', { class: 'ch-input', type: 'time', step: '1800' }),
    closed: el('input', { type: 'checkbox' }),
  }));
  const num = (min, max) => el('input', { class: 'ch-input', type: 'number', min: String(min), max: String(max), step: '1' });
  const interval = num(10, 120), watch = num(5, 180), miss = num(10, 240), repeat = num(10, 240);
  const split = el('input', { class: 'ch-input', type: 'time' });
  const items = el('textarea', { class: 'ch-input', rows: '7', 'aria-label': 'Checklist items, one per line' });
  const alertsOn = el('input', { type: 'checkbox' });
  const ntfy = el('input', { class: 'ch-input', type: 'url', placeholder: 'https://ntfy.sh/your-private-topic' });
  const makeTopic = el('button', { class: 'ch-btn ch-btn--ghost rc-small', type: 'button' }, 'Make me a private link');
  const testBtn = el('button', { class: 'ch-btn ch-btn--secondary rc-small', type: 'button' }, 'Send test alert');
  const saveBtn = el('button', { class: 'ch-btn', type: 'submit' }, 'Save settings');

  makeTopic.addEventListener('click', () => {
    const rnd = [...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
    ntfy.value = `https://ntfy.sh/chilis605-rr-${rnd}`;
    RC.toast('Link made. Save settings, then subscribe to it in the ntfy app.');
  });
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    try { await RC.api('/api/admin/test-alert', { method: 'POST' }); RC.toast('Test alert sent. Check your phone.'); }
    catch (e) { RC.toast(e.message, true); }
    testBtn.disabled = false;
  });

  function fillSettings(s) {
    DAYS.forEach((_, d) => {
      const h = s.hours[d] || s.hours[String(d)] || { open: '11:00', close: '00:00', closed: false };
      hourInputs[d].open.value = h.open;
      hourInputs[d].close.value = h.close;
      hourInputs[d].closed.checked = !!h.closed;
    });
    interval.value = s.interval; watch.value = s.watch_after; miss.value = s.miss_after; repeat.value = s.repeat_after;
    split.value = s.shift_split;
    items.value = s.items.join('\n');
    alertsOn.checked = s.alerts_on;
    ntfy.value = s.ntfy_url;
  }

  const settingsForm = el('form', {},
    el('section', { class: 'rc-section' },
      el('h2', { class: 'ch-title' }, 'Hours & timing'), el('div', { class: 'ch-rule' }),
      el('p', { class: 'rc-sub' }, 'Checks only count while you\u2019re open. A close of 00:00 means midnight.'),
      el('div', { class: 'rc-hours' },
        el('span', { class: 'rc-label' }, 'Day'), el('span', { class: 'rc-label' }, 'Open'), el('span', { class: 'rc-label' }, 'Close'), el('span', { class: 'rc-label' }, ''),
        DAYS.map((d, i) => [el('strong', {}, d), hourInputs[i].open, hourInputs[i].close,
          el('label', { class: 'rc-check' }, hourInputs[i].closed, 'Closed')])),
      el('div', { class: 'rc-form-grid', style: null },
        el('label', {}, el('span', { class: 'rc-label' }, 'Check every (min)'), interval),
        el('label', {}, el('span', { class: 'rc-label' }, 'Watch after (min)'), watch),
        el('label', {}, el('span', { class: 'rc-label' }, 'Miss + alert after (min)'), miss),
        el('label', {}, el('span', { class: 'rc-label' }, 'Repeat alert every (min)'), repeat),
        el('label', {}, el('span', { class: 'rc-label' }, 'Lunch ends at'), split))),

    el('section', { class: 'rc-section' },
      el('h2', { class: 'ch-title' }, 'Checklist'), el('div', { class: 'ch-rule' }),
      el('p', { class: 'rc-sub' }, 'One item per line. Keep each one short. The team taps every item before they can log a reset.'),
      items),

    el('section', { class: 'rc-section' },
      el('h2', { class: 'ch-title' }, 'Phone alerts'), el('div', { class: 'ch-rule' }),
      el('ol', { class: 'rc-sub' },
        el('li', {}, 'Tap \u201cMake me a private link\u201d and save settings.'),
        el('li', {}, 'Each manager installs the free ntfy app (iPhone or Android).'),
        el('li', {}, 'In the app, tap +, and subscribe to the same link.'),
        el('li', {}, 'Tap \u201cSend test alert\u201d to check it.')),
      el('label', { class: 'rc-check' }, alertsOn, 'Send alerts for overdue restrooms and new issues'),
      el('div', { class: 'rc-stack' },
        el('label', {}, el('span', { class: 'rc-label' }, 'Alert link'), ntfy),
        el('div', { class: 'rc-row' }, makeTopic, testBtn)),
      el('p', { class: 'rc-fine' }, '*Anyone with the link can read alerts, so keep it private. Alerts only say which restroom and what\u2019s wrong, never guest info.')),

    el('div', { class: 'rc-section' }, saveBtn));

  settingsForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const hours = {};
    DAYS.forEach((_, d) => { hours[d] = { open: hourInputs[d].open.value, close: hourInputs[d].close.value, closed: hourInputs[d].closed.checked }; });
    saveBtn.disabled = true;
    try {
      const r = await RC.api('/api/admin/settings', {
        method: 'POST',
        body: {
          hours, interval: interval.value, watch_after: watch.value, miss_after: miss.value, repeat_after: repeat.value,
          shift_split: split.value, items: items.value.split('\n'), alerts_on: alertsOn.checked, ntfy_url: ntfy.value,
        },
      });
      fillSettings(r.settings);
      RC.toast('Settings saved.');
    } catch (e) { RC.toast(e.message, true); }
    saveBtn.disabled = false;
  });

  // ---------- Page
  const welcome = new URLSearchParams(location.search).get('welcome');
  app.append(
    RC.topbar('/admin', me),
    el('h1', { class: 'ch-title' }, 'Admin'), el('div', { class: 'ch-rule' }),
    ...(welcome ? [el('div', { class: 'ch-callout' }, el('strong', {}, 'You\u2019re set up. '), 'Next: add your team, print the QR codes, and turn on phone alerts.')] : []),
    pinNote,
    el('section', { class: 'rc-section' },
      el('h2', { class: 'ch-title' }, 'Team'), el('div', { class: 'ch-rule' }),
      el('p', { class: 'rc-sub' }, 'Hosts and bussers get a 4-digit PIN. Managers get 6 digits and can see reports and settings.'),
      memberForm,
      el('div', { class: 'ch-tablewrap rc-section', style: null },
        el('table', { class: 'ch-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Name'), el('th', {}, 'Role'), el('th', {}, 'Status'), el('th', {}, ''))),
          teamBody))),
    el('section', { class: 'rc-section' },
      el('div', { class: 'rc-spread' },
        el('div', {}, el('h2', { class: 'ch-title' }, 'Restrooms'), el('div', { class: 'ch-rule' })),
        el('a', { class: 'ch-btn ch-btn--secondary', href: '/print' }, 'Print QR codes')),
      el('p', { class: 'rc-sub' }, 'If a team QR gets photographed or passed around, make a new one and reprint. The old code stops working.'),
      roomForm,
      el('div', { class: 'ch-tablewrap rc-section' },
        el('table', { class: 'ch-table' },
          el('thead', {}, el('tr', {}, el('th', {}, 'Name'), el('th', {}, 'Status'), el('th', {}, ''))),
          roomBody))),
    settingsForm);

  async function reload() {
    data = await RC.api('/api/admin');
    renderTeam();
    renderRooms();
  }
  try {
    await reload();
    fillSettings(data.settings);
  } catch (e) { RC.toast(e.message, true); }
})();
