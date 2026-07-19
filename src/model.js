// Builds the session model from raw transcript records.
//
// A "turn" is one API billing event (one assistant message with usage).
// An "entry" is a piece of content that entered the context window — a file read,
// a command output, a user prompt, an assistant reply — attributed to the turn
// that first billed it. Entry token estimates are calibrated against the real
// usage numbers so attribution sums match what was actually billed.

import path from 'node:path';
import crypto from 'node:crypto';
import { turnCost, turnCostUncached } from './pricing.js';

const CHARS_PER_TOKEN = 4;

export function estTokens(str) {
  if (!str) return 0;
  return Math.ceil(str.length / CHARS_PER_TOKEN);
}

const IMAGE_EST = 1100; // flat estimate when dimensions unknown

function addModel(session, model) {
  // '<synthetic>' marks harness-generated records (errors/interrupts), not a real model
  if (model && !model.startsWith('<')) session.models.add(model);
}

function blockText(content) {
  // tool_result content can be a string or a list of {type:text|image} blocks
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  let images = 0;
  for (const b of content) {
    if (b?.type === 'text') text += b.text || '';
    else if (b?.type === 'image') images++;
  }
  return text + 'x'.repeat(images * IMAGE_EST * CHARS_PER_TOKEN);
}

function relPath(p, cwd) {
  if (!p) return p;
  try {
    const r = path.relative(cwd || '', p);
    return r && !r.startsWith('..') ? r : p;
  } catch {
    return p;
  }
}

/** Maps a tool_use + its result to an attribution category. */
function categorize(toolUse, cwd) {
  const name = toolUse?.name || 'unknown';
  const input = toolUse?.input || {};
  if (name === 'Read')
    return { kind: 'file-read', label: relPath(input.file_path, cwd) || 'unknown file' };
  if (name === 'Bash') {
    const head = String(input.command || '').trim().split(/\s+/)[0] || 'sh';
    return { kind: 'command-output', label: input.description || head, cmd: input.command };
  }
  if (name === 'Grep' || name === 'Glob')
    return { kind: 'search-results', label: `${name}: ${input.pattern || ''}`.slice(0, 60) };
  if (name === 'WebFetch' || name === 'WebSearch')
    return { kind: 'web', label: (input.url || input.query || name).slice(0, 60) };
  if (name === 'Task' || name === 'Agent')
    return { kind: 'subagent-result', label: (input.description || 'subagent').slice(0, 60) };
  if (name === 'Edit' || name === 'Write' || name === 'NotebookEdit' || name === 'MultiEdit')
    return { kind: 'edit-confirm', label: relPath(input.file_path, cwd) || name };
  if (name === 'ToolSearch') return { kind: 'tool-schemas', label: input.query || 'ToolSearch' };
  if (name === 'Skill') return { kind: 'skill-load', label: input.skill || 'skill' };
  if (name.startsWith('mcp__')) {
    const server = name.split('__')[1] || 'mcp';
    return { kind: 'mcp', label: server };
  }
  return { kind: 'tool-other', label: name };
}

function normalizeUsage(u) {
  const cc = u.cache_creation || {};
  const write5m = cc.ephemeral_5m_input_tokens ?? 0;
  const write1h = cc.ephemeral_1h_input_tokens ?? 0;
  const writeTotal = u.cache_creation_input_tokens ?? 0;
  const unsplit = Math.max(0, writeTotal - write5m - write1h);
  return {
    fresh: u.input_tokens ?? 0,
    write5m: write5m + unsplit, // if no TTL breakdown, assume 5m
    write1h,
    read: u.cache_read_input_tokens ?? 0,
    out: u.output_tokens ?? 0,
  };
}

