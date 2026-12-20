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

  // PIN sign-in. Managers: their own 6-digit PIN. Team: the shared 4-digit team PIN, then tap their name.
  RC.pinForm = function ({ title = 'Enter your PIN', sub = '', onDone }) {
    const { input, wrap } = RC.pinInput({ label: 'PIN', placeholder: 'PIN' });
    const btn = RC.el('button', { class: 'ch-btn rc-block', type: 'submit' }, 'Next');
    const form = RC.el('form', { class: 'rc-card rc-stack' },
      RC.el('h2', { class: 'rc-h2' }, title),
      sub ? RC.el('p', { class: 'rc-sub' }, sub) : null,
      wrap, btn);
    const holder = RC.el('div', {}, form);
    const back = () => { holder.replaceChildren(form); input.value = ''; setTimeout(() => input.focus(), 30); };
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pin = input.value.trim();
      if (!/^\d{4}(\d{2})?$/.test(pin)) { RC.toast('The team PIN is 4 numbers. Manager PINs are 6.', true); input.focus(); return; }
      btn.disabled = true;
      try {
        const r = await RC.api('/api/login', { method: 'POST', body: { pin } });
        RC.hideToast();
        if (r.pick) holder.replaceChildren(RC.namePicker(pin, r.pick, onDone, back));
        else onDone(r.me);
      } catch (e) {
        RC.toast(e.message, true);
        input.value = '';
        input.focus();
      } finally {
        btn.disabled = false;
      }
    });
    setTimeout(() => input.focus(), 50);
    return holder;
  };

  RC.namePicker = function (pin, people, onDone, back) {
    const backBtn = RC.el('button', { class: 'ch-btn ch-btn--ghost', type: 'button', onclick: back }, 'Back');
    if (!people.length) {
      return RC.el('div', { class: 'rc-card rc-stack' },
        RC.el('h2', { class: 'rc-h2' }, 'No names yet'),
        RC.el('p', { class: 'rc-sub' }, 'Nobody has been added to the team list. Ask a manager to add you.'),
        backBtn);
    }
    const filter = RC.el('input', {
      class: 'ch-input', type: 'search', placeholder: 'Start typing your name', 'aria-label': 'Find your name',
      autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false',
    });
    const list = RC.el('div', { class: 'rc-names' }, people.map((p) => {
      const b = RC.el('button', { class: 'rc-choice', type: 'button', 'data-name': p.name.toLowerCase() }, p.name);
      b.addEventListener('click', async () => {
        list.querySelectorAll('button').forEach((x) => { x.disabled = true; });
        b.textContent = `Signing in as ${p.name}\u2026`;
        try {
          const r = await RC.api('/api/login', { method: 'POST', body: { pin, member: p.id } });
          onDone(r.me);
        } catch (e) {
          RC.toast(e.message, true);
          b.textContent = p.name;
          list.querySelectorAll('button').forEach((x) => { x.disabled = false; });
        }
      });
      return b;
    }));
    const none = RC.el('p', { class: 'rc-sub', hidden: true }, 'No match. Check the spelling, or ask a manager to add you.');
    filter.addEventListener('input', () => {
      const q = filter.value.trim().toLowerCase();
      let shown = 0;
      list.querySelectorAll('button').forEach((b) => { const ok = !q || b.dataset.name.includes(q); b.hidden = !ok; if (ok) shown++; });
      none.hidden = shown > 0;
    });
    return RC.el('div', { class: 'rc-card rc-stack' },
      RC.el('h2', { class: 'rc-h2' }, 'Tap your name'),
      people.length > 8 ? filter : null,
      list, none, backBtn);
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
    try { await RC.push.disable(); } catch { /* ignore */ }
    try { await RC.api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
    location.href = '/';
  };

  // ---- Phone alerts (Web Push through the installed app or the browser)
  const b64ToBytes = (s) => {
    const p = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(p), (c) => c.charCodeAt(0));
  };
  RC.push = {
    supported: () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window,
    // iPhone only allows alerts from an app added to the Home Screen
    needsInstall: () => /iphone|ipad|ipod/i.test(navigator.userAgent)
      && !(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) && !navigator.standalone,
    blocked: () => 'Notification' in window && Notification.permission === 'denied',
    async registration() {
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      return reg;
    },
    async current() {
      if (!RC.push.supported()) return null;
      const reg = await navigator.serviceWorker.getRegistration('/');
      return reg ? reg.pushManager.getSubscription() : null;
    },
    async enable() {
      if (!RC.push.supported()) throw new Error('This browser can\u2019t do phone alerts. Use Chrome on Android, or Safari on iPhone.');
      if (RC.push.needsInstall()) throw new Error('On iPhone, add this app to your Home Screen first (Share, then Add to Home Screen) and open it from there.');
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        throw new Error(perm === 'denied'
          ? 'Notifications are blocked for this app. Allow them in your phone\u2019s settings, then try again.'
          : 'Notifications weren\u2019t allowed. Tap the button again and choose Allow.');
      }
      const { key } = await RC.api('/api/push/key');
      const reg = await RC.push.registration();
      let sub = await reg.pushManager.getSubscription();
      const want = b64ToBytes(key);
      if (sub && sub.options && sub.options.applicationServerKey) {
        const have = new Uint8Array(sub.options.applicationServerKey);
        if (have.length !== want.length || have.some((v, i) => v !== want[i])) { await sub.unsubscribe(); sub = null; }
      }
      if (!sub) {
        try {
          sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
        } catch (e) {
          throw new Error(e && e.name === 'NotAllowedError'
            ? 'Notifications are blocked for this app. Allow them in your phone\u2019s settings, then try again.'
            : 'This phone couldn\u2019t turn on alerts. Close the app all the way, open it again and try once more.');
        }
      }
      await RC.api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
      return sub;
    },
    async disable() {
      const sub = await RC.push.current();
      if (!sub) return;
      try { await RC.api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }); } catch { /* ignore */ }
      await sub.unsubscribe();
    },
    // Re-send this phone's subscription so the server knows who it belongs to now
    async sync() {
      const sub = await RC.push.current();
      if (!sub) return false;
      try { await RC.api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() }); } catch { /* ignore */ }
      return true;
    },
    test: () => RC.api('/api/push/test', { method: 'POST' }),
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
