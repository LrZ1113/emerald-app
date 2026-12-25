/* 連接 Google 行事曆與 Google Health。
   只在瀏覽器裡執行：憑證約一小時失效，資料直接從 Google 到手機，不經過其他伺服器。 */
window.G = (() => {
  const CAL = 'https://www.googleapis.com/auth/calendar.readonly';
  const SLP = 'https://www.googleapis.com/auth/googlehealth.sleep.readonly';
  const KEY = 'emerald-google-1';
  const redirect = () => location.origin + location.pathname.replace(/index\.html$/, '');
  let g = {};
  try { g = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
  const put = () => localStorage.setItem(KEY, JSON.stringify(g));
  const id = () => g.id || window.EMERALD_CLIENT_ID || '';
  const valid = () => !!g.token && Date.now() < g.exp - 60e3;

  function login() {
    if (!id()) return;
    g.state = crypto.randomUUID();
    put();
    const q = new URLSearchParams({
      client_id: id(), redirect_uri: redirect(), response_type: 'token',
      scope: CAL + ' ' + SLP, state: g.state, include_granted_scopes: 'true',
    });
    // 上次漏勾權限時，要再顯示一次同意畫面
    if (g.ever && !(g.cal && g.sleep)) q.set('prompt', 'consent');
    if (g.hint) q.set('login_hint', g.hint);
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
  }

  /* 從 Google 登入頁回來 */
  function arrive() {
    const p = new URLSearchParams(location.hash.slice(1) || location.search);
    if (!p.has('state')) return null;
    history.replaceState(null, '', redirect());
    const same = g.state && p.get('state') === g.state;
    delete g.state;
    if (!same) { put(); return { err: '登入沒有完成，請再按一次連接' }; }
    if (p.has('error')) {
      put();
      return { err: p.get('error') === 'access_denied' ? 'Google 沒有允許連接，可以再試一次' : 'Google 登入失敗：' + p.get('error') };
    }
    const s = (p.get('scope') || '').split(' ');
    Object.assign(g, {
      token: p.get('access_token'), exp: Date.now() + (+p.get('expires_in') || 3600) * 1e3,
      cal: s.includes(CAL), sleep: s.includes(SLP), ever: true,
    });
    put();
    return { ok: true };
  }

  async function get(url, params = {}) {
    const u = new URL(url);
    for (const k in params) if (params[k] != null) u.searchParams.set(k, params[k]);
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + g.token }, cache: 'no-store' });
    if (r.ok) return r.json();
    const body = await r.text();
    if (r.status === 401) { delete g.token; put(); }
    throw Object.assign(new Error('http'), { status: r.status, body });
  }

  async function pages(url, params, field) {
    const out = [];
    let t;
    do {
      const d = await get(url, { ...params, pageToken: t });
      out.push(...(d[field] || []));
      t = d.nextPageToken;
    } while (t);
    return out;
  }

  async function calendars() {
    const l = await pages('https://www.googleapis.com/calendar/v3/users/me/calendarList', {}, 'items');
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
      const l = await pages('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(c.id) + '/events', {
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
    const l = await pages('https://health.googleapis.com/v4/users/me/dataTypes/sleep/dataPoints:reconcile', {
      filter: 'sleep.interval.end_time >= "' + new Date(from).toISOString() + '"', pageSize: 25,
    }, 'dataPoints');
    return l.map(p => p.sleep).filter(s => s?.interval?.startTime && s.interval.endTime).map(s => {
      const a = Date.parse(s.interval.startTime), b = Date.parse(s.interval.endTime), m = +s.summary?.minutesAsleep || Math.round((b - a) / 6e4);
      // Google 沒標主要睡眠時，三小時以上當作一晚
      return { s: a, e: b, m, main: s.metadata?.mainSleep ?? (!s.metadata?.nap && b - a >= 108e5) };
    }).filter(s => s.e > s.s).sort((a, b) => a.s - b.s);
  }

  function say(e, what) {
    const b = e.body || '';
    if (e.status === 401) return '登入過期，請再按更新';
    if (b.includes('ACCOUNT_NOT_LINKED')) return '這個 Google 帳號還沒有 Google Health 資料';
    if (b.includes('SERVICE_DISABLED') || b.includes('accessNotConfigured')) return '還沒有在 Google Cloud 啟用這項服務';
    if (e.status === 403) return '沒有讀取權限';
    if (e.status === 429) return '讀取太頻繁，請稍後再試';
    if (e.status) return `讀取失敗（${e.status}）`;
    return navigator.onLine === false ? '目前沒有網路' : what + '讀取失敗，請稍後再試';
  }

  return {
    login, arrive, valid, calendars, events, sleep, say,
    info: () => ({ id: id(), ever: !!g.ever, cal: !!g.cal, sleep: !!g.sleep }),
    setId(v) { g = { id: v }; put(); },
    logout() { g = g.id ? { id: g.id } : {}; put(); },
    standalone: () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches,
  };
})();
