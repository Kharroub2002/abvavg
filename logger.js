const { shopifyGraphQL } = require("./shopify");

const METAOBJECT_TYPE = "omar_chat_log";
const SUGGESTION_TYPE = "omar_product_suggestion";
let definitionReady = false;
let suggestionDefReady = false;
const recentSuggestionsMemory = [];

async function ensureLogDefinition() {
  if (definitionReady) return true;
  try {
    const existing = await shopifyGraphQL(`{
      metaobjectDefinitionByType(type: "${METAOBJECT_TYPE}") { id type }
    }`);
    if (existing.metaobjectDefinitionByType) {
      definitionReady = true;
      return true;
    }

    const created = await shopifyGraphQL(
      `mutation metaobjectDefinitionCreate($definition: MetaobjectDefinitionCreateInput!) {
        metaobjectDefinitionCreate(definition: $definition) {
          metaobjectDefinition { id type }
          userErrors { field message }
        }
      }`,
      {
        definition: {
          name: "Omar Chat Logs",
          type: METAOBJECT_TYPE,
          displayNameKey: "customer_message",
          fieldDefinitions: [
            { key: "timestamp", name: "Timestamp", type: "single_line_text_field" },
            { key: "channel", name: "Channel", type: "single_line_text_field" },
            { key: "session_id", name: "Session ID", type: "single_line_text_field" },
            { key: "customer_message", name: "Customer Message", type: "multi_line_text_field" },
            { key: "omar_reply", name: "Omar Reply", type: "multi_line_text_field" }
          ]
        }
      }
    );
    if (!created.metaobjectDefinitionCreate.userErrors.length) {
      definitionReady = true;
      return true;
    }
  } catch (_) {
    // Scope read_metaobjects / write_metaobjects not yet enabled — silent skip
  }
  return false;
}

async function logChatTurn({ channel = "Website", sessionId, customerMessage, omarReply }) {
  try {
    const ready = await ensureLogDefinition();
    if (!ready) return;

    await shopifyGraphQL(
      `mutation metaobjectCreate($metaobject: MetaobjectCreateInput!) {
        metaobjectCreate(metaobject: $metaobject) {
          metaobject { id }
          userErrors { field message }
        }
      }`,
      {
        metaobject: {
          type: METAOBJECT_TYPE,
          fields: [
            { key: "timestamp", value: new Date().toISOString() },
            { key: "channel", value: String(channel) },
            { key: "session_id", value: String(sessionId || "unknown") },
            { key: "customer_message", value: String(customerMessage || "").slice(0, 2000) },
            { key: "omar_reply", value: String(omarReply || "").slice(0, 2000) }
          ]
        }
      }
    );
  } catch (_) {
    // Never block or slow down customer chat
  }
}

async function fetchRecentChatLogs(limit = 100) {
  const ready = await ensureLogDefinition();
  if (!ready) {
    return { ok: false, error: "Add read_metaobjects,write_metaobjects scopes to Antigravity agent in Shopify Dev Dashboard first." };
  }
  const data = await shopifyGraphQL(
    `{
      metaobjects(type: "${METAOBJECT_TYPE}", first: ${Math.min(250, limit)}, reverse: true) {
        nodes {
          id
          fields { key value }
        }
      }
    }`
  );
  const rows = (data.metaobjects.nodes || []).map((n) => {
    const obj = { id: n.id };
    (n.fields || []).forEach((f) => { obj[f.key] = f.value; });
    return obj;
  });
  return { ok: true, count: rows.length, logs: rows };
}

async function ensureSuggestionDefinition() {
  if (suggestionDefReady) return true;
  try {
    const existing = await shopifyGraphQL(`{
      metaobjectDefinitionByType(type: "${SUGGESTION_TYPE}") { id type }
    }`);
    if (existing.metaobjectDefinitionByType) {
      suggestionDefReady = true;
      return true;
    }

    const created = await shopifyGraphQL(
      `mutation metaobjectDefinitionCreate($definition: MetaobjectDefinitionCreateInput!) {
        metaobjectDefinitionCreate(definition: $definition) {
          metaobjectDefinition { id type }
          userErrors { field message }
        }
      }`,
      {
        definition: {
          name: "Omar Product Suggestions",
          type: SUGGESTION_TYPE,
          displayNameKey: "suggestion",
          fieldDefinitions: [
            { key: "timestamp", name: "Timestamp", type: "single_line_text_field" },
            { key: "channel", name: "Channel", type: "single_line_text_field" },
            { key: "suggestion", name: "Requested Piece / Color", type: "single_line_text_field" },
            { key: "customer_note", name: "Customer Note", type: "multi_line_text_field" }
          ]
        }
      }
    );
    if (!created.metaobjectDefinitionCreate.userErrors.length) {
      suggestionDefReady = true;
      return true;
    }
  } catch (_) {}
  return false;
}

async function logProductSuggestion({ channel = "Website", suggestion, customerNote = "" }) {
  const entry = {
    timestamp: new Date().toISOString(),
    channel: String(channel),
    suggestion: String(suggestion || "").slice(0, 250),
    customerNote: String(customerNote || "").slice(0, 1000)
  };
  recentSuggestionsMemory.unshift(entry);
  if (recentSuggestionsMemory.length > 100) recentSuggestionsMemory.pop();

  try {
    const ready = await ensureSuggestionDefinition();
    if (!ready) return { saved: true, storage: "memory" };
    await shopifyGraphQL(
      `mutation metaobjectCreate($metaobject: MetaobjectCreateInput!) {
        metaobjectCreate(metaobject: $metaobject) {
          metaobject { id }
          userErrors { field message }
        }
      }`,
      {
        metaobject: {
          type: SUGGESTION_TYPE,
          fields: [
            { key: "timestamp", value: entry.timestamp },
            { key: "channel", value: entry.channel },
            { key: "suggestion", value: entry.suggestion },
            { key: "customer_note", value: entry.customerNote }
          ]
        }
      }
    );
    return { saved: true, storage: "shopify" };
  } catch (_) {
    return { saved: true, storage: "memory" };
  }
}

module.exports = { logChatTurn, fetchRecentChatLogs, logProductSuggestion, recentSuggestionsMemory };
