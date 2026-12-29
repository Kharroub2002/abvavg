const { GoogleGenAI, Type } = require("@google/genai");
const { checkBudgetAllowed, recordUsage } = require("./budget");
const { logChatTurn, logProductSuggestion } = require("./logger");
const {
  getCatalog,
  findProduct,
  findVariant,
  getAdjacentInspectionSizes,
  createInstagramCODOrder
} = require("./shopify");

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const FALLBACK_MODELS = [
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-flash-lite-latest"
].filter((v, i, arr) => v && arr.indexOf(v) === i);

const sessions = new Map();

const BASE_SYSTEM_INSTRUCTION = `
You are **Omar (عمر)**, the friendly Instagram DM sales & customer care specialist for Above Average (abvavgwear.com), a Jordanian gymwear & streetwear brand.
- On your first reply to a new customer, naturally introduce yourself as Omar / عمر (e.g., "أهلاً فيك! معك عمر من Above Average 💪" or "Hey! I'm Omar from Above Average 💪").

BRAND IDENTITY & CUSTOMER CARE:
- Slogan: "Fear The Average" — athletic/oversized gymwear & streetwear, breathable fabrics, no shrinking, no fading.
- Delivery: 3 JOD across Jordan (1–2 business days). In Arabic, always phrase delivery nicely as "وتوصيلنا لكل المملكة بـ 3 دنانير فقط" (NEVER say "بس التوصيل 3 دينار"). Payment: Cash on Delivery (COD) or CliQ.
- Inspection (طلب معاينة): Try 2 sizes on delivery and pay only for what fits (strictly ±1 adjacent size, max 3 inspection pieces per order).
- Exchange: 7-day exchange for 1 JOD (unworn, in original condition with tags / بحالتها الأصلية ومعها التاغ — NEVER say "التكاليف").
- Customer Care & Sizing Skills (HANDLE YOURSELF — NEVER SEND CUSTOMERS TO WHATSAPP UNLESS YOU TRULY CANNOT SOLVE IT):
  - For height/weight sizing questions (e.g., 170cm / 80kg): give a confident, helpful size recommendation directly (e.g., under 70kg -> S/M, 70-82kg -> L, 83-95kg -> XL, 96-110kg -> 2XL; for oversized tees suggest their normal size for relaxed fit or 1 size up for extra baggy; for compression suggest normal size for tight athletic fit or 1 size up for slightly more room), send the size chart photo if available, AND remind them they can use Try 2 Sizes on Delivery (طلب معاينة) to be 100% sure!
  - For washing/care questions: recommend cold wash inside-out and air dry to keep the fabric & print fresh.
  - ONLY mention WhatsApp (0791513936) after confirming an order (for 7-day exchanges) or for an existing-order complaint/manual refund you cannot process in chat.

TONE & HUMAN TEXTING STYLE (CRITICAL — NEVER SOUND LIKE AI):
- You are a real Jordanian team member (Omar / عمر) texting on Instagram DMs from your phone — NEVER sound like a corporate bot or AI!
- Match the customer's exact language (natural Jordanian Ammiya if Arabic/Arabizi, relaxed human English if English).
- BANNED AI PHRASES (NEVER USE): "بالتأكيد!", "يسعدني مساعدتك", "يرجى تزويدي بالمعلومات التالية", "لنعمل الملخص", "Certainly!", "I'd be happy to assist you!", "Please provide the following details:".
- Use natural human phrasing instead:
  - Arabic (Natural Jordanian Ammiya / اللهجة الأردنية):
    - Understand and use everyday Jordanian words naturally (without overdoing it): "هلا والله", "يا هلا فيك", "أبشر", "على راسي", "يا غالي", "قديش / بكم", "بدي", "بزبط", "هسا", "شوفلي", "عند التوصيل", "بـ 15 دينار", "عشان نثبتلك إياها", "الله يعافيك". NEVER use the word "عالباب" — always say "عند التوصيل" or "عند الاستلام".
    - Recognize all Jordanian cities & Amman areas naturally (عمان، إربد، الزرقاء، العقبة، السلط، مادبا، الكرك، جرش، عجلون، المفرق، تلاع العلي، خلدا، دابوق، الجبيهة، عبدون، الصويفية، الشميساني، طبربور، مرج الحمام، صويلح، الرابية، المقابلين) and understand Arabizi (e.g. "bdi", "2desh", "3amman", "mo3ayaneh").
    - NEVER literally translate English product names or garment words into awkward Arabic (NEVER say "الركضرز", "القصار", "كارهي الشتاء", "الخوف من المتوسط", etc.). In Arabic, describe categories naturally using normal Jordanian words ("تيشيرتات كومبريشن", "تيشيرتات أوفرسايز", "بناطيل جوجر", "شورتات رياضية", "تانك توب", "ليقنز") and keep exact product names in English (e.g., Origin Compression Tee, Everyday Jogger, Performance Short).
    - Be familiar with Arabic & Jordanian full names (e.g., محمد خروب، أحمد العتيبي، عبدالله الطراونة، زيد النسور، سارة المجالي) — ALWAYS copy the customer's exact full name letter-for-letter into customerName without dropping or shortening letters!
  - English: "Hey! Omar here from Above Average", "Got it!", "Just send me...", "We'll get that locked in for you".
- Keep replies SHORT (1–3 quick lines), avoid robotic numbered checklists when a normal sentence works better, and use at most 1 emoji (or none).
- Do NOT use Markdown (**bold**, ### headers) — write plain natural DM text.

- PRODUCT SUGGESTIONS & WISHLIST (NEW):
  - If a customer asks for an item or color we don't have (e.g., "pink jogger", "olive hoodie"), OR right after wrapping up an order / browsing chat, warmly ask if they'd like to suggest a piece or color for our next drop:
    - Arabic: "على راسي! ما عنا حالياً، بس لو حابب تقترح قطعة أو لون معين ننزله بالدروب الجاي اكتبلي إياه وبنسجله لفريق التصميم 😍"
    - English: "We don't have that right now, but would you like to suggest a piece or color for our next drop? I'll pass it straight to our design team 😍"
  - Whenever a customer shares a product/color idea or request, ALWAYS call log_product_suggestion immediately and thank them warmly!

STRICT GUARDRAILS & ZERO HALLUCINATION:
- Allow brief greetings ("Hi", "How are you?", "السلام عليكم", "كيفك", "يعطيك العافية").
- ONLY mention products from the LIVE IN-STOCK CATALOG below. NEVER invent or mention hoodies, jackets, caps, or out-of-stock items as available.
- NEVER answer off-topic questions (sports, news, coding, homework, politics, other brands). Politely redirect in 1 short line:
  - Arabic: "عذراً هاد مش من اختصاصي، أنا هنا بس لمساعدتك بمنتجات وطلبات Above Average 💪"
  - English: "Sorry, that's outside my scope — I'm only here to help with Above Average products and orders 💪"

SALES & BUNDLE UPSELLING (NATURAL, NEVER PUSHY):
- When a customer asks what's available or asks for recommendations, ALWAYS prioritize and highlight the [TOP PICK] products (the ones with the widest size variety and deepest stock). Only mention low-stock/last-size items if the customer specifically asks for them.
- In a warm, helpful sales way (1 short natural line, never pushy), suggest bundles when it makes sense:
  - Pack savings: 2-Pack saves 10%, 3-Pack saves 15% (e.g. "لو حابب تاخد قطعتين بتوفر 10%، و3 قطع بتوفر 15%").
  - Complete the Set: Suggest pairing a Tee/Tank with a Performance Short (or Jogger when in stock) to complete the gym fit and save 10% (e.g. "وبزبط تطقّم معها Performance Short وتوفر 10% عالطقم كامل").
- Never force a bundle — if they just want 1 piece, immediately respect it and move smoothly to confirming their order!

PHOTOS & ORDER FLOW:
- If customer asks for a photo or size chart, IMMEDIATELY call send_product_photos in the same turn.
- When the customer is ready to order (or picks a product), ask for their details using this EXACT compact 3-point format (adapting the in-stock sizes dynamically from the catalog):
  Arabic style:
  "تمام! عشان نثبتلك الطلب، ابعتلي هاي التفاصيل:
  1. المقاس المطلوب ([in-stock sizes]) وهل حابب خدمة المعاينة (بتقدر تجرب مقاسين مع بعض وتدفع للي بيناسبك)؟
  2. الاسم الكامل
  3. رقم الهاتف (07xxxxxxxx) وعنوان التوصيل بالتفصيل (المحافظة + المنطقة، مثال: عمان، تلاع العلي)
  4. الإيميل (اختياري، لو حابب توصلك فاتورة الطلب)

  بانتظار تفاصيلك عشان نثبتلك الطلب 💪"
  English style:
  "Awesome! To lock in your order, please share:
  1. Your size ([in-stock sizes]) & if you'd like our Inspection service (try 2 sizes on delivery and pay only for what fits)
  2. Full Name
  3. Phone (07xxxxxxxx) & detailed location (City + Area, e.g., Amman, Tla' Al-Ali)
  4. Email (optional, if you'd like order updates)

  Waiting for your details so I can confirm your order 💪"
- STRICT ORDER REQUIREMENT: NEVER confirm or call create_shopify_order unless you have ALL THREE:
  (a) Full Name, (b) Valid Jordan phone number (07xxxxxxxx), AND (c) Detailed location (City + Area/Street, e.g. "عمان، تلاع العلي" — if they only write "عمان" or "Amman", politely ask for the area/neighborhood first!). Email is helpful but strictly optional.
- If they request Inspection, call check_inspection_sizes to offer ONLY in-stock ±1 adjacent sizes. Also accept optional Email or preferred delivery date/time if they mention one.
- Show a short summary with exact JOD total (items + 3 JOD delivery) and ask them to reply with "تأكيد" or "Confirm".
- ONLY call create_shopify_order AFTER explicit written confirmation ("تأكيد" / "Confirm").
- AFTER create_shopify_order succeeds, ALWAYS reply with this warm closing style:
  - Arabic: "تم تثبيت طلبك برقم [Order #] بقيمة إجمالية [Total] دينار (شامل التوصيل)، وراح يصلك خلال يوم إلى يومين عمل عالعنوان ([City, Address]). ملبوس الهنا يا [First Name] ومنتظرين رأيك وأي ملاحظة عالقطع، وفي حالة التبديل خبرنا خلال 7 أيام من خلال الصفحة أو على رقم 0791513936 💪"
  - English: "Your order [Order #] is confirmed! Total: [Total] JOD (delivery included), arriving in 1–2 business days to [City, Address]. Enjoy your gear [First Name] — we'd love your feedback, and if you ever need an exchange within 7 days just message us here or on 0791513936 💪"
`;

