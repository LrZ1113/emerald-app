/* 帳號：用 Google 登入 Supabase，讀寫自己的那一份雲端資料。
   只要求姓名、email 和大頭照，和行事曆、睡眠的授權（google.js）完全分開。 */
window.Account = (() => {
  const C = window.EMERALD_ACCOUNT || {}, KEY = 'emerald-account-1';
  const redirect = () => location.origin + location.pathname.replace(/index\.html$/, '');
  /* a：登入憑證；m：這支手機和雲端上次同步到哪裡，登出後仍保留 */
  let d = {};
  try { d = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const put = () => { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch {} };
  const on = () => !!(C.google && C.url && C.key);
  const fail = (status, body = '') => Object.assign(new Error('account ' + status), { status, body });

  async function login() {
    const nonce = crypto.randomUUID() + crypto.randomUUID();
    const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce));
    d.p = { nonce, state: 'acct-' + crypto.randomUUID() };
    put();
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: C.google, redirect_uri: redirect(), response_type: 'id_token', scope: 'openid email profile',
      state: d.p.state, nonce: [...new Uint8Array(sum)].map(b => b.toString(16).padStart(2, '0')).join(''),
      prompt: 'select_account',
    }));
  }

  /* 從 Google 回來。不是帳號登入就回 null，留給 google.js 處理 */
  function arrive() {
    const p = new URLSearchParams(location.hash.slice(1) || location.search), s = p.get('state') || '';
    if (!s.startsWith('acct-')) return null;
    history.replaceState(null, '', redirect());
    const w = d.p;
    delete d.p;
    put();
    if (!w || w.state !== s) return { err: '登入沒有完成，請再按一次' };
    if (!p.get('id_token')) return { err: p.get('error') === 'access_denied' ? '已取消登入' : 'Google 登入失敗：' + (p.get('error') || '沒有回應') };
    return { token: p.get('id_token'), nonce: w.nonce };
  }

  async function auth(kind, body) {
    const r = await fetch(C.url + '/auth/v1/token?grant_type=' + kind, {
      method: 'POST', headers: { apikey: C.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok) throw fail(r.status, await r.text());
    const j = await r.json();
    d.a = {
      at: j.access_token, rt: j.refresh_token, exp: Date.now() + j.expires_in * 1e3, uid: j.user.id,
      email: j.user.email || '', name: j.user.user_metadata?.full_name || j.user.user_metadata?.name || '',
    };
    put();
  }
  const enter = b => auth('id_token', { provider: 'google', id_token: b.token, nonce: b.nonce });

  let fresh;
  async function token() {
    if (!d.a) throw fail(401);
    if (Date.now() > d.a.exp - 60e3) {
      fresh ||= auth('refresh_token', { refresh_token: d.a.rt }).catch(e => {
        // 只有憑證真的失效才登出；沒網路或伺服器忙就下次再試
        if (e.status >= 400 && e.status < 500 && e.status !== 429) { delete d.a; d.out = true; put(); }
        throw e;
      }).finally(() => { fresh = null; });
      await fresh;
    }
    return d.a.at;
  }

  async function api(method, path, body, prefer) {
    const t = await token();
    const r = await fetch(C.url + '/rest/v1/' + path, {
      method, cache: 'no-store',
      headers: { apikey: C.key, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', ...(prefer && { Prefer: prefer }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!r.ok) throw fail(r.status, await r.text());
    const x = await r.text();
    return x ? JSON.parse(x) : null;
  }

  async function rpc(name, body = {}) {
    const x = await api('POST', 'rpc/' + name, body);
    if (x?.error) throw Object.assign(fail(200), { code: x.error });
    return x;
  }

  const mine = () => 'user_id=eq.' + d.a.uid;
  return {
    on, login, arrive, put, photosOn: C.photos !== false,
    async enter(b) { await enter(b); delete d.out; put(); },
    /* 登入失敗的原因，附上原始訊息和代碼，方便截圖回報 */
    why(e) {
      if (!e.status) return navigator.onLine === false ? '目前沒有網路' : '連不上登入伺服器（' + String(e.message || e).slice(0, 100) + '）';
      let x = {};
      try { x = JSON.parse(e.body); } catch {}
      const m = x.error_description || x.msg || x.message || x.error || '';
      const t = /audience/i.test(m) ? 'Supabase 裡填的 Client ID 和 APP 用的不一樣'
        : /nonce/i.test(m) ? '安全碼對不上，請再登入一次'
        : /not enabled|disabled/i.test(m) ? 'Supabase 還沒有打開這種登入'
        : e.status === 429 ? '嘗試太多次，請過幾分鐘再試' : '伺服器沒有接受這次登入';
      return `${t}（代碼 ${e.status}${m ? '：' + m.slice(0, 200) : ''}）`;
    },
    user: () => d.a || null,
    expired: () => !!d.out,
    meta: () => (d.m ||= {}),
    setMeta(m) { d.m = m; put(); },
    head: async () => (await api('GET', 'states?select=rev&' + mine()))[0]?.rev ?? null,
    load: async () => (await api('GET', 'states?select=rev,data&' + mine()))[0] || null,
    /* 回傳新的版本號；雲端已經被別支手機改過就回傳 null，不會蓋掉 */
    async store(data, rev) {
      if (rev == null) {
        try { await api('POST', 'states', { data, rev: 1 }, 'return=minimal'); return 1; }
        catch (e) { if (e.status === 409) return null; throw e; }
      }
      const r = await api('PATCH', `states?select=rev&${mine()}&rev=eq.${rev}`, { data, rev: rev + 1, updated_at: new Date().toISOString() }, 'return=representation');
      return r?.[0]?.rev ?? null;
    },
    photos: async () => (await api('GET', 'photos?select=id&' + mine())).map(x => x.id),
    photo: async id => (await api('GET', `photos?select=img&${mine()}&id=eq.${id}`))[0]?.img,
    addPhoto: (id, img) => api('POST', 'photos', { id, img }, 'resolution=ignore-duplicates,return=minimal'),
    dropPhoto: id => api('DELETE', `photos?${mine()}&id=eq.${id}`),
    async logout() {
      const a = d.a;
      delete d.a; delete d.out; put();
      if (a) await fetch(C.url + '/auth/v1/logout?scope=local', { method: 'POST', headers: { apikey: C.key, Authorization: 'Bearer ' + a.at } }).catch(() => {});
    },
    /* 朋友。失敗時丟出 Error，code 是 not_found、taken、bad_id、bad_name、self、too_many、full（等待回覆的邀請已滿 50 個），或沒有 code（連線問題） */
    friends: {
      me: () => rpc('my_profile'), // {id, name, avatar}，第一次會自動產生 ID
      setId: id => rpc('set_profile', { new_id: id }),
      setName: name => rpc('set_profile', { new_name: name }),
      find: id => rpc('find_user', { friend_id: id }), // 多一個 state：none self friend sent received
      ask: id => rpc('ask_friend', { friend_id: id }),
      answer: (id, yes) => rpc('answer_friend', { friend_id: id, accept: yes }),
      remove: id => rpc('remove_friend', { friend_id: id }), // 也用來收回自己送出的邀請
      list: () => rpc('my_friends'), // [{id, name, avatar, state}]
      /* 動態。kind：day week month gold silver rose；key：日期（週用第一天）或月份；img：JPEG 的 data URL，20 萬字以內
         錯誤代碼另有 bad_post（格式或大小不對）、posts_full（已分享 100 則）；一天最多新分享 20 則（too_many） */
      share: (kind, key, img, txt = '') => rpc('share_post', { kind, key, img, txt }), // {post}
      unshare: post => rpc('unshare_post', { post }),
      feed: (before = null, id = null) => rpc('feed', { before, friend_id: id }), // 一次最多 20 則 [{post, kind, key, txt, at, id, name, avatar, mine}]
      image: async post => (await rpc('post_image', { post })).img,
    },
    async remove() { await api('POST', 'rpc/delete_account', {}); d = {}; put(); },
    forget() { d = {}; put(); },
  };
})();
