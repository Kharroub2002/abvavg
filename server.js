require("dotenv").config();
const crypto = require("crypto");
const express = require("express");
const { handleCustomerMessage } = require("./agent");
const { loadState, getMaxBudgetUsd, sendAlert } = require("./budget");
const { enrichInspectionOrderFromWebhook, getCatalog } = require("./shopify");
const { fetchRecentChatLogs, recentSuggestionsMemory } = require("./logger");

const app = express();

// Allow website widget on abvavgwear.com & myshopify.com to call /api/chat
app.use((req, res, next) => {
  const origin = req.headers.origin || "";
  const allowed =
    origin.includes("abvavgwear.com") ||
    origin.includes("pya6qg-ut.myshopify.com") ||
    origin.includes("localhost");
  if (allowed) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Capture raw body for Meta X-Hub-Signature-256 verification
app.use(
  express.json({
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    }
  })
);

function verifyMetaSignature(req) {
  const appSecret = process.env.META_APP_SECRET;
  if (!appSecret) return true; // Skip only if not yet configured in dev
  const sig = req.headers["x-hub-signature-256"];
  if (!sig) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", appSecret).update(req.rawBody).digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

async function sendInstagramTyping(recipientId, on = true) {
  const igId = process.env.IG_BUSINESS_ACCOUNT_ID || "me";
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  if (!token) return;
  try {
    await fetch(`https://graph.facebook.com/v21.0/${igId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ recipient: { id: recipientId }, sender_action: on ? "typing_on" : "typing_off" })
    });
  } catch (_) {}
}

async function sendInstagramImage(recipientId, imageUrl) {
  const igId = process.env.IG_BUSINESS_ACCOUNT_ID || "me";
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  const res = await fetch(`https://graph.facebook.com/v21.0/${igId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      recipient: { id: recipientId },
      message: {
        attachment: {
          type: "image",
          payload: { url: imageUrl, is_reusable: true }
        }
      }
    })
  });
  if (!res.ok) {
    console.error("IG image send error:", res.status, await res.text());
  }
}

