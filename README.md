# Above Average — Free Instagram DM → Shopify AI Order Bot

Takes customer orders directly inside **Instagram DMs** (Jordanian Arabic & English), checks **live Shopify inventory**, enforces your **exact ±1 inspection size & max-3 rules**, and creates real **COD Orders in Shopify** with the exact **Arabic LogesTechs driver note & JOD math**.

---

## 1. Quick Local Setup & Test (Before Deploying)
1. Copy `.env.example` to `.env` and fill in:
   - `SHOPIFY_CLIENT_SECRET` (your `Antigravity agent` secret)
   - `GEMINI_API_KEY` (get a free key at https://aistudio.google.com/apikey)
2. In **Shopify Dev Dashboard → Antigravity agent → API access**:
   - Add scope: `write_draft_orders` (alongside `write_orders`, `read_products`, `write_inventory`)
   - Enable **Protected customer data** (1 click, free — required to create/read orders).
3. Test chatting with the bot right in your terminal against live Shopify inventory:
   ```powershell
   npm run test-chat
   ```

---

## 2. Deploy Free on Render (5 Minutes)
1. Push this `ig-shopify-bot` folder to a private GitHub repo.
2. Go to https://render.com → **New Web Service** → connect the repo (Free tier):
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - Add all environment variables from `.env`.
3. Copy your Render URL (e.g., `https://abvavg-ig-bot.onrender.com`).

---

## 3. Connect Your Instagram Account (Meta Developer App — Free)
1. Make sure `@abvavgwear` is an **Instagram Business Account** linked to your **Facebook Page**.
2. Go to https://developers.facebook.com → **Create App** → choose **Other → Business** → add the **Instagram** product.
3. Under **Instagram → API Setup**:
   - Generate a **Page/Instagram Access Token** (`META_PAGE_ACCESS_TOKEN`).
   - Copy your **Instagram Business Account ID** (`IG_BUSINESS_ACCOUNT_ID`) and **App Secret** (`META_APP_SECRET`).
   - Under **Webhooks**, set:
     - **Callback URL:** `https://your-render-url.onrender.com/webhook`
     - **Verify Token:** `abvavg_verify_2026` (same as `META_VERIFY_TOKEN`)
   - Subscribe to **`messages`**.
4. Send a DM to `@abvavgwear` — the bot will reply in seconds and create real orders in Shopify!
