/**
 * Mesin harga TopNusa Market.
 * Harga jual = harga modal + margin (margin dari aturan rentang modal).
 * Prioritas: harga manual > margin khusus varian > margin aturan global.
 */

export const DEFAULT_RULES = [
  { min_cost: 200, max_cost: 999, margin: 1000, label: 'Rp200 – Rp999' },
  { min_cost: 1000, max_cost: 4999, margin: 2000, label: 'Rp1.000 – Rp4.999' },
  { min_cost: 5000, max_cost: 9999, margin: 3000, label: 'Rp5.000 – Rp9.999' },
  { min_cost: 10000, max_cost: 19999, margin: 4000, label: 'Rp10.000 – Rp19.999' },
  { min_cost: 20000, max_cost: 39999, margin: 5000, label: 'Rp20.000 – Rp39.999' },
  { min_cost: 40000, max_cost: null, margin: 7000, label: 'Rp40.000 ke atas' }
];

export function findRule(rules, cost) {
  if (cost == null) return null;
  const active = rules.filter((r) => r.is_active !== 0);
  return (
    active.find(
      (r) => cost >= r.min_cost && (r.max_cost == null || cost <= r.max_cost)
    ) || active.sort((a, b) => b.min_cost - a.min_cost).find((r) => cost >= r.min_cost) || null
  );
}

export function computePrice(variant, rules) {
  const cost = variant.cost_price;
  if (cost == null) {
    return { price: null, margin: null, mode: 'no-cost' };
  }
  if (variant.manual_price != null) {
    return {
      price: variant.manual_price,
      margin: variant.manual_price - cost,
      mode: 'manual'
    };
  }
  let margin;
  let mode;
  if (variant.margin_override != null) {
    margin = variant.margin_override;
    mode = 'override';
  } else {
    const rule = findRule(rules, cost);
    if (!rule) return { price: null, margin: null, mode: 'no-rule' };
    margin = rule.margin;
    mode = 'auto';
  }
  return { price: cost + margin, margin, mode };
}

export function priceVariant(variant, rules) {
  const { price, margin, mode } = computePrice(variant, rules);
  return { ...variant, price, margin, price_mode: mode };
}
