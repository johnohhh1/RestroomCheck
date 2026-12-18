// Guest QR page: flag a problem in a couple of taps. No sign-in.
(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  const token = location.pathname.split('/')[2];
  let info;
  try {
    info = await RC.api('/api/guest/' + encodeURIComponent(token));
  } catch (e) {
    app.append(el('div', { class: 'rc-card' }, el('p', { class: 'rc-sub' }, e.message)));
    return;
  }
  RC.$('#room').textContent = `Chili\u2019s \u00b7 ${info.restroom} restroom`;

  let category = null;
  const sendBtn = el('button', { class: 'ch-btn rc-block', type: 'button', disabled: true }, 'Send');
  const choices = el('div', { class: 'rc-choices', role: 'radiogroup', 'aria-label': 'What needs attention' },
    info.options.map((label) => {
      const b = el('button', { class: 'rc-choice', type: 'button', role: 'radio', 'aria-checked': 'false' }, label);
      b.addEventListener('click', () => {
        category = label;
        choices.querySelectorAll('.rc-choice').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        sendBtn.disabled = false;
      });
      return b;
    }));
  const note = el('textarea', { class: 'ch-input', maxlength: '200', placeholder: 'Anything else we should know? (optional)', 'aria-label': 'Note' });

  sendBtn.addEventListener('click', async () => {
    sendBtn.disabled = true;
    sendBtn.textContent = 'Sending\u2026';
    try {
      await RC.api('/api/guest/' + encodeURIComponent(token), { method: 'POST', body: { category, note: note.value } });
      app.replaceChildren(el('div', { class: 'rc-card rc-done' },
        el('div', { class: 'rc-done-mark' }, RC.svg(RC.icons.check)),
        el('h2', { class: 'rc-h2' }, 'Thank you!'),
        el('p', { class: 'rc-sub' }, 'A manager has been notified and we\u2019re on it.')));
    } catch (e) {
      RC.toast(e.message, true);
      sendBtn.disabled = false;
      sendBtn.textContent = 'Send';
    }
  });

  app.append(
    el('div', { class: 'rc-card' },
      el('h2', { class: 'rc-h2' }, 'What needs attention?'),
      choices, note),
    sendBtn);
})();
