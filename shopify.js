const SHOPIFY_API_VERSION = "2025-10";

let cachedToken = null;
let tokenExpiresAt = 0;
let cachedCatalog = null;
let catalogCachedAt = 0;

async function getAccessToken() {
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt - 60_000) return cachedToken;

  const domain = process.env.SHOPIFY_STORE_DOMAIN;
  const clientId = process.env.SHOPIFY_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_CLIENT_SECRET;

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "client_credentials"
  });

  const res = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  if (!res.ok) {
    throw new Error(`Shopify OAuth failed (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  cachedToken = data.access_token;
  tokenExpiresAt = now + (Number(data.expires_in || 86400) * 1000);
  return cachedToken;
}

async function shopifyGraphQL(query, variables = {}) {
  const token = await getAccessToken();
  const domain = process.env.SHOPIFY_STORE_DOMAIN;
  const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "X-Shopify-Access-Token": token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ query, variables })
  });
  const json = await res.json();
  if (json.errors && json.errors.length) {
    throw new Error(`Shopify GraphQL error: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

async function getCatalog(forceRefresh = false) {
  if (!forceRefresh && cachedCatalog && Date.now() - catalogCachedAt < 60_000) {
    return cachedCatalog;
  }

  const data = await shopifyGraphQL(`{
    products(first: 50, query: "status:active") {
      nodes {
        id
        title
        handle
        descriptionHtml
        featuredImage { url }
        images(first: 5) { nodes { url } }
        options { name values }
        variants(first: 50) {
          nodes {
            id
            title
            price
            availableForSale
            inventoryQuantity
            selectedOptions { name value }
          }
        }
      }
    }
  }`);

  cachedCatalog = data.products.nodes.map((p) => {
    const sizeIdx = p.options.findIndex((o) => {
      const n = o.name.toLowerCase().trim();
      return n.includes("size") || n.includes("مقاس");
    });
    const descHtml = p.descriptionHtml || "";
    const descText = descHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const chartImgMatch = descHtml.match(/<img[^>]+src="([^"]+)"/i);
    const images = (p.images && p.images.nodes ? p.images.nodes.map((i) => i.url) : []).filter(Boolean);
    if (p.featuredImage && p.featuredImage.url && !images.includes(p.featuredImage.url)) {
      images.unshift(p.featuredImage.url);
    }
    return {
      id: p.id,
      title: p.title,
      handle: p.handle,
      description: descText,
      images,
      sizeChartImage: chartImgMatch ? chartImgMatch[1] : null,
      sizeIndex: sizeIdx,
      sizes: sizeIdx >= 0 ? p.options[sizeIdx].values : [],
      options: p.options,
      variants: p.variants.nodes.map((v) => ({
        id: v.id,
        title: v.title,
        price: Number(v.price),
        available: v.availableForSale && v.inventoryQuantity > 0,
        qty: Number(v.inventoryQuantity || 0),
        options: v.selectedOptions.map((o) => o.value)
      }))
    };
  });
  catalogCachedAt = Date.now();
  return cachedCatalog;
}

function findProduct(catalog, queryText) {
  const q = String(queryText || "").toLowerCase().trim();
  return (
    catalog.find((p) => p.title.toLowerCase() === q || p.handle.toLowerCase() === q) ||
    catalog.find((p) => p.title.toLowerCase().includes(q) || q.includes(p.title.toLowerCase()))
  );
}

const COLOR_MAP = {
  "أسود": "black", "اسود": "black", "سوداء": "black", "سودا": "black",
  "أبيض": "white", "ابيض": "white", "بيضاء": "white", "بيضا": "white",
  "رمادي": "gray", "سكني": "gray", "رصاصي": "gray", "grey": "gray",
  "بيج": "beige", "بني": "beige",
  "أحمر": "red", "احمر": "red", "خمري": "rust red",
  "أزرق": "blue", "ازرق": "blue", "كحلي": "twilight blue",
  "بنفسجي": "purple", "برتقالي": "orange"
};

function normalizeColor(c) {
  const s = String(c || "").toLowerCase().trim();
  return COLOR_MAP[s] || s;
}

function findVariant(product, { color, size }) {
  const norm = (s) => String(s || "").toLowerCase().trim();
  const normColor = normalizeColor(color);
  return product.variants.find((v) => {
    const sizeOk = !size || (product.sizeIndex >= 0 && norm(v.options[product.sizeIndex]) === norm(size));
    const colorOk =
      !normColor ||
      v.options.some((opt, idx) => idx !== product.sizeIndex && (norm(opt) === normColor || norm(opt).includes(normColor)));
    return sizeOk && colorOk;
  });
}

function getAdjacentInspectionSizes(product, mainVariant, neededQty = 1) {
  if (product.sizeIndex < 0 || !mainVariant) return [];
  const currentSize = mainVariant.options[product.sizeIndex];
  const idx = product.sizes.indexOf(currentSize);
  const adjacent = [];
  if (idx > 0) adjacent.push(product.sizes[idx - 1]);
  if (idx >= 0 && idx < product.sizes.length - 1) adjacent.push(product.sizes[idx + 1]);

  return adjacent.map((adjSize) => {
    const match = product.variants.find((v) =>
      v.options.every((opt, i) => (i === product.sizeIndex ? opt === adjSize : opt === mainVariant.options[i]))
    );
    const inStock = Boolean(match && match.available && match.qty >= neededQty);
    return {
      size: adjSize,
      available: inStock,
      stock: match ? match.qty : 0,
      variantId: match ? match.id : null
    };
  });
}

function buildArabicOrderNote({ resolvedItems, deliveryFee, totalJod, deliveryNote }) {
  const RLM = "\u200F";
  const inspected = resolvedItems.filter((i) => i.inspection && i.extraSize);
  const lines = [];

  // Only include deliveryNote if customer actually gave a delivery time/driver note (not empty / not "none")
  const cleanNote = String(deliveryNote || "").trim();
  const isEmptyNote = !cleanNote || /^(none|no|لا|لا يوجد|ما في|مافي|عادي|-)$/i.test(cleanNote);
  if (!isEmptyNote) {
    lines.push(`${RLM}ملاحظة التوصيل: ${cleanNote}`);
    lines.push("");
  }

  if (inspected.length > 0) {
    const totalExtra = inspected.reduce((s, i) => s + i.quantity, 0);
    const driverSummary = inspected
      .map((i) =>
        i.quantity > 1
          ? `${i.productTitle} (مقاس إضافي: ${i.extraSize} × ${i.quantity} قطع)`
          : `${i.productTitle} (مقاس إضافي: ${i.extraSize})`
      )
      .join(" + ");
    lines.push(
      `${RLM}طلب معاينة: يوجد ${totalExtra > 1 ? `${totalExtra} قطع إضافية` : "قطعة إضافية"} للمعاينة (${driverSummary}) – يجب على الزبون إرجاع القطع غير المختارة للمندوب.`
    );
    lines.push("");
    lines.push(`${RLM}طلب معاينة – يرجى تجهيز القطع التالية:`);
    inspected.forEach((item, idx) => {
      lines.push(
        `${RLM}${idx + 1}. ${item.productTitle}: المقاس الأساسي (${item.variantTitle}) + مقاس إضافي للمعاينة (${item.extraSize}${item.quantity > 1 ? ` × ${item.quantity}` : ""})`
      );
    });
    lines.push("");
  }

  lines.push(`${RLM}تفاصيل الحساب (للمندوب):`);
  resolvedItems.forEach((item) => {
    const lineTotal = (item.unitPrice * item.quantity).toFixed(2);
    lines.push(`${RLM}• ${item.productTitle} (${item.variantTitle}) × ${item.quantity}: ${lineTotal} دينار`);
  });
  lines.push(`${RLM}• التوصيل: ${deliveryFee} دينار`);
  lines.push(`${RLM}• الإجمالي النهائي (شامل التوصيل ${deliveryFee} دينار): ${totalJod.toFixed(2)} دينار`);

  if (inspected.length > 0) {
    lines.push("");
    lines.push(`${RLM}في حال الإرجاع (خصم قيمة القطعة من الإجمالي):`);
    resolvedItems.forEach((item) => {
      const newTotal = Math.max(deliveryFee, totalJod - item.unitPrice).toFixed(2);
      lines.push(
        `${RLM}• في حال إرجاع ${item.productTitle}: ${totalJod.toFixed(2)} - ${item.unitPrice.toFixed(2)} = ${newTotal} دينار`
      );
    });
    lines.push("");
    lines.push(`${RLM}يرجى تجهيز القطع للمعاينة.`);
  }

  return lines.join("\n");
}

async function createInstagramCODOrder({ customerName, phone, email, city, address, deliveryNote, items }) {
  // Hard backend validation: Name, Jordan Phone, and Detailed Location are mandatory
  const cleanName = String(customerName || "").trim();
  const rawDigits = String(phone || "").replace(/\D/g, "");
  const cleanCity = String(city || "").trim();
  const cleanAddress = String(address || "").trim();

  if (cleanName.length < 2) {
    return { ok: false, error: "Customer full name is required before creating an order." };
  }
  if (rawDigits.length < 9) {
    return { ok: false, error: "A valid Jordan phone number (e.g. 079xxxxxxx) is required before creating an order." };
  }
  if (!cleanCity || cleanAddress.length < 4 || cleanAddress.toLowerCase() === cleanCity.toLowerCase()) {
    return {
      ok: false,
      error: "Detailed location is required (City + Area/Neighborhood, e.g. عمان، تلاع العلي) before creating an order."
    };
  }

  // Normalize Jordan phone to E.164 (+9627xxxxxxxx) for Shopify Customer linking
  let e164Phone = `+${rawDigits}`;
  if (rawDigits.startsWith("07") && rawDigits.length === 10) {
    e164Phone = `+962${rawDigits.slice(1)}`;
  } else if (rawDigits.startsWith("7") && rawDigits.length === 9) {
    e164Phone = `+962${rawDigits}`;
  } else if (rawDigits.startsWith("00962")) {
    e164Phone = `+${rawDigits.slice(2)}`;
  }

  const catalog = await getCatalog(true);
  const maxInspection = Number(process.env.MAX_INSPECTION_PIECES || 3);
  const deliveryFee = Number(process.env.DELIVERY_FEE_JOD || 3);

  const resolvedItems = [];
  let totalInspectionPieces = 0;

  for (const reqItem of items) {
    const product = findProduct(catalog, reqItem.product);
    if (!product) {
      return { ok: false, error: `Product not found: ${reqItem.product}` };
    }
    const variant = findVariant(product, { color: reqItem.color, size: reqItem.size });
    if (!variant) {
      return { ok: false, error: `Variant not found for ${product.title} (${reqItem.color || ""} ${reqItem.size || ""})` };
    }
    const qty = Math.max(1, Number(reqItem.quantity || 1));
    if (!variant.available || variant.qty < qty) {
      return { ok: false, error: `Insufficient stock for ${product.title} (${variant.title}). Available: ${variant.qty}` };
    }

    let extraSize = null;
    if (reqItem.inspection && reqItem.extra_size) {
      totalInspectionPieces += qty;
      if (totalInspectionPieces > maxInspection) {
        return {
          ok: false,
          error: `Max ${maxInspection} inspection pieces allowed per order. Requested: ${totalInspectionPieces}.`
        };
      }
      const adj = getAdjacentInspectionSizes(product, variant, qty);
      const validAdj = adj.find((a) => a.size.toLowerCase() === String(reqItem.extra_size).toLowerCase() && a.available);
      if (!validAdj) {
        return {
          ok: false,
          error: `Extra size "${reqItem.extra_size}" is not an in-stock ±1 adjacent size for ${product.title} (${variant.title}). Allowed: ${adj.filter((a) => a.available).map((a) => a.size).join(", ") || "none"}`
        };
      }
      extraSize = validAdj.size;
    }

    resolvedItems.push({
      productTitle: product.title,
      variantId: variant.id,
      variantTitle: variant.title,
      unitPrice: variant.price,
      quantity: qty,
      inspection: Boolean(extraSize),
      extraSize
    });
  }

  const subtotal = resolvedItems.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
  const totalJod = subtotal + deliveryFee;
  const hasInspection = resolvedItems.some((i) => i.inspection);

  const note = buildArabicOrderNote({ resolvedItems, deliveryFee, totalJod, deliveryNote });
  const tags = ["Instagram-DM", "COD"];
  if (hasInspection) tags.push("طلب معاينة", "INSPECTION-HOLD");

  const nameParts = String(customerName || "Instagram Customer").trim().split(/\s+/);
  const firstName = nameParts[0];
  const lastName = nameParts.slice(1).join(" ") || "-";

  // Create real COD order directly using write_orders (UNFULFILLED + PENDING)
  const orderLineItems = resolvedItems.map((i) => {
    const properties = [];
    if (i.inspection) {
      properties.push({ name: "طلب معاينة", value: "نعم" });
      properties.push({ name: "مقاس إضافي للمعاينة", value: i.extraSize });
      properties.push({ name: "كمية المعاينة الإضافية", value: String(i.quantity) });
    }
    return {
      variantId: i.variantId,
      quantity: i.quantity,
      requiresShipping: true,
      properties
    };
  });

  const customerToUpsert = {
    firstName,
    lastName,
    phone: e164Phone
  };
  if (email && email.includes("@")) {
    customerToUpsert.email = email.trim();
  }

  const addressObj = {
    firstName,
    lastName,
    phone: e164Phone,
    address1: cleanAddress,
    city: cleanCity || "Amman",
    countryCode: "JO"
  };

  let orderRes;
  const orderInputBase = {
    currency: "JOD",
    financialStatus: "PENDING",
    note,
    tags,
    email: email && email.includes("@") ? email.trim() : undefined,
    phone: e164Phone,
    lineItems: orderLineItems,
    shippingLines: [
      {
        title: "Standard Delivery (Jordan)",
        priceSet: { shopMoney: { amount: deliveryFee, currencyCode: "JOD" } }
      }
    ],
    shippingAddress: addressObj,
    billingAddress: addressObj
  };

  const ORDER_MUTATION = `mutation orderCreate($order: OrderCreateOrderInput!) {
    orderCreate(order: $order) {
      order {
        id
        name
        displayFulfillmentStatus
        displayFinancialStatus
        totalPriceSet { shopMoney { amount currencyCode } }
      }
      userErrors { field message }
    }
  }`;

  try {
    orderRes = await shopifyGraphQL(ORDER_MUTATION, {
      order: { ...orderInputBase, customer: { toUpsert: customerToUpsert } }
    });
  } catch (err) {
    // Fallback if write_customers scope is not yet enabled on the app
    if (String(err.message || "").includes("ACCESS_DENIED") || String(err.message || "").includes("customer")) {
      orderRes = await shopifyGraphQL(ORDER_MUTATION, { order: orderInputBase });
    } else {
      throw err;
    }
  }

  if (orderRes.orderCreate.userErrors.length) {
    return { ok: false, error: orderRes.orderCreate.userErrors.map((e) => e.message).join("; ") };
  }

  const order = orderRes.orderCreate.order;
  return {
    ok: true,
    orderName: order.name,
    orderId: order.id,
    fulfillmentStatus: order.displayFulfillmentStatus || "UNFULFILLED",
    financialStatus: order.displayFinancialStatus || "PENDING",
    totalJod: Number(order.totalPriceSet.shopMoney.amount),
    tags,
    notePreview: note
  };
}

async function enrichInspectionOrderFromWebhook(orderPayload) {
  const lineItems = orderPayload.line_items || [];
  const inspected = [];
  for (const li of lineItems) {
    const props = {};
    (li.properties || []).forEach((p) => { props[p.name] = p.value; });
    if (props["طلب معاينة"] === "نعم" && props["مقاس إضافي للمعاينة"]) {
      const extraQty = Math.max(1, Number(props["كمية المعاينة الإضافية"] || li.quantity || 1));
      inspected.push({
        productTitle: li.title,
        variantTitle: li.variant_title || "",
        unitPrice: Number(li.price || 0),
        quantity: extraQty,
        inspection: true,
        extraSize: props["مقاس إضافي للمعاينة"]
      });
    }
  }
  if (!inspected.length) return { skipped: true };

  // Build exact RTL Arabic note using actual order totals (respecting bundle discounts!)
  const RLM = "\u200F";
  const totalJod = Number(orderPayload.total_price || 0);
  const shipJod = (orderPayload.shipping_lines || []).reduce((s, x) => s + Number(x.price || 0), 0);
  const totalExtra = inspected.reduce((s, i) => s + i.quantity, 0);
  const pieceWord = totalExtra > 1 ? `${totalExtra} قطع إضافية` : "قطعة إضافية";
  const driverParts = inspected.map((i) =>
    i.quantity > 1
      ? `${i.productTitle} (مقاس إضافي: ${i.extraSize} × ${i.quantity} قطع)`
      : `${i.productTitle} (مقاس إضافي: ${i.extraSize})`
  );

  const lines = [
    `${RLM}طلب معاينة: يوجد ${pieceWord} للمعاينة (${driverParts.join(" + ")}) – يجب على الزبون إرجاع القطع غير المختارة للمندوب.`,
    "",
    `${RLM}طلب معاينة – يرجى تجهيز القطع التالية:`
  ];
  inspected.forEach((item, idx) => {
    lines.push(
      `${RLM}${idx + 1}. ${item.productTitle}: المقاس الأساسي (${item.variantTitle}) + مقاس إضافي للمعاينة (${item.extraSize}${item.quantity > 1 ? ` × ${item.quantity} قطع` : ""})`
    );
  });

  lines.push("", `${RLM}تفاصيل الحساب (للمندوب):`);
  const retLines = [];
  for (const li of lineItems) {
    const qty = Number(li.quantity || 1);
    const totalDisc = (li.discount_allocations || []).reduce((s, d) => s + Number(d.amount || 0), 0);
    const lineTotal = Math.max(0, Number(li.price || 0) * qty - totalDisc);
    const unitNet = lineTotal / qty;
    lines.push(`${RLM}• ${li.title} (${li.variant_title || ""}) × ${qty}: ${lineTotal.toFixed(2)} دينار`);
    const newTotal = Math.max(shipJod, totalJod - unitNet);
    retLines.push(`${RLM}• في حال إرجاع قطعة من ${li.title}: ${totalJod.toFixed(2)} - ${unitNet.toFixed(2)} = ${newTotal.toFixed(2)} دينار`);
  }
  lines.push(`${RLM}• التوصيل: ${shipJod.toFixed(2)} دينار`);
  lines.push(`${RLM}• الإجمالي النهائي (شامل التوصيل): ${totalJod.toFixed(2)} دينار`);
  lines.push("", `${RLM}في حال الإرجاع (خصم قيمة القطعة من الإجمالي):`, ...retLines, "", `${RLM}يرجى تجهيز القطع للمعاينة.`);

  const note = lines.join("\n");
  const existingTags = String(orderPayload.tags || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  const newTags = [...new Set([...existingTags, "طلب معاينة", "INSPECTION-HOLD"])];

  const gid = orderPayload.admin_graphql_api_id || `gid://shopify/Order/${orderPayload.id}`;
  await shopifyGraphQL(
    `mutation orderUpdate($input: OrderInput!) {
      orderUpdate(input: $input) {
        order { id name }
        userErrors { field message }
      }
    }`,
    { input: { id: gid, note, tags: newTags } }
  );
  return { updated: true, orderName: orderPayload.name };
}

module.exports = {
  getCatalog,
  findProduct,
  findVariant,
  getAdjacentInspectionSizes,
  createInstagramCODOrder,
  enrichInspectionOrderFromWebhook
};