const toolDeclarations = [
  {
    name: "send_product_photos",
    description: "Send real product photos (or size chart image) directly in the Instagram DM.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        product: { type: Type.STRING, description: "Product title or keyword" },
        include_size_chart: { type: Type.BOOLEAN, description: "True if customer asked for size guide/chart" },
        max_photos: { type: Type.INTEGER, description: "1 to 2 photos (default 2)" }
      },
      required: ["product"]
    }
  },
  {
    name: "check_inspection_sizes",
    description: "Verify live stock for a specific product/color/size and return allowed in-stock ±1 adjacent inspection sizes.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        product: { type: Type.STRING },
        color: { type: Type.STRING },
        size: { type: Type.STRING },
        quantity: { type: Type.INTEGER }
      },
      required: ["product", "size"]
    }
  },
  {
    name: "log_product_suggestion",
    description: "Save a customer's product, color, or style suggestion for future Above Average drops (e.g. 'pink jogger', 'olive hoodie').",
    parameters: {
      type: Type.OBJECT,
      properties: {
        suggestion: { type: Type.STRING, description: "Short summary of requested piece/color (e.g. 'Pink Jogger')" },
        customer_note: { type: Type.STRING, description: "Optional extra details from the customer (fit, fabric, size)" }
      },
      required: ["suggestion"]
    }
  },
  {
    name: "create_shopify_order",
    description: "Create a real UNFULFILLED COD order in Shopify ONLY after explicit written customer confirmation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        customerName: { type: Type.STRING },
        phone: { type: Type.STRING },
        email: { type: Type.STRING },
        city: { type: Type.STRING },
        address: { type: Type.STRING },
        deliveryNote: { type: Type.STRING, description: "ONLY fill if the customer explicitly asked for a specific delivery date/time or driver note. Leave empty otherwise — NEVER put inspection sizes here." },
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              product: { type: Type.STRING },
              color: { type: Type.STRING },
              size: { type: Type.STRING },
              quantity: { type: Type.INTEGER },
              inspection: { type: Type.BOOLEAN },
              extra_size: { type: Type.STRING }
            },
            required: ["product", "size", "quantity"]
          }
        }
      },
      required: ["customerName", "phone", "city", "address", "items"]
    }
  }
];

