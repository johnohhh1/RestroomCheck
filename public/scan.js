// Team QR page: sign in once per shift, tap through the reset, log it.
(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  const roomEl = RC.$('#room');
  const subEl = RC.$('#heroSub');
  const token = location.pathname.split('/')[2];

  let info = null;
  let done = new Set();
  let view = 'check';
  let result = null;

  async function load() {
    try {
      info = await RC.api('/api/scan/' + encodeURIComponent(token));
    } catch (e) {
      roomEl.textContent = 'Code not found';
      subEl.textContent = '';
      app.replaceChildren(el('div', { class: 'ch-action' }, e.message));
      return;
    }
    roomEl.textContent = info.restroom;
    document.title = `${info.restroom} \u00b7 Restroom Check`;
    view = info.me ? 'check' : 'login';
    if (info.me) RC.push.sync().catch(() => {});
    render();
  }

  function setSub() {
    if (!info.me) subEl.textContent = 'Sign in once. This phone remembers you for the shift.';
    else if (info.last) subEl.textContent = `Last reset ${RC.time(info.last.ts)} by ${info.last.by} \u00b7 ${RC.ago(info.last.ts)}`;
    else subEl.textContent = 'No resets logged here yet.';
  }

  function footer() {
    return el('div', {},
      reminders(),
      el('p', { class: 'rc-fine rc-center' },
        `Signed in as ${info.me.name} \u00b7 `,
        el('button', { class: 'rc-link', type: 'button', onclick: switchUser }, 'Not you? Switch')));
  }

  // Heads-up on this phone when a restroom is coming due (while on shift)
  function reminders() {
    const line = el('div', { class: 'rc-center rc-reminders' });
    if (!RC.push.supported() || RC.push.needsInstall() || RC.push.blocked()) return line;
    RC.push.current().then((sub) => {
      if (sub) {
        line.replaceChildren(el('p', { class: 'rc-fine' }, 'Reminders are on for this phone \u00b7 ',
          el('button', { class: 'rc-link', type: 'button', onclick: async () => { await RC.push.disable().catch(() => {}); RC.toast('Reminders are off.'); render(); } }, 'Turn off')));
      } else {
        const b = el('button', { class: 'ch-btn ch-btn--secondary rc-small', type: 'button' }, 'Get reminders on this phone');
        b.addEventListener('click', async () => {
          b.disabled = true;
          try { await RC.push.enable(); RC.toast('Reminders are on. You\u2019ll get a heads-up when a restroom is coming due.'); }
          catch (e) { RC.toast(e.message, true); }
          render();
        });
        line.replaceChildren(b);
      }
    }).catch(() => {});
    return line;
  }

  async function switchUser() {
    try { await RC.push.disable(); } catch { /* ignore */ }
    try { await RC.api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    done = new Set();
    await load();
  }

  function render() {
    setSub();
    app.replaceChildren(({ login, check, issue, done: doneView, flagged })[view]());
  }

  function login() {
    return RC.pinForm({
      title: 'Enter the team PIN',
      sub: 'Then tap your name. This phone remembers you for the shift.',
      onDone: () => load(),
    });
  }

  function check() {
    const total = info.items.length;
    const progress = el('p', { class: 'rc-progress', 'aria-live': 'polite' });
    const logBtn = el('button', { class: 'ch-btn rc-block', type: 'button', onclick: logReset }, 'Log reset');
    const update = () => {
      progress.textContent = done.size === total ? 'All set. Log it!' : `${done.size} of ${total} done. Tap each one as you finish it.`;
      logBtn.disabled = done.size !== total;
    };
    const list = el('ul', { class: 'rc-items' }, info.items.map((text, i) => {
      const b = el('button', { class: 'rc-item', type: 'button', 'aria-pressed': String(done.has(i)) },
        el('span', { class: 'rc-box' }, RC.svg(RC.icons.check)),
        el('span', {}, text));
      b.addEventListener('click', () => {
        if (done.has(i)) done.delete(i); else done.add(i);
        b.setAttribute('aria-pressed', String(done.has(i)));
        update();
      });
      return el('li', {}, b);
    }));
    update();
    return el('div', {},
      progress, list,
      el('div', { class: 'rc-stack' },
        logBtn,
        el('button', { class: 'ch-btn ch-btn--secondary rc-block', type: 'button', onclick: () => { view = 'issue'; render(); } }, 'Something\u2019s wrong')),
      footer());
  }

  async function logReset(ev) {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      result = await RC.api(`/api/scan/${encodeURIComponent(token)}/check`, { method: 'POST', body: { items: [...done] } });
      info.last = { ts: result.ts, by: info.me.name.split(/\s+/)[0] };
      done = new Set();
      view = 'done';
      render();
      if (navigator.vibrate) navigator.vibrate(60);
    } catch (e) {
      RC.toast(e.message, true);
      if (e.status === 401) return load();
      btn.disabled = false;
    }
  }

  function issue() {
    let category = null;
    let photo = null;
    const choices = el('div', { class: 'rc-choices', role: 'radiogroup', 'aria-label': 'What\u2019s wrong' },
      info.issues.map((label) => {
        const b = el('button', { class: 'rc-choice', type: 'button', role: 'radio', 'aria-checked': 'false' }, label);
        b.addEventListener('click', () => {
          category = label;
          choices.querySelectorAll('.rc-choice').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
          sendBtn.disabled = false;
        });
        return b;
      }));
    const note = el('textarea', { class: 'ch-input', maxlength: '300', placeholder: 'Add a note (optional)', 'aria-label': 'Note' });
    const preview = el('img', { class: 'rc-photo-preview', alt: 'Photo to send', hidden: true });
    const file = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
    const photoBtn = el('button', { class: 'ch-btn ch-btn--secondary rc-block', type: 'button', onclick: () => file.click() }, 'Add a photo (optional)');
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      photoBtn.disabled = true;
      photoBtn.textContent = 'Getting photo\u2026';
      try {
        photo = await RC.compressPhoto(f);
        preview.src = photo;
        preview.hidden = false;
        photoBtn.textContent = 'Change photo';
      } catch {
        RC.toast('That photo didn\u2019t load. Try again or skip it.', true);
        photoBtn.textContent = 'Add a photo (optional)';
      } finally {
        photoBtn.disabled = false;
      }
    });
    const sendBtn = el('button', { class: 'ch-btn rc-block', type: 'button', disabled: true }, 'Send to manager');
    sendBtn.addEventListener('click', async () => {
      sendBtn.disabled = true;
      sendBtn.textContent = 'Sending\u2026';
      try {
        result = await RC.api(`/api/scan/${encodeURIComponent(token)}/issue`, {
          method: 'POST', body: { category, note: note.value, photo, items: [...done] },
        });
        if (result.loggedCheck) info.last = { ts: result.ts, by: info.me.name.split(/\s+/)[0] };
        done = new Set();
        view = 'flagged';
        render();
      } catch (e) {
        RC.toast(e.message, true);
        if (e.status === 401) return load();
        sendBtn.disabled = false;
        sendBtn.textContent = 'Send to manager';
      }
    });
    return el('div', {},
      el('div', { class: 'rc-card' },
        el('h2', { class: 'rc-h2' }, 'What\u2019s wrong?'),
        el('p', { class: 'rc-sub' }, 'The manager on duty gets this right away.'),
        choices, note, el('div', { class: 'rc-stack' }, photoBtn, file, preview),
        done.size ? el('p', { class: 'rc-fine' }, `The ${done.size} item${done.size === 1 ? '' : 's'} you already tapped will be logged too.`) : null),
      sendBtn,
      el('p', { class: 'rc-center' },
        el('button', { class: 'ch-btn ch-btn--ghost', type: 'button', onclick: () => { view = 'check'; render(); } }, 'Back to checklist')),
      footer());
  }

  function doneMark() {
    return el('div', { class: 'rc-done-mark' }, RC.svg(RC.icons.check));
  }

  function doneView() {
    return el('div', {},
      el('div', { class: 'rc-card rc-done' },
        doneMark(),
        el('h2', { class: 'rc-h2' }, 'Reset logged'),
        el('p', { class: 'rc-big' }, RC.time(result.ts)),
        el('p', { class: 'rc-sub' }, `Thanks, ${info.me.name.split(/\s+/)[0]}! Next check is due by ${RC.time(result.nextDue)}.`)),
      el('button', { class: 'ch-btn ch-btn--secondary rc-block', type: 'button', onclick: () => { view = 'check'; render(); } }, 'Done'),
      footer());
  }

  function flagged() {
    return el('div', {},
      el('div', { class: 'rc-card rc-done' },
        doneMark(),
        el('h2', { class: 'rc-h2' }, 'Manager notified'),
        el('p', { class: 'rc-sub' }, result.loggedCheck
          ? 'Thanks for flagging it. The items you finished were logged too.'
          : 'Thanks for flagging it. Come back and log the reset once it\u2019s handled.')),
      el('button', { class: 'ch-btn ch-btn--secondary rc-block', type: 'button', onclick: () => { view = 'check'; render(); } }, 'Back to checklist'),
      footer());
  }

  await load();
  // Keep the "last reset ... ago" line fresh if the page stays open
  setInterval(() => { if (info && info.me) setSub(); }, 30000);
})();
