/**
 * Katalog model AdvanceByte (api.advancebyte.biz.id) dan mesin harga chat privat.
 *
 * Tarif diambil dari halaman harga resmi https://advancebyte.biz.id/model.
 * Harga jual per chat = biaya per request (modal) + margin Rp10.
 * Model yang tarifnya tidak diketahui tidak ditampilkan supaya harga jual
 * tidak pernah di bawah biaya.
 */

// Perkiraan pemakaian token untuk satu chat (pertanyaan + jawaban).
export const TOKEN_IN = 1500;
export const TOKEN_OUT = 800;
// Margin rupiah per request, sama untuk semua model.
export const MARGIN_RUPIAH = 10;
export const MIN_CHAT_PRICE = 2;
export const AI_PACKAGE_PRICE = 50000;

// agent: router agent AdvanceByte (biaya dasar mengikuti model terpilih).
const CATALOG = [
  { id: 'adgent-claude', inRate: 43750, outRate: 43750, base: 0, vision: true, agent: true, plan: 'PRO' },
  { id: 'adgent-code', inRate: 18750, outRate: 18750, base: 0, vision: true, agent: true },
  { id: 'adgent-deepseek', inRate: 5000, outRate: 5000, base: 0, vision: true, agent: true },
  { id: 'adgent-design', inRate: 13125, outRate: 13125, base: 0, vision: true, agent: true },
  { id: 'adgent-flash', inRate: 4375, outRate: 4375, base: 0, vision: true, agent: true },
  { id: 'adgent-gemini', inRate: 81250, outRate: 81250, base: 0, vision: true, agent: true, plan: 'PRO' },
  { id: 'adgent-glm', inRate: 5000, outRate: 5000, base: 0, vision: true, agent: true },
  { id: 'adgent-gpt', inRate: 18750, outRate: 18750, base: 0, vision: true, agent: true },
  { id: 'adgent-kimi', inRate: 8750, outRate: 8750, base: 0, vision: true, agent: true },
  { id: 'adgent-mimo', inRate: 3750, outRate: 3750, base: 0, vision: true, agent: true },
  { id: 'adgent-mini', inRate: 2500, outRate: 2500, base: 0, vision: true, agent: true },
  { id: 'adgent-minimax', inRate: 7500, outRate: 7500, base: 0, vision: false, agent: true },
  { id: 'adgent-nemotron', inRate: 6250, outRate: 6250, base: 0, vision: false, agent: true },
  { id: 'adgent-plan', inRate: 13125, outRate: 13125, base: 0, vision: true, agent: true },
  { id: 'adgent-qwen', inRate: 6250, outRate: 6250, base: 0, vision: true, agent: true },
  { id: 'adgent-work', inRate: 4375, outRate: 4375, base: 0, vision: true, agent: true },
  { id: 'gpt-4o', inRate: 1129, outRate: 1210, base: 6, vision: true },
  { id: 'gpt-5.4', inRate: 928, outRate: 1613, base: 3, vision: true },
  { id: 'gpt-5.4-mini', inRate: 1129, outRate: 1210, base: 6, vision: true },
  { id: 'gpt-5.5', inRate: 5160, outRate: 10320, base: 3, vision: true },
  { id: 'gpt-5.6-luna-review', inRate: 4274, outRate: 8547, base: 11, vision: true },
  { id: 'gpt-5.6-sol-review', inRate: 565, outRate: 1129, base: 24, vision: true },
  { id: 'gpt-5.6-terra-review', inRate: 484, outRate: 968, base: 20, vision: true },
  { id: 'gpt-6-luna-search', inRate: 1290, outRate: 2580, base: 6, vision: false },
  { id: 'gpt-6.2-astra', inRate: 1129, outRate: 1411, base: 3, vision: false, plan: 'MAX' },
  { id: 'gpt-oss-120b', inRate: 2580, outRate: 14029, base: 6, vision: false },
  { id: 'gpt-oss-20b', inRate: 1089, outRate: 1532, base: 2, vision: false },
  { id: 'claude-fable-5', inRate: 105982, outRate: 318792, base: 3360, vision: true, plan: 'MAX' },
  { id: 'claude-fable-5.1', inRate: 132467, outRate: 398490, base: 4199, vision: true, plan: 'MAX' },
  { id: 'claude-haiku-4.5', inRate: 14191, outRate: 22535, base: 288, vision: true, plan: 'STARTER' },
  { id: 'claude-haiku-5.5', inRate: 3225, outRate: 3225, base: 5, vision: true, plan: 'PRO' },
  { id: 'claude-opus-4.5', inRate: 53011, outRate: 159396, base: 1294, vision: true },
  { id: 'claude-opus-4.6', inRate: 53011, outRate: 159396, base: 1294, vision: true, plan: 'STARTER' },
  { id: 'claude-opus-4.7', inRate: 53011, outRate: 159396, base: 1706, vision: true, plan: 'STARTER' },
  { id: 'claude-opus-4.8', inRate: 53011, outRate: 159396, base: 1681, vision: true, plan: 'PRO' },
  { id: 'claude-opus-5.5', inRate: 19342, outRate: 29009, base: 1227, vision: true, plan: 'MAX' },
  { id: 'claude-sonnet-4.5', inRate: 34508, outRate: 102676, base: 5, vision: true },
  { id: 'claude-sonnet-4.6', inRate: 31323, outRate: 163266, base: 819, vision: true, plan: 'STARTER' },
  { id: 'claude-sonnet-5.5', inRate: 27816, outRate: 35846, base: 330, vision: true, plan: 'MAX' },
  { id: 'gemini-3.1-flash-lite', inRate: 20036, outRate: 120011, base: 7, vision: false },
  { id: 'gemini-3.6-flash', inRate: 24027, outRate: 120011, base: 132, vision: false, plan: 'STARTER' },
  { id: 'gemini-3.8-flash', inRate: 3951, outRate: 3951, base: 7, vision: true, plan: 'PRO' },
  { id: 'gemini-4-carbon', inRate: 110255, outRate: 110255, base: 2045, vision: false, plan: 'MAX' },
  { id: 'gemini-4-hydrogen', inRate: 78771, outRate: 110296, base: 1260, vision: false, plan: 'STARTER' },
  { id: 'gemini-4-neon', inRate: 157501, outRate: 220510, base: 4344, vision: false, plan: 'MAX' },
  { id: 'gemma-4-26b', inRate: 807, outRate: 1210, base: 2, vision: false },
  { id: 'gemma-4-31b', inRate: 1049, outRate: 1532, base: 2, vision: false },
  { id: 'deepseek-v4-flash', inRate: 2888, outRate: 2888, base: 3, vision: false },
  { id: 'deepseek-v4-flash-0731', inRate: 2888, outRate: 2888, base: 3, vision: false },
  { id: 'deepseek-v4-flash-vision-exp', inRate: 3513, outRate: 3513, base: 3, vision: true },
  { id: 'deepseek-v4-mod', inRate: 4138, outRate: 4138, base: 3, vision: false },
  { id: 'deepseek-v4-pro', inRate: 1825, outRate: 1825, base: 3, vision: false },
  { id: 'deepseek-v4.1-creative', inRate: 3185, outRate: 4274, base: 28, vision: false },
  { id: 'deepseek-v4.1-flash', inRate: 3588, outRate: 3588, base: 3, vision: true },
  { id: 'deepseek-v4.1-flash-1017', inRate: 2483, outRate: 2483, base: 2, vision: true },
  { id: 'deepseek-v4.1-flash-1017-mod', inRate: 4763, outRate: 4763, base: 3, vision: true },
  { id: 'deepseek-v4.1-flash-mod', inRate: 4388, outRate: 4388, base: 3, vision: true },
  { id: 'deepseek-v4.1-uncensored', inRate: 3185, outRate: 4274, base: 28, vision: true },
  { id: 'grok-4.5', inRate: 160001, outRate: 480001, base: 250, vision: false, plan: 'ULTRA' },
  { id: 'grok-4.6', inRate: 160001, outRate: 480001, base: 250, vision: false, plan: 'MAX' },
  { id: 'qwen-3.7-flash', inRate: 1661, outRate: 1661, base: 4, vision: true },
  { id: 'qwen-3.7-plus', inRate: 26808, outRate: 104007, base: 258, vision: false },
  { id: 'qwen-3.8-27b-creative', inRate: 20036, outRate: 100016, base: 2, vision: false, plan: 'PRO' },
  { id: 'qwen-3.8-27b-uncensored', inRate: 20036, outRate: 100016, base: 2, vision: false, plan: 'PRO' },
  { id: 'qwen-3.8-creative', inRate: 1613, outRate: 2258, base: 16, vision: false },
  { id: 'qwen-3.8-flash', inRate: 1573, outRate: 1573, base: 7, vision: false },
  { id: 'qwen3-coder-30b', inRate: 807, outRate: 1210, base: 2, vision: false },
  { id: 'qwen3.8-max', inRate: 1089, outRate: 1532, base: 8, vision: false },
  { id: 'glm-4.7-flash', inRate: 807, outRate: 1210, base: 2, vision: false },
  { id: 'glm-5.2', inRate: 1950, outRate: 1950, base: 3, vision: false },
  { id: 'glm-5.2-mod', inRate: 4138, outRate: 4138, base: 3, vision: false },
  { id: 'glm-5.3', inRate: 2888, outRate: 2888, base: 3, vision: false },
  { id: 'glm-5.3-creative', inRate: 29832, outRate: 99975, base: 16, vision: false },
  { id: 'glm-5.3-flash', inRate: 1733, outRate: 1733, base: 2, vision: true },
  { id: 'glm-5.3-flash-creative', inRate: 3145, outRate: 4354, base: 33, vision: false },
  { id: 'glm-5.3-flash-mod', inRate: 4763, outRate: 4763, base: 3, vision: true },
  { id: 'glm-5.3-flash-uncensored', inRate: 3145, outRate: 4354, base: 33, vision: false },
  { id: 'glm-5.3-mod', inRate: 4388, outRate: 4388, base: 3, vision: false },
  { id: 'glm-5.3-uncensored', inRate: 29832, outRate: 99975, base: 16, vision: false },
  { id: 'glm-5.4', inRate: 5281, outRate: 7418, base: 1, vision: false },
  { id: 'kimi-k2-thinking', inRate: 4032, outRate: 4032, base: 3, vision: false },
  { id: 'kimi-k2.7-code', inRate: 0, outRate: 0, base: 0, vision: false },
  { id: 'kimi-k2.7-code-highspeed', inRate: 2263, outRate: 2263, base: 3, vision: false },
  { id: 'kimi-k2.8', inRate: 2888, outRate: 2888, base: 3, vision: true },
  { id: 'kimi-k3.1-pro', inRate: 20157, outRate: 20157, base: 7, vision: true, plan: 'STARTER' },
  { id: 'minimax-m2.7', inRate: 25236, outRate: 100016, base: 7, vision: false },
  { id: 'minimax-m2.7-highspeed', inRate: 41603, outRate: 168023, base: 11, vision: false },
  { id: 'minimax-m3', inRate: 1815, outRate: 2580, base: 11, vision: false },
  { id: 'minimax-m3.1-flash', inRate: 2782, outRate: 2782, base: 3, vision: false },
  { id: 'mimo-v2.5-pro', inRate: 2138, outRate: 2138, base: 3, vision: true },
  { id: 'mimo-v2.6-flash', inRate: 2888, outRate: 2888, base: 3, vision: true },
  { id: 'mimo-v2.6-pro', inRate: 2888, outRate: 2888, base: 3, vision: true },
  { id: 'nemotron-3-super-120b', inRate: 1250, outRate: 1774, base: 3, vision: false },
  { id: 'nemotron-3-ultra-550b', inRate: 48013, outRate: 300006, base: 2, vision: false },
  { id: 'hy4-preview', inRate: 2016, outRate: 2177, base: 16, vision: false },
  { id: 'muse-spark-1.2', inRate: 80021, outRate: 320001, base: 2, vision: false },
  { id: 'muse-spark-1.2-contributor', inRate: 8023, outRate: 16005, base: 1, vision: false },
  { id: 'muse-spark-1.3', inRate: 80021, outRate: 320001, base: 4, vision: false },
  { id: 'muse-wonder-1.0', inRate: 280011, outRate: 1400013, base: 4, vision: false, plan: 'MAX' },
  { id: 'step-5-preview', inRate: 5846, outRate: 17496, base: 2, vision: true },
  { id: 'inkling-2-mini-creative', inRate: 10038, outRate: 50028, base: 1, vision: false, plan: 'PRO' },
  { id: 'inkling-2-mini-uncensored', inRate: 10038, outRate: 50028, base: 1, vision: false, plan: 'ULTRA' },
  { id: 'agnes-3.0-flash', inRate: 807, outRate: 1210, base: 1, vision: false },
  { id: 'ministral-3-14b', inRate: 807, outRate: 1210, base: 2, vision: false },
  { id: 'subq-savant-1.4', inRate: 2137, outRate: 3024, base: 1, vision: false },
  { id: 'weizerouter-v2', inRate: 807, outRate: 1210, base: 2, vision: false },
];

