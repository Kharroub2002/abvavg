const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");

const BUDGET_FILE = path.join(__dirname, "monthly_budget.json");

// Conservative pricing estimate for Gemini Flash-Lite (USD per 1M tokens)
const INPUT_COST_PER_M = 0.10;
const OUTPUT_COST_PER_M = 0.40;

function currentMonthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function loadState() {
  const month = currentMonthKey();
  try {
    if (fs.existsSync(BUDGET_FILE)) {
      const data = JSON.parse(fs.readFileSync(BUDGET_FILE, "utf8"));
      if (data.month === month) return data;
    }
  } catch (_) {}
  return { month, inputTokens: 0, outputTokens: 0, estimatedUsd: 0, requests: 0, alert80Sent: false, alert100Sent: false };
}

function saveState(state) {
  try {
    fs.writeFileSync(BUDGET_FILE, JSON.stringify(state, null, 2), "utf8");
  } catch (_) {}
}

function getMaxBudgetUsd() {
  return Number(process.env.MAX_MONTHLY_BUDGET_USD || 10);
}

async function sendAlert(subject, text) {
  console.warn(`[BUDGET ALERT] ${subject} — ${text}`);

  // 1. Send Email Alert to kharoub40@gmail.com (via Gmail SMTP / App Password)
  const emailTo = process.env.ALERT_EMAIL_TO || "kharoub40@gmail.com";
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  if (emailTo && smtpUser && smtpPass) {
    try {
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: { user: smtpUser, pass: smtpPass }
      });
      await transporter.sendMail({
        from: `"Above Average Bot" <${smtpUser}>`,
        to: emailTo,
        subject,
        text
      });
      console.log(`[BUDGET ALERT] Email sent to ${emailTo}`);
    } catch (err) {
      console.error("[BUDGET ALERT] Email error:", err.message);
    }
  }

  // 2. Optional Webhook Alert (Discord / Slack / WhatsApp webhook)
  const webhookUrl = process.env.BUDGET_ALERT_WEBHOOK_URL;
  if (!webhookUrl) return;
  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: `⚠️ **${subject}**\n${text}`, text: `${subject}: ${text}` })
    });
  } catch (_) {}
}

function checkBudgetAllowed() {
  const state = loadState();
  const maxUsd = getMaxBudgetUsd();
  if (state.estimatedUsd >= maxUsd) {
    return { allowed: false, state, maxUsd };
  }
  return { allowed: true, state, maxUsd };
}

async function recordUsage(usageMetadata) {
  const state = loadState();
  const maxUsd = getMaxBudgetUsd();
  const inTok = Number((usageMetadata && usageMetadata.promptTokenCount) || 0);
  const outTok = Number((usageMetadata && usageMetadata.candidatesTokenCount) || 0);

  state.inputTokens += inTok;
  state.outputTokens += outTok;
  state.requests += 1;
  state.estimatedUsd = Number(
    ((state.inputTokens / 1_000_000) * INPUT_COST_PER_M + (state.outputTokens / 1_000_000) * OUTPUT_COST_PER_M).toFixed(6)
  );

  if (!state.alert80Sent && state.estimatedUsd >= maxUsd * 0.8) {
    state.alert80Sent = true;
    await sendAlert(
      "Above Average Omar Bot — 80% Monthly Budget Reached",
      `Estimated spend for ${state.month}: $${state.estimatedUsd.toFixed(2)} / $${maxUsd.toFixed(2)} (${state.requests} messages).`
    );
  }
  if (!state.alert100Sent && state.estimatedUsd >= maxUsd) {
    state.alert100Sent = true;
    await sendAlert(
      "Above Average Omar Bot — 100% Monthly Cap Hit ($" + maxUsd.toFixed(2) + ")",
      `Bot auto-paused AI replies for ${state.month} and switched to WhatsApp fallback (0791513936).`
    );
  }

  saveState(state);
  return { state, maxUsd };
}

module.exports = { checkBudgetAllowed, recordUsage, loadState, getMaxBudgetUsd, sendAlert };
