// Restroom Check — shared browser helpers
(function () {
  const RC = (window.RC = {});

  RC.api = async function (path, { method = 'GET', body } = {}) {
    const headers = { 'x-rc': '1' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    let r;
    try {
      r = await fetch(path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    } catch {
      const e = new Error('No connection. Check Wi-Fi or data and try again.');
      e.status = 0;
      throw e;
    }
    let data = null;
    try { data = await r.json(); } catch { /* not json */ }
    if (!r.ok) {
      const e = new Error((data && data.error) || 'Something went wrong. Try again.');
      e.status = r.status;
      throw e;
    }
    return data;
  };

  // Tiny element builder. Strings become text nodes, so nothing user-typed is ever parsed as HTML.
  RC.el = function (tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return e;
  };
  RC.svg = function (markup) {
    const t = document.createElement('template');
    t.innerHTML = markup.trim(); // only ever called with constant markup below
    return t.content.firstChild;
  };
  RC.icons = {
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  };

  RC.$ = (sel, root = document) => root.querySelector(sel);
  RC.time = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  RC.mins = (ms) => Math.max(0, Math.floor(ms / 60000));
  RC.dur = (min) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} hr ${min % 60 ? (min % 60) + ' min' : ''}`.trim());
  RC.ago = (ts) => {
    const m = RC.mins(Date.now() - ts);
    return m < 1 ? 'just now' : `${RC.dur(m)} ago`;
  };

  let toastTimer;
  RC.toast = function (msg, bad) {
    let t = RC.$('.rc-toast');
    if (!t) { t = RC.el('div', { class: 'rc-toast', role: 'status', 'aria-live': 'polite' }); document.body.append(t); }
    t.textContent = msg;
    t.classList.toggle('rc-toast--bad', !!bad);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 5000 : 3000);
  };

  RC.hideToast = () => { const t = RC.$('.rc-toast'); if (t) t.hidden = true; };

  RC.statusWord = { good: 'Good', watch: 'Watch', miss: 'Miss', closed: 'Closed' };
  RC.statusChip = (st) => RC.el('span', { class: 'ch-status' }, st !== 'closed' ? RC.el('span', { class: `ch-dot ch-dot--${st}` }) : null, RC.statusWord[st] || st);
  RC.pctCell = (v) => {
    if (v === null || v === undefined) return RC.el('span', { class: 'rc-muted' }, '\u2014');
    const st = v >= 90 ? 'good' : v >= 75 ? 'watch' : 'miss';
    return RC.el('span', { class: 'ch-status' }, RC.el('span', { class: `ch-dot ch-dot--${st}` }), `${v}%`);
  };

  // A PIN box with a Show/Hide button. Starts hidden unless visible: true.
  // Uses a text box with a numeric keypad (not a password box) so browsers don't try to autofill saved passwords.
  let pinSeq = 0;
  RC.pinInput = function ({ id = `rc-pin-${++pinSeq}`, label = 'PIN', placeholder = 'PIN', visible = false, maxlength = 6 } = {}) {
    const input = RC.el('input', {
      id, class: 'ch-input rc-pin', type: 'text', inputmode: 'numeric', pattern: '[0-9]*',
      autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: String(maxlength),
      placeholder, 'aria-label': label,
    });
    const toggle = RC.el('button', { class: 'rc-show', type: 'button', 'aria-controls': id });
    const set = (show) => {
      input.classList.toggle('rc-masked', !show);
      toggle.textContent = show ? 'Hide' : 'Show';
      toggle.setAttribute('aria-pressed', String(show));
    };
    toggle.addEventListener('click', () => { set(input.classList.contains('rc-masked')); input.focus(); });
    input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, maxlength); });
    set(visible);
    return { id, input, wrap: RC.el('div', { class: 'rc-pinwrap' }, input, toggle) };
  };

  // PIN sign-in form. Calls onDone(me) after a good PIN.
  RC.pinForm = function ({ title = 'Enter your PIN', sub = '', onDone }) {
    const { input, wrap } = RC.pinInput({ label: 'PIN', placeholder: 'Your PIN' });
    const btn = RC.el('button', { class: 'ch-btn rc-block', type: 'submit' }, 'Sign in');
    const form = RC.el('form', { class: 'rc-card rc-stack' },
      RC.el('h2', { class: 'rc-h2' }, title),
      sub ? RC.el('p', { class: 'rc-sub' }, sub) : null,
      wrap, btn);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pin = input.value.trim();
      if (!/^\d{4}(\d{2})?$/.test(pin)) { RC.toast('PINs are 4 digits (team) or 6 digits (managers).', true); input.focus(); return; }
      btn.disabled = true;
      try {
        const r = await RC.api('/api/login', { method: 'POST', body: { pin } });
        RC.hideToast();
        onDone(r.me);
      } catch (e) {
        RC.toast(e.message, true);
        input.value = '';
        input.focus();
      } finally {
        btn.disabled = false;
      }
    });
    setTimeout(() => input.focus(), 50);
    return form;
  };

  // For manager pages: returns me, or sends the browser to sign in.
  RC.requireMe = async function (role) {
    const { me } = await RC.api('/api/me');
    if (!me) {
      location.replace('/?next=' + encodeURIComponent(location.pathname + location.search));
      return new Promise(() => {});
    }
    if (role === 'manager' && me.role !== 'manager') {
      location.replace('/board');
      return new Promise(() => {});
    }
    return me;
  };

  RC.signOut = async function () {
    try { await RC.api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    location.href = '/';
  };

  RC.topbar = function (active, me) {
    const link = (href, label) => RC.el('a', { href, 'aria-current': active === href ? 'page' : null }, label);
    return RC.el('header', { class: 'rc-top' },
      RC.el('span', { class: 'ch-eyebrow' }, "Chili\u2019s #605 \u00b7 Restroom Check"),
      RC.el('nav', { class: 'rc-nav', 'aria-label': 'Main' },
        link('/board', 'Board'),
        me.role === 'manager' ? link('/report', 'Report') : null,
        me.role === 'manager' ? link('/admin', 'Admin') : null,
        RC.el('button', { type: 'button', onclick: RC.signOut }, 'Sign out')));
  };

  // Shrink a phone photo to a ~1024px JPEG so it uploads fast on store Wi-Fi.
  RC.compressPhoto = async function (file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      let q = 0.72, out = c.toDataURL('image/jpeg', q);
      while (out.length > 1_300_000 && q > 0.3) { q -= 0.15; out = c.toDataURL('image/jpeg', q); }
      return out;
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  RC.viewPhoto = function (src) {
    const v = RC.el('div', { class: 'rc-viewer', role: 'dialog', 'aria-label': 'Photo', onclick: () => v.remove() },
      RC.el('img', { src, alt: 'Issue photo' }));
    document.body.append(v);
  };
})();
