// Optional Google sign-in. Signed in, the owner's "Last year's protest" answers are
// saved to their account (worker/index.js) as well as this browser, so they follow
// them to any device. Signed out, or where the account API is off, nothing here
// shows and the page keeps using localStorage only.
(function () {
  const PREFIX = 'txprotest:prior:';
  const state = {enabled: false, clientId: null, user: null, records: new Map()};
  const listeners = [];
  const timers = new Map();
  let gisLoading = null, gisReady = false;

  const key = (county, account) => county + ':' + account;
  const emit = () => listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });

  async function api(method, path, body) {
    const opts = {method, credentials: 'same-origin', cache: 'no-store', headers: {}};
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(path, opts);
    let data = null;
    try { data = await r.json(); } catch (e) { /* empty */ }
    if (!r.ok) throw new Error((data && data.error) || 'Request failed (' + r.status + ')');
    return data;
  }

  function localRecords() {
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(PREFIX)) continue;
        const rest = k.slice(PREFIX.length), j = rest.indexOf(':');
        if (j < 1) continue;
        const data = JSON.parse(localStorage.getItem(k) || 'null');
        if (data && typeof data === 'object') out.push({county: rest.slice(0, j), account: rest.slice(j + 1), data});
      }
    } catch (e) { /* storage blocked */ }
    return out;
  }

  // After sign-in: load the account's records, then upload any answers saved in this
  // browser for properties the account does not have yet. The account's copy wins.
  async function loadRecords() {
    const {records} = await api('GET', '/api/prior');
    state.records = new Map(records.map(r => [key(r.county, r.account), r.data]));
    for (const r of localRecords()) {
      if (state.records.has(key(r.county, r.account)) || r.data.choice === 'no') continue;
      try {
        const res = await api('PUT', '/api/prior/' + encodeURIComponent(r.county) + '/' + encodeURIComponent(r.account), {data: r.data});
        state.records.set(key(r.county, r.account), res.data);
      } catch (e) { /* invalid or over the limit: stays in this browser */ }
    }
  }

  function loadGis() {
    if (window.google && google.accounts && google.accounts.id) return Promise.resolve();
    if (!gisLoading) {
      gisLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://accounts.google.com/gsi/client';
        s.async = true;
        s.onload = resolve;
        s.onerror = () => { gisLoading = null; reject(new Error('Could not load Google sign-in. Check your connection or ad blocker.')); };
        document.head.appendChild(s);
      });
    }
    return gisLoading;
  }

  async function onCredential(resp) {
    const msg = document.getElementById('acctMsg');
    try {
      msg.textContent = 'Signing in…';
      const {user} = await api('POST', '/api/auth/google', {credential: resp.credential});
      state.user = user;
      await loadRecords();
      msg.textContent = '';
      document.getElementById('acctDialog').close();
      render(); emit();
    } catch (e) { msg.textContent = e.message; }
  }

  async function openDialog() {
    const dlg = document.getElementById('acctDialog');
    render();
    dlg.showModal();
    if (state.user) return;
    const msg = document.getElementById('acctMsg');
    try {
      await loadGis();
      if (!gisReady) {
        google.accounts.id.initialize({client_id: state.clientId, callback: onCredential, auto_select: false, cancel_on_tap_outside: true});
        gisReady = true;
      }
      const slot = document.getElementById('acctGoogle');
      slot.innerHTML = '';
      google.accounts.id.renderButton(slot, {type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', shape: 'pill', width: 260});
    } catch (e) { msg.textContent = e.message; }
  }

  async function signOut() {
    try { await api('POST', '/api/auth/logout'); } catch (e) { /* the cookie expires anyway */ }
    if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    state.user = null; state.records = new Map();
    document.getElementById('acctDialog').close();
    render(); emit();
  }

  async function deleteAccount() {
    if (!confirm('Delete your account and every record saved to it? Answers saved in this browser stay until you clear them.')) return;
    const msg = document.getElementById('acctMsg');
    try {
      await api('DELETE', '/api/me');
      state.user = null; state.records = new Map();
      document.getElementById('acctDialog').close();
      render(); emit();
    } catch (e) { msg.textContent = e.message; }
  }

  function render() {
    const btn = document.getElementById('acctBtn');
    if (!btn) return;
    btn.hidden = !state.enabled;
    btn.textContent = state.user ? state.user.email : 'Sign in';
    btn.title = state.user ? 'Signed in as ' + state.user.email : 'Sign in with Google';
    const out = document.getElementById('acctOut'), inn = document.getElementById('acctIn');
    if (out) out.hidden = !!state.user;
    if (inn) inn.hidden = !state.user;
    const who = document.getElementById('acctWho');
    if (who) who.textContent = state.user ? state.user.email : '';
  }

  function save(county, account, data) {
    if (!state.user) return;
    const k = key(county, account);
    state.records.set(k, data);
    clearTimeout(timers.get(k));
    timers.set(k, setTimeout(() => {
      timers.delete(k);
      api('PUT', '/api/prior/' + encodeURIComponent(county) + '/' + encodeURIComponent(account), {data})
        .catch(e => console.warn('Not saved to your account: ' + e.message));
    }, 600));
  }

  async function init() {
    const btn = document.getElementById('acctBtn');
    if (btn) btn.addEventListener('click', openDialog);
    document.querySelectorAll('[data-acct-open]').forEach(el => el.addEventListener('click', e => { e.preventDefault(); openDialog(); }));
    const so = document.getElementById('acctSignOut'), del = document.getElementById('acctDelete'), close = document.getElementById('acctClose');
    if (so) so.addEventListener('click', signOut);
    if (del) del.addEventListener('click', deleteAccount);
    if (close) close.addEventListener('click', () => document.getElementById('acctDialog').close());
    try {
      const me = await api('GET', '/api/me');
      state.enabled = !!(me && me.enabled && me.client_id);
      state.clientId = me && me.client_id;
      state.user = (me && me.user) || null;
      if (state.user) await loadRecords();
    } catch (e) {
      state.enabled = false;  // no account API here (local preview, or turned off)
    }
    render(); emit();
  }

  window.Account = {
    enabled: () => state.enabled,
    user: () => state.user,
    // The account's saved answers for a property, or undefined if it has none.
    prior: (county, account) => state.user ? state.records.get(key(county, account)) : undefined,
    savePrior: save,
    open: openDialog,
    onChange: fn => listeners.push(fn),
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