async function sendInstagramReply(recipientId, text) {
  const igId = process.env.IG_BUSINESS_ACCOUNT_ID || "me";
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  const res = await fetch(`https://graph.facebook.com/v21.0/${igId}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      recipient: { id: recipientId },
      message: { text: text.slice(0, 1000) }
    })
  });
  if (!res.ok) {
    console.error("IG send error:", res.status, await res.text());
  }
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, store: process.env.SHOPIFY_STORE_DOMAIN });
});

// Shopify ORDERS_CREATE webhook: auto-writes RTL Arabic Inspection Note + tags on EVERY website inspection order
app.post("/shopify/order-created", async (req, res) => {
  const hmac = req.headers["x-shopify-hmac-sha256"];
  const secret = process.env.SHOPIFY_CLIENT_SECRET;
  if (secret && hmac) {
    const digest = crypto.createHmac("sha256", secret).update(req.rawBody).digest("base64");
    try {
      if (!crypto.timingSafeEqual(Buffer.from(hmac), Buffer.from(digest))) {
        return res.sendStatus(401);
      }
    } catch {
      return res.sendStatus(401);
    }
  }
  res.sendStatus(200);
  try {
    const result = await enrichInspectionOrderFromWebhook(req.body || {});
    if (result.updated) console.log(`[Shopify Webhook] Added Arabic inspection note & tags to ${result.orderName}`);
  } catch (err) {
    console.error("[Shopify Webhook] Error:", err.message);
  }
});

app.get("/api/budget", (_req, res) => {
  const state = loadState();
  const maxUsd = getMaxBudgetUsd();
  res.json({ ...state, maxBudgetUsd: maxUsd, remainingUsd: Number(Math.max(0, maxUsd - state.estimatedUsd).toFixed(4)) });
});

app.get("/api/test-email", async (_req, res) => {
  const state = loadState();
  const maxUsd = getMaxBudgetUsd();
  const smtpConfigured = Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
  if (!smtpConfigured) {
    return res.status(400).json({
      ok: false,
      error: "SMTP_PASS is not set on Render yet. Add your 16-char Gmail App Password to SMTP_PASS in Render -> Environment."
    });
  }
  const subject = `Above Average Omar Bot — Live Usage Report (${state.month})`;
  const body = [
    `Above Average — Omar AI Bot Usage Summary (${state.month})`,
    ``,
    `Messages handled: ${state.requests}`,
    `Input tokens: ${state.inputTokens.toLocaleString()}`,
    `Output tokens: ${state.outputTokens.toLocaleString()}`,
    `Estimated spend: $${state.estimatedUsd.toFixed(4)} / $${maxUsd.toFixed(2)}`,
    `Remaining under cap: $${Math.max(0, maxUsd - state.estimatedUsd).toFixed(4)}`,
    ``,
    `Auto-alerts are active at 80% ($${(maxUsd * 0.8).toFixed(2)}) and 100% hard-stop ($${maxUsd.toFixed(2)}).`
  ].join("\n");
  await sendAlert(subject, body);
  res.json({ ok: true, sentTo: process.env.ALERT_EMAIL_TO || "kharoub40@gmail.com", subject, usage: state });
});

app.get("/api/logs", async (req, res) => {
  try {
    const limit = Number(req.query.limit || 100);
    const result = await fetchRecentChatLogs(limit);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get("/api/suggestions", (_req, res) => {
  res.json({ count: recentSuggestionsMemory.length, suggestions: recentSuggestionsMemory });
});

// Public website chat endpoint (used by the Shopify floating widget on abvavgwear.com)
app.post("/api/chat", async (req, res) => {
  try {
    const userId = String(req.body.userId || "web-guest");
    const message = String(req.body.message || "").trim();
    if (!message) return res.status(400).json({ error: "Empty message" });
    const reply = await handleCustomerMessage(userId, message, "Website");
    res.json(reply);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Local Browser Chat Tester (Full Arabic RTL + English + Inline Product Photos)
app.post("/api/test-chat", async (req, res) => {
  try {
    const userId = String(req.body.userId || "web-tester-1");
    const message = String(req.body.message || "").trim();
    if (!message) return res.status(400).json({ error: "Empty message" });
    const reply = await handleCustomerMessage(userId, message);
    res.json(reply);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/test", (_req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Above Average — IG DM Bot Tester</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: 'Cairo', -apple-system, BlinkMacSystemFont, sans-serif; background: #111; color: #f5f5f5; display: flex; justify-content: center; height: 100vh; }
    .chat { width: 100%; max-width: 480px; display: flex; flex-direction: column; height: 100vh; background: #181818; border-inline: 1px solid #2a2a2a; }
    .header { padding: 14px 16px; border-bottom: 1px solid #2a2a2a; display: flex; justify-content: space-between; align-items: center; }
    .header strong { font-size: 15px; }
    .header span { font-size: 12px; color: #9ca3af; }
    .msgs { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
    .msg { max-width: 84%; padding: 10px 13px; border-radius: 14px; font-size: 14px; line-height: 1.5; white-space: pre-wrap; unicode-bidi: plaintext; }
    .user { align-self: flex-end; background: #2563eb; color: #fff; border-bottom-right-radius: 4px; }
    .bot { align-self: flex-start; background: #262626; color: #f5f5f5; border-bottom-left-radius: 4px; }
    .photos { display: flex; gap: 8px; flex-wrap: wrap; align-self: flex-start; max-width: 84%; }
    .photos img { width: 150px; height: 180px; object-fit: cover; border-radius: 10px; border: 1px solid #333; }
    .bar { display: flex; gap: 8px; padding: 12px; border-top: 1px solid #2a2a2a; background: #141414; }
    .bar input { flex: 1; padding: 10px 12px; border-radius: 10px; border: 1px solid #333; background: #202020; color: #fff; font-family: inherit; font-size: 14px; }
    .bar button { padding: 10px 16px; border-radius: 10px; border: none; background: #fff; color: #111; font-weight: 700; cursor: pointer; font-family: inherit; }
    .bar button:disabled { opacity: 0.5; cursor: not-allowed; }
  </style>
</head>
<body>
  <div class="chat">
    <div class="header">
      <div><strong>Omar (عمر) · Above Average IG Bot</strong><br><span>Sales & Customer Care · Live Shopify Stock</span></div>
      <button onclick="resetChat()" style="background:#2a2a2a;color:#fff;border:none;padding:6px 10px;border-radius:8px;cursor:pointer;font-size:12px;">New Chat</button>
    </div>
    <div id="msgs" class="msgs"></div>
    <form id="form" class="bar">
      <input id="input" dir="auto" placeholder="اكتب رسالتك هنا أو بالإنجليزي..." autocomplete="off" />
      <button id="btn" type="submit">Send</button>
    </form>
  </div>
  <script>
    let uid = 'web-' + Date.now();
    const msgs = document.getElementById('msgs');
    const form = document.getElementById('form');
    const input = document.getElementById('input');
    const btn = document.getElementById('btn');
    function addMsg(cls, text) {
      const d = document.createElement('div');
      d.className = 'msg ' + cls;
      d.setAttribute('dir', 'auto');
      d.textContent = text;
      msgs.appendChild(d);
      msgs.scrollTop = msgs.scrollHeight;
    }
    function addPhotos(urls) {
      if (!urls || !urls.length) return;
      const wrap = document.createElement('div');
      wrap.className = 'photos';
      urls.forEach(u => {
        const img = document.createElement('img');
        img.src = u;
        wrap.appendChild(img);
      });
      msgs.appendChild(wrap);
      msgs.scrollTop = msgs.scrollHeight;
    }
    function resetChat() { uid = 'web-' + Date.now(); msgs.innerHTML = ''; }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      addMsg('user', text);
      btn.disabled = true;
      try {
        const r = await fetch('/api/test-chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: uid, message: text })
        });
        const data = await r.json();
        if (data.error) addMsg('bot', 'Error: ' + data.error);
        else { addPhotos(data.images); addMsg('bot', data.text); }
      } catch (err) {
        addMsg('bot', 'عذرا هاد مش من اختصاصي');
      } finally {
        btn.disabled = false;
        input.focus();
      }
    });
  </script>
</body>
</html>`);
});

