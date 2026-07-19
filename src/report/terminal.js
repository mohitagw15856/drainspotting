// ANSI terminal report. Zero deps — raw escape codes, degrade with NO_COLOR.

import { usd, fmtTok } from '../pricing.js';

const on = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (on ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const bold = (s) => c('1', s);
export const dim = (s) => c('2', s);
export const red = (s) => c('31', s);
export const green = (s) => c('32', s);
export const yellow = (s) => c('33', s);
export const cyan = (s) => c('36', s);
export const magenta = (s) => c('35', s);

const BAR_W = 26;
function bar(frac, color = cyan) {
  const n = Math.max(0, Math.min(BAR_W, Math.round(frac * BAR_W)));
  return color('█'.repeat(n)) + dim('░'.repeat(BAR_W - n));
}

const KIND_LABELS = {
  'session-baseline': 'session baseline (system prompt, tools, memory)',
  'file-read': 'file reads',
  'command-output': 'command output',
  'search-results': 'search results',
  'subagent-result': 'subagent reports',
  subagents: 'subagent API traffic',
  'assistant-prose': 'assistant prose',
  'code-written': 'code written',
  'tool-calls': 'tool calls',
  thinking: 'thinking',
  'your-prompts': 'your prompts',
  'system-injection': 'system injections',
  'skill-command': 'skills / commands',
  'compaction-summary': 'compaction summaries',
  'edit-confirm': 'edit confirmations',
  'tool-schemas': 'tool schemas',
  web: 'web content',
  mcp: 'MCP tools',
  images: 'images',
  'skill-load': 'skill loads',
  'tool-other': 'other tools',
};

export function printScan({ sessions, attr, leaderboard, smells, scope }) {
  const line = dim('─'.repeat(72));
  const totals = { fresh: 0, write5m: 0, write1h: 0, read: 0, out: 0 };
  let cost = 0;
  let costUncached = 0;
  let scCost = 0;
  let turns = 0;
  let busts = 0;
  for (const s of sessions) {
    for (const k of Object.keys(totals)) totals[k] += s.totals[k];
    cost += s.cost;
    costUncached += s.costUncached;
    scCost += s.sidechainCost;
    turns += s.turns.length;
    busts += s.busts.length;
  }
  const grand = cost + scCost;
  const denom = totals.read + totals.write5m + totals.write1h + totals.fresh;
  const hitRate = denom ? totals.read / denom : 0;
  const models = [...new Set(sessions.flatMap((s) => [...s.models]))];

  console.log('');
  console.log(bold('  drainspotting') + dim('  ·  every token pays rent'));
  console.log(line);
  console.log(
    `  ${bold(String(sessions.length))} sessions · ${bold(String(turns))} API turns · ${dim(scope)}`,
  );
  console.log(`  models: ${dim(models.join(', ') || 'unknown')}`);
  console.log('');

  // ---- the bill
  console.log(bold('  THE BILL'));
  const rows = [
    ['cache reads (0.1×)', totals.read, cyan],
    ['cache writes (1.25–2×)', totals.write5m + totals.write1h, yellow],
    ['uncached input (1×)', totals.fresh, red],
    ['output (5× input price)', totals.out, magenta],
  ];
  const maxTok = Math.max(...rows.map((r) => r[1]), 1);
  for (const [label, tok, color] of rows) {
    console.log(`  ${label.padEnd(26)} ${bar(tok / maxTok, color)} ${fmtTok(tok).padStart(8)}`);
  }
  console.log('');
  console.log(`  main session cost      ${bold(usd(cost))}`);
  if (scCost > 0.001) console.log(`  subagent cost          ${bold(usd(scCost))}`);
  console.log(`  ${bold('total')}                  ${bold(green(usd(grand)))}`);
  console.log(
    `  without prompt cache   ${dim(usd(costUncached + scCost))}  ${green(`(cache saved you ${usd(Math.max(0, costUncached - cost))})`)}`,
  );
  console.log('');

  // ---- cache health
  const hitPct = Math.round(hitRate * 100);
  const hitColor = hitPct > 85 ? green : hitPct > 60 ? yellow : red;
  console.log(bold('  CACHE HEALTH'));
  console.log(`  hit rate               ${bar(hitRate, hitColor)} ${hitColor(hitPct + '%')}`);
  console.log(
    `  cache busts            ${busts === 0 ? green('0 — clean') : red(`${busts} (see doctor)`)}`,
  );
  console.log('');

  // ---- where the money went (lifetime attribution)
  console.log(bold('  WHERE THE MONEY WENT') + dim('  (lifetime cost: entry + rent over remaining turns)'));
  const totalLife = attr.reduce((a, x) => a + x.lifetimeUSD, 0) || 1;
  for (const a of attr.slice(0, 10)) {
    const label = KIND_LABELS[a.kind] || a.kind;
    console.log(
      `  ${label.slice(0, 44).padEnd(45)}${bar(a.lifetimeUSD / totalLife)} ${usd(a.lifetimeUSD).padStart(7)} ${dim(fmtTok(a.tokens))}`,
    );
  }
  console.log('');

  // ---- top rent payers
  console.log(bold('  TOP RENT-PAYERS') + dim('  (single items with the largest lifetime bill)'));
  for (const r of leaderboard.slice(0, 8)) {
    const mult = r.maxMultiplier > 1.5 ? yellow(` ×${r.maxMultiplier.toFixed(1)} rent`) : '';
    console.log(
      `  ${usd(r.lifetimeUSD).padStart(7)}  ${dim(`[${r.kind}]`)} ${String(r.label).slice(0, 46)} ${dim(`${fmtTok(r.tokens)} tok, ${r.entries}×`)}${mult}`,
    );
  }
  console.log('');

  // ---- smell summary
  if (smells.length) {
    const totalWaste = smells.reduce((a, s) => a + s.wastedUSD, 0);
    console.log(
      bold('  SMELLS') + `  ${red(usd(totalWaste))} ${dim('estimated recoverable — run')} ${cyan('drainspotting doctor')}`,
    );
    for (const s of smells) {
      console.log(
        `  ${red('●')} ${s.title.split(' — ')[0].padEnd(16)} ${dim('—')} ${s.findings.length} finding${s.findings.length > 1 ? 's' : ''}, ${red(usd(s.wastedUSD))}`,
      );
    }
  } else {
    console.log(green('  ✓ no waste patterns detected'));
  }
  console.log('');
}

export function printDoctor(smells) {
  const line = dim('─'.repeat(72));
  console.log('');
  console.log(bold('  drainspotting doctor') + dim('  ·  diagnosis and prescriptions'));
  console.log(line);
  if (!smells.length) {
    console.log(green('\n  ✓ Clean bill of health — no waste patterns detected.\n'));
    return;
  }
  const total = smells.reduce((a, s) => a + s.wastedUSD, 0);
  console.log(`  estimated recoverable spend: ${bold(red(usd(total)))}\n`);
  for (const s of smells) {
    console.log(`  ${red('●')} ${bold(s.title)}  ${red(usd(s.wastedUSD))}`);
    for (const f of s.findings.slice(0, 5)) {
      console.log(`     ${yellow('▸')} ${f.label}  ${dim(usd(f.wastedUSD))}`);
      console.log(`       ${dim(f.evidence)}`);
    }
    if (s.findings.length > 5) console.log(dim(`     … ${s.findings.length - 5} more`));
    console.log(`     ${green('Rx:')} ${s.findings[0].prescription}`);
    console.log('');
  }
}

export function printRent(leaderboard) {
  const line = dim('─'.repeat(72));
  console.log('');
  console.log(bold('  rent ledger') + dim('  ·  lifetime billed cost of everything in context'));
  console.log(line);
  console.log(
    dim('  lifetime = entry tokens × (1.25 first write + 0.1 × re-bills + 1.15 × busts)\n'),
  );
  for (const r of leaderboard) {
    console.log(
      `  ${usd(r.lifetimeUSD).padStart(8)}  ${fmtTok(r.lifetimeTokens).padStart(8)} lifetime  ${dim(`[${r.kind}]`)} ${String(r.label).slice(0, 44)} ${dim(`(${fmtTok(r.tokens)} at entry, ×${(r.lifetimeTokens / Math.max(1, r.tokens)).toFixed(1)})`)}`,
    );
  }
  console.log('');
}
