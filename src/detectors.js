// Waste detectors — a linter for token spend.
//
// Each detector inspects a session and emits findings with an estimated wasted
// cost and a concrete prescription. Where an existing open-source tool is the
// right fix (headroom, graphify, caveman, RTK...), the prescription names it:
// drainspotting is the diagnostic layer that tells you which compressor you
// actually need.

import { priceFor, CACHE_WRITE_5M_MULT, CACHE_READ_MULT } from './pricing.js';

const usdOf = (tokens, session, kind = 'in') => {
  const p = priceFor(session.model);
  return (tokens * (kind === 'out' ? p.out : p.in)) / 1e6;
};

export const DETECTORS = [
  {
    id: 're-read',
    title: 'Re-read — same file read multiple times in one session',
    run(s) {
      const reads = new Map();
      for (const e of s.entries) {
        if (e.kind !== 'file-read' || (e.cal ?? 0) < 300) continue;
        (reads.get(e.label) || reads.set(e.label, []).get(e.label)).push(e);
      }
      const out = [];
      for (const [label, es] of reads) {
        if (es.length < 2) continue;
        const wasted = es.slice(1).reduce((a, e) => a + (e.lifetimeTokens ?? e.cal), 0);
        out.push({
          label: `${label} read ${es.length}×`,
          wastedTokens: wasted,
          wastedUSD: usdOf(wasted, s),
          evidence: `first read on turn ${es[0].turn}, re-read on turn(s) ${es.slice(1).map((e) => e.turn).join(', ')}`,
          prescription:
            'The file was already in context — re-reading pays for it twice and re-rents both copies. Ask the agent to reference earlier reads, keep CLAUDE.md notes about stable files, or index the repo with graphify so lookups cost ~1k tokens instead of a full read.',
        });
      }
      return out;
    },
  },

  {
    id: 'big-gulp',
    title: 'Big gulp — a single tool output over 12k tokens',
    run(s) {
      return s.entries
        .filter((e) => e.side === 'in' && (e.cal ?? 0) > 12000 && e.kind !== 'compaction-summary')
        .map((e) => ({
          label: `${e.kind}: ${e.label} (${Math.round(e.cal / 1000)}k tokens on turn ${e.turn})`,
          wastedTokens: Math.round((e.lifetimeTokens ?? e.cal) * 0.7),
          wastedUSD: usdOf((e.lifetimeTokens ?? e.cal) * 0.7, s),
          evidence: `entered context at turn ${e.turn}, then re-billed ${e.rebills}× — lifetime ≈ ${Math.round((e.lifetimeTokens ?? 0) / 1000)}k billed-token-equivalents`,
          prescription:
            'Compress tool outputs before they reach the model: headroom (drop-in proxy/MCP, 60–95% on JSON/logs), RTK for terminal output, or read with offset/limit and pipe commands through head/grep.',
        }));
    },
  },

  {
    id: 'junk-food',
    title: 'Junk food — machine-generated files fed to the model',
    run(s) {
      const JUNK = /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.min\.(js|css)|\.map$|node_modules\/|dist\/|build\/|\.next\/|coverage\/|\.bundle\.)/;
      return s.entries
        .filter((e) => e.kind === 'file-read' && JUNK.test(e.label || '') && (e.cal ?? 0) > 500)
        .map((e) => ({
          label: `${e.label} (${Math.round(e.cal / 1000)}k tokens)`,
          wastedTokens: e.lifetimeTokens ?? e.cal,
          wastedUSD: e.lifetimeUSD ?? usdOf(e.cal, s),
          evidence: `lockfiles/minified/build artifacts carry near-zero signal per token; this one paid rent for ${e.rebills} turns`,
          prescription:
            'Deny-list these paths: add a permissions deny rule or a CLAUDE.md instruction ("never read lockfiles or dist/ — ask me instead"). The dependency answer is in package.json at 2% of the tokens.',
        }));
    },
  },

  {
    id: 'cache-buster',
    title: 'Cache bust — the prompt cache was invalidated mid-session',
    run(s) {
      const p = priceFor(s.model);
      return s.busts.map((b) => {
        const wasted = Math.round(b.rewrittenTokens * (CACHE_WRITE_5M_MULT - CACHE_READ_MULT));
        return {
          label: `turn ${b.turn}: ${Math.round(b.rewrittenTokens / 1000)}k tokens re-written`,
          wastedTokens: wasted,
          wastedUSD: (wasted * p.in) / 1e6,
          evidence: b.cause,
          prescription: b.cause.startsWith('cache TTL')
            ? 'The session idled past the cache TTL, so the whole context re-billed at write rates. Batch your prompts instead of trickling them, or finish a work block before stepping away.'
            : 'Something edited the context prefix (tool set change, memory edit, mode switch). Keep session-level config stable mid-session; make config changes at session boundaries.',
        };
      });
    },
  },

  {
    id: 'groundhog',
    title: 'Groundhog day — the same failing command retried on a loop',
    run(s) {
      const errs = new Map();
      for (const e of s.entries) {
        if (!e.isError || e.kind !== 'command-output') continue;
        const key = e.label;
        (errs.get(key) || errs.set(key, []).get(key)).push(e);
      }
      const out = [];
      for (const [label, es] of errs) {
        if (es.length < 3) continue;
        const wasted = es.slice(1).reduce((a, e) => a + (e.lifetimeTokens ?? e.cal), 0);
        out.push({
          label: `"${label}" failed ${es.length}×`,
          wastedTokens: wasted,
          wastedUSD: usdOf(wasted, s),
          evidence: `error results on turns ${es.map((e) => e.turn).join(', ')}`,
          prescription:
            'Repeated identical failures burn context and often precede a bad workaround. Add the root cause to CLAUDE.md once found, or intervene after the second failure instead of letting the loop run.',
        });
      }
      return out;
    },
  },

  {
    id: 'deja-vu',
    title: 'Déjà vu — byte-identical tool output entered context twice',
    run(s) {
      const seen = new Map();
      const out = [];
      for (const e of s.entries) {
        if (!e.hash) continue;
        const first = seen.get(e.hash);
        if (first && first !== e) {
          out.push({
            label: `${e.kind}: ${e.label}`,
            wastedTokens: e.lifetimeTokens ?? e.cal,
            wastedUSD: e.lifetimeUSD ?? usdOf(e.cal, s),
            evidence: `identical content first seen on turn ${first.turn}, duplicated on turn ${e.turn}`,
            prescription:
              'The duplicate carries zero new information but full rent. headroom\'s dedup/compression layer catches this class automatically.',
          });
        } else if (!first) {
          seen.set(e.hash, e);
        }
      }
      return out;
    },
  },

  {
    id: 'dead-weight',
    title: 'Dead weight — files read but never used again',
    run(s) {
      // A file read whose path never reappears in later assistant output or tool calls.
      const later = (turn, needle) =>
        s.entries.some(
          (e) =>
            e.turn > turn &&
            e !== undefined &&
            ((e.side === 'out' && (e.label || '').includes(needle)) ||
              (e.kind === 'edit-confirm' && (e.label || '').includes(needle))),
        );
      return s.entries
        .filter((e) => e.kind === 'file-read' && (e.cal ?? 0) > 3000 && e.rebills > 5)
        .filter((e) => {
          const base = (e.label || '').split('/').pop();
          return base && !later(e.turn, base);
        })
        .map((e) => ({
          label: `${e.label} (${Math.round(e.cal / 1000)}k tokens, never touched again)`,
          wastedTokens: Math.round((e.lifetimeTokens ?? e.cal) * 0.8),
          wastedUSD: usdOf((e.lifetimeTokens ?? e.cal) * 0.8, s),
          evidence: `read on turn ${e.turn}, paid rent for ${e.rebills} more turns without being edited or referenced`,
          prescription:
            'Speculative reads are the quietest drain — they look free and then rent-seek for the rest of the session. Prefer Grep for targeted questions, read with limit/offset, or delegate exploration to a subagent whose context is discarded.',
        }));
    },
  },

  {
    id: 'chatterbox',
    title: 'Chatterbox — output is mostly prose, not code',
    run(s) {
      let prose = 0;
      let totalOut = 0;
      for (const e of s.entries) {
        if (e.side !== 'out') continue;
        totalOut += e.cal ?? 0;
        if (e.kind === 'assistant-prose') prose += e.cal ?? 0;
      }
      if (totalOut < 20000 || prose / totalOut < 0.55) return [];
      const excess = Math.round(prose * 0.5); // conservatively half the prose is trimmable
      return [
        {
          label: `${Math.round((prose / totalOut) * 100)}% of output tokens are prose (${Math.round(prose / 1000)}k of ${Math.round(totalOut / 1000)}k)`,
          wastedTokens: excess,
          wastedUSD: usdOf(excess, s, 'out'),
          evidence: 'output tokens bill at 5× input price, and every reply also re-enters context as rent-paying input',
          prescription:
            'Install caveman (terse output style, ~65% fewer output tokens) or add an output-style instruction to CLAUDE.md. Code, commands and errors stay byte-exact — only the narration shrinks.',
        },
      ];
    },
  },

  {
    id: 'shadow-fleet',
    title: 'Shadow fleet — subagents outspending the main session',
    run(s) {
      if (!s.sidechainCost || s.totalCost === 0) return [];
      const share = s.sidechainCost / s.totalCost;
      if (share < 0.4 || s.sidechainCost < 0.5) return [];
      return [
        {
          label: `${Math.round(share * 100)}% of session cost went to ${s.sidechain.turns} subagent API calls`,
          wastedTokens: 0,
          wastedUSD: s.sidechainCost * 0.3,
          evidence: `subagents billed ${Math.round((s.sidechain.read + s.sidechain.fresh + s.sidechain.write5m + s.sidechain.write1h) / 1000)}k input / ${Math.round(s.sidechain.out / 1000)}k output tokens`,
          prescription:
            'Subagent spend is invisible in the main transcript. Scope subagent prompts tightly, run mechanical fan-out work on a cheaper model (haiku), and prefer one Explore agent over N parallel ones when results overlap.',
        },
      ];
    },
  },
];

export function runDetectors(sessions) {
  const results = [];
  for (const d of DETECTORS) {
    let findings = [];
    for (const s of sessions) {
      findings = findings.concat(
        d.run(s).map((f) => ({ ...f, sessionId: s.id, detector: d.id })),
      );
    }
    findings.sort((a, b) => b.wastedUSD - a.wastedUSD);
    if (findings.length) {
      results.push({
        id: d.id,
        title: d.title,
        findings,
        wastedUSD: findings.reduce((a, f) => a + f.wastedUSD, 0),
        wastedTokens: findings.reduce((a, f) => a + f.wastedTokens, 0),
      });
    }
  }
  results.sort((a, b) => b.wastedUSD - a.wastedUSD);
  return results;
}
