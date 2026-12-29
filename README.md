# EMERALD 手機雛型

一小時，一個方塊。可加到 iPhone 主畫面的網頁 APP，沒有建置步驟，帳號與雲端備份用 Supabase，沒填設定時就只存在手機。

- `index.html`：畫面與方塊邏輯
- `google.js`：讀取 Google 行事曆與 Google Health 睡眠（唯讀）
- `account.js`：用 Google 登入帳號、讀寫自己的雲端資料
- `supabase/setup.sql`：雲端資料表與「只能讀寫自己的資料」規則
- `supabase/friends.sql`：用戶 ID、朋友與朋友動態
- `config.js`：Google 用戶端 ID 與 Supabase 位址（都可公開）
- `sw.js`、`manifest.webmanifest`：安裝與離線使用

個人資料只存在使用者的手機和自己的雲端帳號裡，不會進到這個程式庫。備份檔（`emerald-日期.json`）含有私人行程，請不要放進來。

字體：英文與數字是原創的 EMERALD Sans；中文是仙人掌明體（Cactus Classical Serif，SIL Open Font License，見 `fonts/cactus/LICENSE.txt`）。
