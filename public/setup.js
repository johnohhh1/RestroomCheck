// First-time setup: four plain steps to create the first manager login.
(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  try {
    const { needsSetup } = await RC.api('/api/setup-status');
    if (!needsSetup) {
      app.append(el('div', { class: 'rc-card rc-stack' },
        el('h2', { class: 'rc-h2' }, 'Already set up'),
        el('p', { class: 'rc-sub' }, 'A manager login already exists. Sign in with your PIN.'),
        el('a', { class: 'ch-btn rc-block', href: '/' }, 'Go to sign in')));
      return;
    }
  } catch (e) {
    app.append(el('div', { class: 'ch-action' }, e.message));
    return;
  }

  // One numbered step: big label, a line of help, the box, and a spot for an error under it.
  const step = (n, label, help, control) => {
    const err = el('p', { class: 'rc-err', role: 'alert', hidden: true });
    const node = el('div', { class: 'rc-step' },
      el('span', { class: 'rc-step-num', 'aria-hidden': 'true' }, String(n)),
      el('div', {},
        el('label', { class: 'rc-step-label', for: control.id }, label),
        el('p', { class: 'rc-help' }, help),
        control.wrap || control,
        err));
    return { node, err };
  };
  const plain = (id, placeholder, max) => el('input', {
    id, class: 'ch-input', type: 'text', maxlength: String(max), placeholder,
    autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });

  const code = plain('setup-code', 'rr605-xxxxxx', 60);
  const name = plain('your-name', 'First and last name', 40);
  name.setAttribute('autocapitalize', 'words');
  const pin1 = RC.pinInput({ id: 'pin-1', label: 'New PIN', placeholder: '6 numbers', visible: true });
  const pin2 = RC.pinInput({ id: 'pin-2', label: 'PIN again', placeholder: '6 numbers', visible: true });

  const s1 = step(1, 'Setup code', 'The one-time code from the install. You only need it today.', code);
  const s2 = step(2, 'Your name', 'This is how you show up on the board and reports.', name);
  const s3 = step(3, 'Pick your manager PIN', 'Exactly 6 numbers. You\u2019ll use it to sign in from now on.', pin1);
  const s4 = step(4, 'Type the PIN again', 'Just to make sure it\u2019s right.', pin2);
  const match = el('p', { class: 'rc-help', 'aria-live': 'polite' });
  s4.node.lastChild.append(match);

  const updateMatch = () => {
    const a = pin1.input.value, b = pin2.input.value;
    if (!b) { match.textContent = ''; return; }
    match.textContent = a === b && a.length === 6 ? '\u2713 PINs match' : a === b ? 'Needs to be 6 numbers' : 'Doesn\u2019t match yet';
    match.className = 'rc-help ' + (a === b && a.length === 6 ? 'rc-ok' : 'rc-warn');
  };
  pin1.input.addEventListener('input', updateMatch);
  pin2.input.addEventListener('input', updateMatch);

  const btn = el('button', { class: 'ch-btn rc-block', type: 'submit' }, 'Create my login');
  const form = el('form', { class: 'rc-card rc-steps', novalidate: true },
    s1.node, s2.node, s3.node, s4.node, btn,
    el('p', { class: 'rc-fine' }, 'The Men\u2019s and Women\u2019s restrooms are added for you. Next you\u2019ll add your team.'));

  const clearErrors = () => [s1, s2, s3, s4].forEach((s) => { s.err.hidden = true; });
  const fail = (s, msg, focus) => { s.err.textContent = msg; s.err.hidden = false; focus.focus(); };

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearErrors();
    if (!code.value.trim()) return fail(s1, 'Enter the setup code.', code);
    if (!name.value.trim()) return fail(s2, 'Enter your name.', name);
    if (!/^\d{6}$/.test(pin1.input.value)) return fail(s3, 'Your PIN needs to be exactly 6 numbers.', pin1.input);
    if (pin1.input.value !== pin2.input.value) return fail(s4, 'The two PINs don\u2019t match.', pin2.input);
    btn.disabled = true;
    btn.textContent = 'Setting up\u2026';
    try {
      await RC.api('/api/setup', { method: 'POST', body: { code: code.value.trim(), name: name.value.trim(), pin: pin1.input.value } });
      location.replace('/admin?welcome=1');
    } catch (e) {
      if (/setup code/i.test(e.message)) fail(s1, e.message, code);
      else if (/PIN/i.test(e.message)) fail(s3, e.message, pin1.input);
      else RC.toast(e.message, true);
      btn.disabled = false;
      btn.textContent = 'Create my login';
    }
  });

  app.append(form);
  code.focus();
})();
