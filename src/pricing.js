// Per-MTok pricing. Cache multipliers per Anthropic docs:
// cache read = 0.1x input, 5m cache write = 1.25x input, 1h cache write = 2x input.
// Matched by longest prefix against the model id found in the transcript.

export const CACHE_READ_MULT = 0.1;
export const CACHE_WRITE_5M_MULT = 1.25;
export const CACHE_WRITE_1H_MULT = 2.0;

const TABLE = [
  ['claude-fable-5', { in: 10, out: 50 }],
  ['claude-mythos-5', { in: 10, out: 50 }],
  ['claude-opus-4-5', { in: 5, out: 25 }],
  ['claude-opus-4-6', { in: 5, out: 25 }],
  ['claude-opus-4-7', { in: 5, out: 25 }],
  ['claude-opus-4-8', { in: 5, out: 25 }],
  ['claude-opus-4-1', { in: 15, out: 75 }],
  ['claude-opus-4', { in: 15, out: 75 }],
  ['claude-sonnet-5', { in: 3, out: 15 }],
  ['claude-sonnet-4', { in: 3, out: 15 }],
  ['claude-sonnet', { in: 3, out: 15 }],
  ['claude-haiku-4-5', { in: 1, out: 5 }],
  ['claude-haiku', { in: 1, out: 5 }],
  ['claude-3-5-haiku', { in: 0.8, out: 4 }],
];

const DEFAULT = { in: 3, out: 15 };

let override = null;

/** CLI override: --price in,out (per MTok) */
export function setPriceOverride(inPerM, outPerM) {
  override = { in: inPerM, out: outPerM };
}

export function priceFor(modelId) {
  if (override) return override;
  if (!modelId) return DEFAULT;
  let best = DEFAULT;
  let bestLen = 0;
  for (const [prefix, p] of TABLE) {
    if (modelId.startsWith(prefix) && prefix.length > bestLen) {
      best = p;
      bestLen = prefix.length;
    }
  }
  return best;
}

/** USD cost of one billing turn given normalized usage. */
export function turnCost(usage, modelId) {
  const p = priceFor(modelId);
  return (
    (usage.fresh * p.in +
      usage.write5m * p.in * CACHE_WRITE_5M_MULT +
      usage.write1h * p.in * CACHE_WRITE_1H_MULT +
      usage.read * p.in * CACHE_READ_MULT +
      usage.out * p.out) /
    1e6
  );
}

/** What the same turn would have cost with zero caching (everything fresh). */
export function turnCostUncached(usage, modelId) {
  const p = priceFor(modelId);
  return (
    ((usage.fresh + usage.write5m + usage.write1h + usage.read) * p.in +
      usage.out * p.out) /
    1e6
  );
}

export function usd(n) {
  if (n >= 100) return `$${n.toFixed(0)}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(4)}`;
}

export function fmtTok(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return `${Math.round(n)}`;
}