const byId = new Map(CATALOG.map((m) => [m.id, m]));

const BRANDS = [
  [/^claude/, 'Claude'],
  [/^gemini|^gemma/, 'Google'],
  [/^gpt|^chatgpt/, 'OpenAI'],
  [/^deepseek/, 'DeepSeek'],
  [/^qwen/, 'Qwen'],
  [/^glm/, 'GLM'],
  [/^kimi/, 'Kimi'],
  [/^minimax/, 'MiniMax'],
  [/^grok/, 'Grok'],
  [/^mimo/, 'MiMo'],
  [/^nemotron/, 'NVIDIA'],
  [/^muse/, 'Muse'],
  [/^adgent/, 'Agent'],
];

function brandOf(id) {
  for (const [re, name] of BRANDS) if (re.test(id)) return name;
  return 'Lainnya';
}

/** Biaya AdvanceByte untuk satu chat (Rupiah, pecahan). */
export function estimateCost(model) {
  return model.base + (model.inRate * TOKEN_IN + model.outRate * TOKEN_OUT) / 1_000_000;
}

/** Margin rupiah untuk satu request. */
export function marginFor() {
  return MARGIN_RUPIAH;
}

/**
 * Harga jual satu chat = modal per request + margin rupiah.
 * Model tanpa biaya per request (router agent) memakai perkiraan biaya token
 * sebagai modal supaya tidak dijual terlalu murah.
 */