// Meta Webhook Verification
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === process.env.META_VERIFY_TOKEN) {
    console.log("Meta webhook verified!");
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

// Incoming Instagram DMs
app.post("/webhook", async (req, res) => {
  if (!verifyMetaSignature(req)) {
    return res.sendStatus(403);
  }

  // Acknowledge immediately so Meta never retries
  res.sendStatus(200);

  try {
    const entries = req.body.entry || [];
    for (const entry of entries) {
      const messaging = entry.messaging || [];
      for (const event of messaging) {
        if (!event.message || event.message.is_echo || !event.message.text) continue;
        const senderId = event.sender && event.sender.id;
        const text = event.message.text.trim();
        if (!senderId || !text) continue;

        console.log(`[IG DM] From ${senderId}: ${text}`);
        await sendInstagramTyping(senderId, true);
        const { text: replyText, images } = await handleCustomerMessage(senderId, text, "Instagram");
        for (const imgUrl of images) {
          await sendInstagramImage(senderId, imgUrl);
        }
        await sendInstagramTyping(senderId, false);
        console.log(`[IG BOT] To ${senderId}: ${replyText}`);
        await sendInstagramReply(senderId, replyText);
      }
    }
  } catch (err) {
    console.error("Webhook handling error:", err);
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Above Average IG-Shopify Bot running on port ${PORT}`);
  // Pre-warm Shopify token & catalog cache on boot so first customer reply is instant
  getCatalog(true).catch(() => {});
});
