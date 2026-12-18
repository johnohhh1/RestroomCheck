(async () => {
  const { el } = RC;
  const app = RC.$('#app');
  const next = new URLSearchParams(location.search).get('next');
  const go = () => location.replace(next && next.startsWith('/') && !next.startsWith('//') ? next : '/board');
  try {
    const [{ me }, { needsSetup }] = await Promise.all([RC.api('/api/me'), RC.api('/api/setup-status')]);
    if (me) return go();
    if (needsSetup) {
      app.append(el('div', { class: 'rc-card rc-stack' },
        el('h2', { class: 'rc-h2' }, 'First time here'),
        el('p', { class: 'rc-sub' }, 'There\u2019s no manager login yet. Set one up to get started.'),
        el('a', { class: 'ch-btn rc-block', href: '/setup' }, 'Set up the app')));
      return;
    }
    app.append(RC.pinForm({ title: 'Sign in', sub: 'Managers: your 6-digit PIN. Team: the team PIN, then tap your name.', onDone: go }));
  } catch (e) {
    app.append(el('div', { class: 'ch-action' }, e.message));
  }
})();