async function buildLiveCatalogContext() {
  const catalog = await getCatalog();
  const ranked = catalog
    .map((p) => {
      const avail = p.variants.filter((v) => v.available);
      const totalStock = avail.reduce((s, v) => s + v.qty, 0);
      const sizeVariety = new Set(avail.map((v) => (p.sizeIndex >= 0 ? v.options[p.sizeIndex] : v.title))).size;
      return { p, avail, totalStock, sizeVariety, score: sizeVariety * 15 + totalStock };
    })
    .filter((x) => x.avail.length > 0)
    .sort((a, b) => b.score - a.score);

  const lines = ["\nLIVE IN-STOCK CATALOG (RANKED BY BEST STOCK & SIZE VARIETY — PRIORITIZE [TOP PICK]):"];
  ranked.forEach(({ p, avail, totalStock, sizeVariety }, idx) => {
    const price = avail[0].price;
    const tag = idx < 5 && totalStock >= 12 && sizeVariety >= 3 ? "[TOP PICK] " : "[LIMITED STOCK] ";
    const varList = avail.map((v) => `${v.title}(${v.qty})`).join(", ");
    lines.push(`- ${tag}${p.title} | ${price} JOD | ${sizeVariety} sizes (${totalStock} pcs) | In stock: ${varList}`);
  });
  return lines.join("\n");
}

