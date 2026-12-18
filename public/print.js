// Printable QR cards: one TEAM card (inside the restroom) and one GUEST card per restroom.
(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  const me = await RC.requireMe('manager');
  let data;
  try { data = await RC.api('/api/admin'); } catch (e) { app.append(el('div', { class: 'ch-action' }, e.message)); return; }
  const every = data.settings.interval;

  function qrSvg(url) {
    const qr = window.qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    // Library output is plain SVG built from our own URL (letters, digits, - and _ only).
    return RC.svg(qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true }));
  }

  const rooms = data.restrooms.filter((r) => r.active);
  const sheet = el('div', { class: 'rc-print-grid' }, rooms.flatMap((r) => {
    const teamUrl = `${location.origin}/r/${r.team_token}`;
    const guestUrl = `${location.origin}/g/${r.guest_token}`;
    return [
      el('article', { class: 'rc-qr-card' },
        el('span', { class: 'rc-qr-eyebrow' }, `Team only \u00b7 ${r.name}`),
        el('h2', { class: 'rc-qr-title' }, 'Log a reset'),
        el('div', { class: 'rc-qr' }, qrSvg(teamUrl)),
        el('p', { class: 'rc-qr-text' }, `Scan, tap each item, log it. Every ${every} minutes.`)),
      el('article', { class: 'rc-qr-card' },
        el('span', { class: 'rc-qr-eyebrow' }, `${r.name} restroom`),
        el('h2', { class: 'rc-qr-title' }, 'Something not right?'),
        el('div', { class: 'rc-qr' }, qrSvg(guestUrl)),
        el('p', { class: 'rc-qr-text' }, 'Scan to let a manager know. We\u2019ll take care of it right away.')),
    ];
  }));

  app.append(
    el('div', { class: 'rc-noprint' },
      RC.topbar('/admin', me),
      el('div', { class: 'rc-spread' },
        el('div', {}, el('h1', { class: 'ch-title' }, 'QR codes'), el('div', { class: 'ch-rule' })),
        el('button', { class: 'ch-btn', type: 'button', onclick: () => window.print() }, 'Print')),
      el('p', { class: 'rc-sub' }, 'Put the TEAM card inside each restroom where guests won\u2019t focus on it, like next to the paper log. The GUEST card can go on the back of the door. Cut on the borders.')),
    rooms.length ? sheet : el('div', { class: 'ch-callout' }, 'No active restrooms. Add one on the Admin page.'));
})();