export function chatPrice(model) {
  const modal = Number(model.base) > 0 ? Number(model.base) : estimateCost(model);
  return Math.max(MIN_CHAT_PRICE, Math.ceil(modal + marginFor()));
}

/** Jumlah chat yang didapat dari satu paket (default Rp50.000). */
export function chatQuota(price, budget = AI_PACKAGE_PRICE) {
  if (!price || price <= 0) return 0;
  return Math.floor(budget / price);
}

let cache = { key: '', at: 0, models: [] };

/**
 * Daftar model yang benar-benar boleh dipakai API key ini (dibatasi di dashboard
 * AdvanceByte). Hanya model yang tarifnya diketahui yang dijual. Hasil disimpan
 * 5 menit supaya tidak memanggil upstream terus.
 */
export async function availableModels(cfg) {
  const key = `${cfg.baseUrl}|${cfg.apiKey}`;
  if (cache.key === key && cache.models.length && Date.now() - cache.at < 5 * 60 * 1000) {
    return cache.models;
  }
  let ids = [];
  try {
    const res = await fetch(`${cfg.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json().catch(() => ({}));
    ids = Array.isArray(data?.data) ? data.data.map((m) => String(m?.id || '')).filter(Boolean) : [];
  } catch {
    ids = [];
  }
  if (!ids.length) ids = [cfg.model];
  const seen = new Set();
  const models = ids
    .filter((id) => {
      if (seen.has(id) || !byId.has(id)) return false;
      seen.add(id);
      return true;
    })
    .map((id) => {
      const meta = byId.get(id);
      const price = chatPrice(meta);
      return {
        id,
        price,
        brand: brandOf(id),
        vision: Boolean(meta.vision),
        agent: Boolean(meta.agent),
        plan: meta.plan || null,
        chats: chatQuota(price)
      };
    })
    .sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
  cache = { key, at: Date.now(), models };
  return models;
}

export function modelPrice(id) {
  const meta = byId.get(id);
  return meta ? chatPrice(meta) : MIN_CHAT_PRICE;
}
