# drainspotting

**A token profiler for coding agents. Every token pays rent — find out who isn't paying theirs.**

```
npx drainspotting
```

<p align="center"><img src="https://raw.githubusercontent.com/mohitagw15856/drainspotting/main/assets/demo.svg" width="780" alt="drainspotting scan output"></p>

No install, no config, no telemetry, no API key. It reads your local Claude Code transcripts (`~/.claude/projects`), never modifies them, and never sends anything anywhere.

---

## Why this exists

There are a dozen great tools that *compress* agent tokens:

- [caveman](https://github.com/JuliusBrussee/caveman) compresses **output style**
- [headroom](https://github.com/headroomlabs-ai/headroom) compresses **tool outputs**
- [graphify](https://github.com/safishamsi/graphify) replaces **file re-reading** with a knowledge graph
- RTK filters **terminal output** — and so on.

They're all compressors. **None of them can tell you what to compress.** You're optimizing blind: installing tools for problems you might not have, while the drain that's actually eating your budget goes unmeasured.

drainspotting is the missing layer: a **profiler**. It parses the exact per-turn billing data your agent already writes to disk (fresh input, cache reads, cache writes with TTL splits, output), attributes every token to what caused it, detects nine named waste patterns, and prescribes the fix — including *which* of those compressors you actually need, if any.

You can't optimize what you can't see. This makes you see it.

## The idea nobody prices in: rent

A token doesn't cost once.

Everything in the context window is **re-sent to the API on every subsequent turn**. First entry bills as a cache write (1.25×). Every turn after that re-bills it as a cache read (0.1×). Every cache bust re-bills it as a fresh write again.

```
lifetime cost = tokens × (1.25 + 0.1 × re-bills + 1.15 × busts-after-birth)
```

So a 12k-token `package-lock.json` read on turn 3 of a 90-turn session is not a 12k-token mistake — it's a **~120k billed-token-equivalent** mistake. It pays rent for the rest of the session. Small early reads are more expensive than huge late ones, which is exactly backwards from how every token counter presents it.

drainspotting ranks everything by **lifetime cost**, not entry size. That ranking is routinely surprising.

## What it looks like

```
  THE BILL
  cache reads (0.1×)         ██████████████████████████   69.0M
  cache writes (1.25–2×)     █░░░░░░░░░░░░░░░░░░░░░░░░░    2.6M
  uncached input (1×)        ░░░░░░░░░░░░░░░░░░░░░░░░░░   50.7k
  output (5× input price)    ░░░░░░░░░░░░░░░░░░░░░░░░░░  631.5k

  total                  $133
  without prompt cache   $636  (cache saved you $502)

  CACHE HEALTH
  hit rate               █████████████████████████░ 96%
  cache busts            7 (see doctor)

  TOP RENT-PAYERS
   $14.64  [mcp] claude-in-chrome        273.2k tok, 30×  ×5.4 rent
    $1.04  [command-output] inspect …      5.9k tok,  1×  ×17.6 rent
```

```
  ● Cache bust — the prompt cache was invalidated mid-session   $11.88
     ▸ turn 67: 245k tokens re-written   $2.82
       cache TTL expired (idle 598m > 1h)
     Rx: Batch your prompts instead of trickling them...
```

## Commands

| command | what it does |
|---|---|
| `drainspotting` | the bill, cache health, attribution, top rent-payers |
| `drainspotting doctor` | waste smells with evidence + prescriptions |
| `drainspotting rent` | the full rent ledger, ranked by lifetime cost |
| `drainspotting report` | self-contained HTML report (burn timeline, ledger, smells) |

Options: `--all` (every project), `--project <path>`, `--last <n>`, `--session <id>`, `--price <in,out>`, `--json`, `--out <file>`.

## The nine smells

| smell | what it catches | typical Rx |
|---|---|---|
| **re-read** | same file read N× in one session | reference earlier reads · graphify |
| **big-gulp** | single tool output > 12k tokens | headroom · RTK · offset/limit reads |
| **junk-food** | lockfiles / minified / dist fed to the model | deny-list paths in settings/CLAUDE.md |
| **cache-buster** | prompt cache invalidated mid-session, with root cause (TTL expiry vs prefix edit) | batch prompts · stable config mid-session |
| **groundhog** | same failing command retried ≥3× | intervene at failure #2 · record the fix |
| **déjà-vu** | byte-identical output entered context twice | headroom dedup |
| **dead-weight** | files read, rented for the whole session, never used | Grep first · subagent exploration |
| **chatterbox** | output mostly prose, not code | caveman · output-style instruction |
| **shadow-fleet** | subagents outspending the main session | scope prompts · haiku for fan-out |

Every finding comes with evidence (turns, token counts, dollar figures) and a concrete fix. Estimated USD figures use current Anthropic pricing with exact cache-read/write multipliers per TTL; override with `--price`.

## How the numbers are made

- **Ground truth first.** Per-turn `usage` blocks in the transcript are exact: fresh input, cache reads, cache writes (5m vs 1h TTL), output. All totals, costs, and cache stats come from these — not estimates.
- **Calibrated attribution.** Individual entries (a file read, a command output) are estimated at ~4 chars/token, then scaled so that per-turn sums match the real billed deltas. Output-side entries are scaled to match `output_tokens` exactly.
- **Cache forensics.** A bust = the cached prefix shrank and got rewritten. Cause is inferred from the idle gap vs the cache TTL that was actually in use that turn.
- **Rent** is a model, and an approximate one — it assumes healthy caching between busts. It exists to get the *ranking* right, and it does.

## Status

v0.1. Reads Claude Code transcripts today; the session model is format-tolerant and the ingest layer is small, so adapters for other agents that log per-turn usage (Codex, OpenCode, Cursor CLI) are a welcome PR.

MIT.
