/* 連接 Google 行事曆與 Google Health。
   只在瀏覽器裡執行：憑證約一小時失效，資料直接從 Google 到手機，不經過其他伺服器。
   Google Health 不接受混有其他 Google 權限的憑證，所以行事曆和睡眠分兩次授權，各用各的憑證。 */
window.G = (() => {
  const CAL = 'https://www.googleapis.com/auth/calendar.readonly';
  const SLP = 'https://www.googleapis.com/auth/googlehealth.sleep.readonly';
  const KEY = 'emerald-google-1';
  const SCOPE = { cal: CAL, slp: SLP };
  const redirect = () => location.origin + location.pathname.replace(/index\.html$/, '');
  let g = {};
  try { g = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const put = () => localStorage.setItem(KEY, JSON.stringify(g));
  // 舊版只有一張共用憑證：行事曆沿用，睡眠要重新連接一次
  if (typeof g.cal === 'boolean') {
    g = { id: g.id, hint: g.hint, ever: g.ever, cal: g.cal ? { ok: true, token: g.token, exp: g.exp } : {}, slp: {} };
    put();
  }
  const id = () => g.id || window.EMERALD_CLIENT_ID || '';
  const valid = w => !!g[w]?.token && Date.now() < g[w].exp - 60e3;

  /* w：這次要連接的服務；next：成功後接著連接的服務 */
  function login(w, next) {
    if (!id()) return;
    g.state = crypto.randomUUID();
    g.what = w;
    if (next) g.next = next; else delete g.next;
    // 不帶 include_granted_scopes，Google 才不會把以前的權限併進來
    const q = new URLSearchParams({
      client_id: id(), redirect_uri: redirect(), response_type: 'token', scope: SCOPE[w], state: g.state,
    });
    // 上次漏勾權限時，要再顯示一次同意畫面
    if (g[w]?.no) q.set('prompt', 'consent');
    if (g.hint) q.set('login_hint', g.hint);
    put();
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
  }

  /* 從 Google 登入頁回來 */
  function arrive() {
    const p = new URLSearchParams(location.hash.slice(1) || location.search);
    if (!p.has('state')) return null;
    history.replaceState(null, '', redirect());
    const same = g.state && p.get('state') === g.state, w = g.what || 'cal', next = g.next;
    delete g.state; delete g.what; delete g.next;
    if (!same) { put(); return { err: '登入沒有完成，請再按一次連接' }; }
    if (p.has('error')) {
      put();
      return { w, err: p.get('error') === 'access_denied' ? 'Google 沒有允許連接，可以再試一次' : 'Google 登入失敗：' + p.get('error') };
    }
    const first = !g[w]?.ok, ok = (p.get('scope') || '').split(' ').includes(SCOPE[w]);
    g[w] = ok ? { ok, token: p.get('access_token'), exp: Date.now() + (+p.get('expires_in') || 3600) * 1e3 } : { no: true };
    g.ever = true;
    put();
    return ok ? { ok, next, w, first } : { w, err: '沒有允許讀取' + (w === 'slp' ? '睡眠' : '行事曆') + '，請再連接一次，並在 Google 畫面上勾選允許' };
  }

  async function get(w, url, params = {}) {
    const u = new URL(url);
    for (const k in params) if (params[k] != null) u.searchParams.set(k, params[k]);
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + g[w].token }, cache: 'no-store' });
    if (r.ok) return r.json();
    const body = await r.text();
    if (r.status === 401) { delete g[w].token; put(); }
    throw Object.assign(new Error('http'), { status: r.status, body });
  }

  async function pages(w, url, params, field) {
    const out = [];
    let t;
    do {
      const d = await get(w, url, { ...params, pageToken: t });
      out.push(...(d[field] || []));
      t = d.nextPageToken;
    } while (t);
    return out;
  }

  async function calendars() {
    const l = await pages('cal', 'https://www.googleapis.com/calendar/v3/users/me/calendarList', {}, 'items');
    const me = l.find(c => c.primary);
    if (me) { g.hint = me.id; put(); }
    return l.map(c => ({
      id: c.id, n: c.primary ? '我的行事曆' : c.summaryOverride || c.summary || '行事曆',
      on: !!c.primary || (c.accessRole === 'owner' && c.selected === true),
    }));
  }

  async function events(cals, from, to) {
    const seen = new Set(), out = [];
    for (const c of cals) {
      const l = await pages('cal', 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(c.id) + '/events', {
        singleEvents: 'true', orderBy: 'startTime', maxResults: 2500,
        timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(),
        fields: 'nextPageToken,items(iCalUID,status,summary,start,end,eventType,attendees(self,responseStatus))',
      }, 'items');
      for (const e of l) {
        if (e.status === 'cancelled' || e.eventType === 'workingLocation' || e.eventType === 'birthday') continue;
        if (e.attendees?.some(a => a.self && a.responseStatus === 'declined')) continue;
        const all = !!e.start?.date; // 整天的活動只列在行事曆，不佔方塊
        const at = t => Date.parse(t?.dateTime || t?.date + 'T00:00');
        const s = at(e.start), f = at(e.end), k = e.iCalUID + s;
        if (!(f > s) || seen.has(k)) continue;
        seen.add(k);
        out.push({ n: (e.summary || '忙碌').trim(), s, e: f, ...(all && { all }) });
      }
    }
    return out;
  }

  async function sleep(from) {
    const l = await pages('slp', 'https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints:reconcile', {
      filter: 'sleep.interval.end_time >= "' + new Date(from).toISOString() + '"', pageSize: 25,
    }, 'dataPoints');
    const o = l.map(p => p.sleep).filter(s => s?.interval?.startTime && s.interval.endTime).map(s => {
      const a = Date.parse(s.interval.startTime), b = Date.parse(s.interval.endTime);
      return { s: a, e: b, m: +s.summary?.minutesAsleep || Math.round((b - a) / 6e4), main: s.metadata?.mainSleep === true };
    }).filter(s => s.e > s.s).sort((a, b) => a.s - b.s);
    // 那天沒有標主要睡眠時，三小時以上最長的一段當作一晚
    const by = {};
    for (const s of o) (by[new Date(s.e).toDateString()] ||= []).push(s);
    for (const d of Object.values(by)) {
      if (d.some(s => s.main)) continue;
      const x = d.reduce((a, b) => (b.e - b.s > a.e - a.s ? b : a));
      if (x.e - x.s >= 108e5) x.main = true;
    }
    return o;
  }

  function say(e, what) {
    const b = e.body || '';
    if (e.status === 401) return '登入過期，請再按更新';
    if (b.includes('ACCOUNT_NOT_LINKED')) return '這個 Google 帳號沒有 Google Health 資料，請確認和手環用的是同一個帳號';
    if (b.includes('SERVICE_DISABLED') || b.includes('accessNotConfigured') || b.includes('has not been used in project')) return OFF;
    if (b.includes('UberMint')) return 'Google 還把睡眠和行事曆的權限混在一起，請重新連接睡眠';
    if (e.status === 403) return '沒有讀取權限';
    if (e.status === 429) return '讀取太頻繁，請稍後再試';
    if (e.status) return `讀取失敗（${e.status}）`;
    return navigator.onLine === false ? '目前沒有網路' : what + '讀取失敗，請稍後再試';
  }
  const OFF = '還沒有在 Google Cloud 啟用這項服務';
  /* Google 的原始錯誤，方便截圖回報 */
  function raw(e) {
    let x = {};
    try { x = JSON.parse(e.body).error || {}; } catch {}
    const why = (x.details || []).map(d => d.reason).find(Boolean) || '';
    return [e.status, x.status, why, x.message].filter(Boolean).join(' ').slice(0, 220) || String(e.message || e).slice(0, 120);
  }

  return {
    login, arrive, valid, calendars, events, sleep, say, raw, OFF,
    info: () => ({ id: id(), ever: !!g.ever, cal: !!g.cal?.ok, sleep: !!g.slp?.ok }),
    enable: () => 'https://console.cloud.google.com/apis/library/health.googleapis.com?project=' + id().split('-')[0],
    setId(v) { g = { id: v }; put(); },
    drop(w) { g[w] = {}; put(); },
    logout() { g = g.id ? { id: g.id } : {}; put(); },
    standalone: () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches,
  };
})();