export function buildSession(records, file) {
  const session = {
    id: null,
    file,
    cwd: null,
    startTime: null,
    endTime: null,
    models: new Set(),
    turns: [], // {index, ts, model, usage, requestId}
    entries: [], // {kind, label, side, est, cal, turn, ts, meta}
    toolUses: new Map(), // tool_use_id -> {name, input, ts}
    sidechain: { fresh: 0, write5m: 0, write1h: 0, read: 0, out: 0, turns: 0 },
    busts: [],
    baselineTokens: 0,
    calibration: 1,
  };

  const seenAssistantMsg = new Map(); // message.id -> turn object (main chain)
  const seenSidechainMsg = new Set();
  let pendingEntries = []; // input-side entries awaiting the next billing turn

  const pushPending = (entry) => pendingEntries.push(entry);

  for (const r of records) {
    if (!r || typeof r !== 'object') continue;
    if (r.sessionId && !session.id) session.id = r.sessionId;
    if (r.cwd && !session.cwd) session.cwd = r.cwd;
    const ts = r.timestamp ? Date.parse(r.timestamp) : null;
    if (ts) {
      if (!session.startTime) session.startTime = ts;
      session.endTime = ts;
    }

    // ---- sidechain (subagent) traffic: aggregate usage, skip entry attribution
    if (r.isSidechain) {
      if (r.type === 'assistant' && r.message?.usage) {
        const key = r.message.id || r.requestId;
        if (key && !seenSidechainMsg.has(key)) {
          seenSidechainMsg.add(key);
          const u = normalizeUsage(r.message.usage);
          for (const k of Object.keys(u)) session.sidechain[k] += u[k];
          session.sidechain.turns++;
          addModel(session, r.message.model);
        }
      }
      continue;
    }

    // ---- user-side records: prompts + tool results
    if (r.type === 'user' && r.message) {
      const content = r.message.content;
      if (typeof content === 'string') {
        const kind = r.isCompactSummary
          ? 'compaction-summary'
          : content.includes('<system-reminder>')
            ? 'system-injection'
            : content.startsWith('<command-name>') || content.startsWith('<command-message>')
              ? 'skill-command'
              : 'your-prompts';
        pushPending({ kind, label: kind, side: 'in', est: estTokens(content), ts });
      } else if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type === 'tool_result') {
            const tu = session.toolUses.get(b.tool_use_id);
            const cat = categorize(tu, session.cwd);
            const text = blockText(b.content);
            pushPending({
              ...cat,
              side: 'in',
              est: estTokens(text),
              ts,
              isError: !!b.is_error,
              hash:
                text.length > 400
                  ? crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)
                  : null,
              toolName: tu?.name,
            });
          } else if (b?.type === 'text') {
            const kind = (b.text || '').includes('<system-reminder>')
              ? 'system-injection'
              : 'your-prompts';
            pushPending({ kind, label: kind, side: 'in', est: estTokens(b.text), ts });
          } else if (b?.type === 'image') {
            pushPending({ kind: 'images', label: 'pasted image', side: 'in', est: IMAGE_EST, ts });
          }
        }
      }
      continue;
    }

    // ---- assistant records: billing turns + output entries
    if (r.type === 'assistant' && r.message) {
      const msg = r.message;
      addModel(session, msg.model);
      const msgId = msg.id || r.requestId || `anon-${session.turns.length}`;

      let turn = seenAssistantMsg.get(msgId);
      if (!turn) {
        turn = {
          index: session.turns.length,
          ts,
          model: msg.model,
          requestId: r.requestId,
          usage: msg.usage ? normalizeUsage(msg.usage) : null,
        };
        seenAssistantMsg.set(msgId, turn);
        session.turns.push(turn);
        // everything accumulated since the previous billing event enters context here
        for (const e of pendingEntries) {
          e.turn = turn.index;
          session.entries.push(e);
        }
        pendingEntries = [];
      } else if (msg.usage) {
        turn.usage = normalizeUsage(msg.usage); // later lines carry the final usage
      }

      const blocks = Array.isArray(msg.content) ? msg.content : [];
      for (const b of blocks) {
        if (b?.type === 'tool_use') {
          session.toolUses.set(b.id, { name: b.name, input: b.input, ts });
          const isCode = ['Write', 'Edit', 'NotebookEdit', 'MultiEdit'].includes(b.name);
          session.entries.push({
            kind: isCode ? 'code-written' : 'tool-calls',
            label: isCode
              ? relPath(b.input?.file_path, session.cwd) || b.name
              : b.name,
            side: 'out',
            est: estTokens(JSON.stringify(b.input || {})),
            turn: turn.index,
            ts,
          });
        } else if (b?.type === 'text') {
          session.entries.push({
            kind: 'assistant-prose',
            label: 'assistant text',
            side: 'out',
            est: estTokens(b.text),
            turn: turn.index,
            ts,
          });
        } else if (b?.type === 'thinking') {
          session.entries.push({
            kind: 'thinking',
            label: 'thinking',
            side: 'out',
            est: estTokens(b.thinking),
            turn: turn.index,
            ts,
          });
        }
      }
      continue;
    }
  }

  // leftover input entries never billed (session ended before next API call)
  for (const e of pendingEntries) {
    e.turn = session.turns.length; // sentinel: beyond last turn → zero rent
    e.unbilled = true;
    session.entries.push(e);
  }

  session.turns = session.turns.filter((t) => t.usage); // drop turns with no usage data
  session.turns.forEach((t, i) => (t.index = i));

  calibrate(session);
  detectBusts(session);
  computeTotals(session);
  return session;
}