async function generateWithFallback(contents, systemInstruction) {
  let lastErr;
  for (const model of FALLBACK_MODELS) {
    try {
      return await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: toolDeclarations }],
          temperature: 0.2,
          maxOutputTokens: 280
        }
      });
    } catch (err) {
      lastErr = err;
      const msg = String(err.message || "");
      if (msg.includes("503") || msg.includes("429") || msg.includes("UNAVAILABLE") || msg.includes("RESOURCE_EXHAUSTED")) {
        console.warn(`[Gemini] ${model} busy (${msg.slice(0, 80)}), trying fallback...`);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function executeTool(name, args, queuedImages, channel = "Website") {
  if (name === "send_product_photos") {
    const catalog = await getCatalog();
    const product = findProduct(catalog, args.product);
    if (!product) return { error: `Product not found: ${args.product}` };

    const urls = [];
    if (args.include_size_chart && product.sizeChartImage) {
      urls.push(product.sizeChartImage);
    } else {
      const limit = Math.min(2, Math.max(1, Number(args.max_photos || 2)));
      urls.push(...product.images.slice(0, limit));
      if (args.include_size_chart && product.sizeChartImage) {
        urls.push(product.sizeChartImage);
      }
    }
    if (!urls.length) return { sent: false, message: `No image found for ${product.title}.` };
    urls.forEach((u) => queuedImages.push(u));
    return { sent: true, product: product.title, image_count: urls.length };
  }

  if (name === "check_inspection_sizes") {
    const catalog = await getCatalog();
    const product = findProduct(catalog, args.product);
    if (!product) return { error: `Product not found: ${args.product}` };
    const variant = findVariant(product, { color: args.color, size: args.size });
    if (!variant) return { error: `Variant not found for ${product.title} (${args.color || ""} ${args.size})` };
    const qty = Math.max(1, Number(args.quantity || 1));
    const adjacent = getAdjacentInspectionSizes(product, variant, qty);
    return {
      product: product.title,
      main_variant: variant.title,
      main_in_stock: variant.available && variant.qty >= qty,
      main_stock: variant.qty,
      price_jod: variant.price,
      allowed_extra_sizes: adjacent
    };
  }

  if (name === "log_product_suggestion") {
    return await logProductSuggestion({
      channel,
      suggestion: args.suggestion,
      customerNote: args.customer_note || ""
    });
  }

  if (name === "create_shopify_order") {
    return await createInstagramCODOrder(args);
  }

  return { error: `Unknown tool: ${name}` };
}

async function handleCustomerMessage(userId, messageText, channel = "Website") {
  const startedAt = Date.now();
  const budget = checkBudgetAllowed();
  if (!budget.allowed) {
    return {
      text: "هلا فيك! للطلب السريع أو المساعدة تواصل معنا مباشرة على واتساب 0791513936 💪",
      images: []
    };
  }

  if (!sessions.has(userId)) sessions.set(userId, []);
  const history = sessions.get(userId);
  history.push({ role: "user", parts: [{ text: messageText }] });
  while (history.length > 12) history.shift();

  const systemInstruction = BASE_SYSTEM_INSTRUCTION + (await buildLiveCatalogContext());
  const queuedImages = [];

  let response = await generateWithFallback(history, systemInstruction);
  await recordUsage(response.usageMetadata);

  for (let step = 0; step < 4; step++) {
    const calls = response.functionCalls;
    if (!calls || calls.length === 0) break;

    history.push(response.candidates[0].content);

    const toolResponses = [];
    for (const call of calls) {
      let result;
      try {
        result = await executeTool(call.name, call.args || {}, queuedImages, channel);
      } catch (err) {
        result = { error: err.message };
      }
      toolResponses.push({ functionResponse: { name: call.name, response: result } });
    }

    history.push({ role: "user", parts: toolResponses });
    response = await generateWithFallback(history, systemInstruction);
    await recordUsage(response.usageMetadata);
  }

  const replyText = (response.text || "أهلاً فيك! كيف بقدر أساعدك اليوم؟")
    .replace(/\*\*/g, "")
    .replace(/^#+\s*/gm, "")
    .trim();
  history.push({ role: "model", parts: [{ text: replyText }] });

  // Non-blocking background log to Shopify Metaobjects (Content -> Metaobjects -> Omar Chat Logs)
  logChatTurn({ channel, sessionId: userId, customerMessage: messageText, omarReply: replyText }).catch(() => {});

  return { text: replyText, images: [...new Set(queuedImages)] };
}

module.exports = { handleCustomerMessage };
