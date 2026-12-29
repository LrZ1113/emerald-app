// Google 用戶端 ID（不是密碼，可以公開）。留空時，會在 APP 的設定裡要求貼上。
window.EMERALD_CLIENT_ID = '673878245370-jee0c7vqg0oulbrjohm1liftm2qkmorg.apps.googleusercontent.com';
// 帳號登入與雲端備份。三個值都可以公開，資料由 supabase/setup.sql 的規則保護；任何一個留空就不顯示登入。
// 換 url 時，index.html 開頭 Content-Security-Policy 的 connect-src 也要一起換，不然瀏覽器會擋下連線。
// 這裡絕對不要放 Supabase 的 secret key、service_role key 或 Google 的用戶端密鑰。
window.EMERALD_ACCOUNT = {
  google: '894813112365-aeqli6g4jnudcpaoignlqqd8li2ul0pd.apps.googleusercontent.com', // 登入專用的 Google 用戶端 ID，和上面那個是不同的 Google 專案
  url: 'https://xsltjqzokmriucipwxpd.supabase.co',
  key: 'sb_publishable_hVijxHUB_z_eMsW1NdeS6Q_tgpBK2lc',
  photos: true, // 特殊方塊的照片要不要一起備份；false 就只留在手機
};