/**
 * Scales estimated entry tokens so attribution matches real billed usage.
 * Input side: sum of (fresh + writes) minus the previous turn's output should equal
 * the estimated new input content. Output side: scaled per-turn to output_tokens exactly.
 */
function calibrate(session) {
  const turns = session.turns;
  if (!turns.length) return;

  // --- input-side global factor
  let actualNew = 0;
  let estNew = 0;
  const inByTurn = new Map();
  for (const e of session.entries) {
    if (e.side !== 'in') continue;
    inByTurn.set(e.turn, (inByTurn.get(e.turn) || 0) + e.est);
  }
  for (let i = 1; i < turns.length; i++) {
    const u = turns[i].usage;
    const prevOut = turns[i - 1].usage.out;
    const newTokens = u.fresh + u.write5m + u.write1h;
    actualNew += Math.max(0, newTokens - prevOut);
    estNew += inByTurn.get(i) || 0;
  }
  let factor = estNew > 0 ? actualNew / estNew : 1;
  factor = Math.min(3, Math.max(0.3, factor || 1));
  session.calibration = factor;

  // --- output-side per-turn exact scaling
  const outByTurn = new Map();
  for (const e of session.entries) {
    if (e.side !== 'out') continue;
    outByTurn.set(e.turn, (outByTurn.get(e.turn) || 0) + e.est);
  }

  for (const e of session.entries) {
    if (e.side === 'in') {
      e.cal = Math.round(e.est * factor);
    } else {
      const sum = outByTurn.get(e.turn) || 0;
      const out = turns[e.turn]?.usage.out ?? 0;
      e.cal = sum > 0 ? Math.round((e.est / sum) * out) : e.est;
    }
  }

  // --- session baseline: turn 0's context minus attributed turn-0 entries
  const u0 = turns[0].usage;
  const est0 =
    (inByTurn.get(0) || 0) * factor;
  session.baselineTokens = Math.max(
    0,
    Math.round(u0.fresh + u0.write5m + u0.write1h + u0.read - est0),
  );
}

/**
 * Cache-bust forensics: a turn whose cached prefix shrank and had to be rewritten.
 * Cause is inferred from idle gap vs cache TTL.
 */
function detectBusts(session) {
  const turns = session.turns;
  for (let i = 1; i < turns.length; i++) {
    const u = turns[i].usage;
    const prev = turns[i - 1].usage;
    const prevCached = prev.read + prev.write5m + prev.write1h;
    const writes = u.write5m + u.write1h;
    if (prevCached < 20000) continue; // too small to matter
    if (u.read < prevCached * 0.5 && writes > 10000) {
      const gapMs =
        turns[i].ts && turns[i - 1].ts ? turns[i].ts - turns[i - 1].ts : 0;
      const prevWas5m = prev.write5m >= prev.write1h;
      let cause = 'prefix changed (context edit / tool set change)';
      if (prevWas5m && gapMs > 5 * 60e3) cause = `cache TTL expired (idle ${Math.round(gapMs / 60e3)}m > 5m)`;
      else if (!prevWas5m && gapMs > 60 * 60e3) cause = `cache TTL expired (idle ${Math.round(gapMs / 60e3)}m > 1h)`;
      session.busts.push({
        turn: i,
        ts: turns[i].ts,
        rewrittenTokens: writes,
        gapMs,
        cause,
      });
    }
  }
}

function computeTotals(session) {
  const model = dominantModel(session);
  session.model = model;
  const totals = { fresh: 0, write5m: 0, write1h: 0, read: 0, out: 0 };
  let cost = 0;
  let costUncached = 0;
  for (const t of session.turns) {
    for (const k of Object.keys(totals)) totals[k] += t.usage[k];
    cost += turnCost(t.usage, t.model || model);
    costUncached += turnCostUncached(t.usage, t.model || model);
  }
  session.totals = totals;
  session.cost = cost;
  session.costUncached = costUncached;
  session.sidechainCost = turnCost(session.sidechain, model);
  session.totalCost = cost + session.sidechainCost;
  const denom = totals.read + totals.write5m + totals.write1h + totals.fresh;
  session.cacheHitRate = denom > 0 ? totals.read / denom : 0;
}

export function dominantModel(session) {
  // prefer the most-used non-haiku model
  const ids = [...session.models];
  return ids.find((m) => !m.includes('haiku')) || ids[0] || 'claude-sonnet-5';
}
