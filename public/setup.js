(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  try {
    const { needsSetup } = await RC.api('/api/setup-status');
    if (!needsSetup) {
      app.append(el('div', { class: 'rc-card rc-stack' },
        el('h2', { class: 'rc-h2' }, 'Already set up'),
        el('p', { class: 'rc-sub' }, 'A manager login already exists.'),
        el('a', { class: 'ch-btn rc-block', href: '/' }, 'Sign in')));
      return;
    }
  } catch (e) {
    app.append(el('div', { class: 'ch-action' }, e.message));
    return;
  }

  const field = (label, input) => el('label', { class: 'rc-stack' }, el('span', { class: 'rc-label' }, label), input);
  const code = el('input', { class: 'ch-input', type: 'password', autocomplete: 'off', required: true });
  const name = el('input', { class: 'ch-input', type: 'text', maxlength: '40', autocomplete: 'name', required: true });
  const pin = el('input', { class: 'ch-input rc-pin', type: 'password', inputmode: 'numeric', maxlength: '6', autocomplete: 'off', required: true });
  const pin2 = el('input', { class: 'ch-input rc-pin', type: 'password', inputmode: 'numeric', maxlength: '6', autocomplete: 'off', required: true });
  const btn = el('button', { class: 'ch-btn rc-block', type: 'submit' }, 'Create manager login');
  const form = el('form', { class: 'rc-card rc-stack' },
    field('Setup code', code),
    field('Your name', name),
    field('Pick a 6-digit PIN', pin),
    field('Same PIN again', pin2),
    btn,
    el('p', { class: 'rc-fine' }, 'The setup code is the SETUP_CODE secret from the install steps. The Men\u2019s and Women\u2019s restrooms are added for you.'));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!/^\d{6}$/.test(pin.value)) return RC.toast('Manager PINs are 6 digits.', true);
    if (pin.value !== pin2.value) return RC.toast('The two PINs don\u2019t match.', true);
    btn.disabled = true;
    try {
      await RC.api('/api/setup', { method: 'POST', body: { code: code.value, name: name.value, pin: pin.value } });
      location.replace('/admin?welcome=1');
    } catch (e) {
      RC.toast(e.message, true);
      btn.disabled = false;
    }
  });
  app.append(form);
})();
