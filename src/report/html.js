// Self-contained HTML report — no external assets, opens from file://.

import { usd, fmtTok } from '../pricing.js';

export function renderHTML({ sessions, attr, leaderboard, smells, scope }) {
  const totals = { fresh: 0, write5m: 0, write1h: 0, read: 0, out: 0 };
  let cost = 0, costUncached = 0, scCost = 0, turns = 0, busts = 0;
  for (const s of sessions) {
    for (const k of Object.keys(totals)) totals[k] += s.totals[k];
    cost += s.cost; costUncached += s.costUncached; scCost += s.sidechainCost;
    turns += s.turns.length; busts += s.busts.length;
  }
  const grand = cost + scCost;
  const denom = totals.read + totals.write5m + totals.write1h + totals.fresh;
  const hitRate = denom ? totals.read / denom : 0;
  const wasted = smells.reduce((a, s) => a + s.wastedUSD, 0);

  const timeline = sessions.flatMap((s) =>
    s.turns.map((t) => ({
      read: t.usage.read, write: t.usage.write5m + t.usage.write1h,
      fresh: t.usage.fresh, out: t.usage.out,
      bust: s.busts.some((b) => b.turn === t.index),
    })),
  );

  const data = {
    scope,
    generated: new Date().toISOString(),
    cards: {
      sessions: sessions.length, turns,
      total: usd(grand), saved: usd(Math.max(0, costUncached - cost)),
      hitRate: Math.round(hitRate * 100), busts,
      wasted: usd(wasted),
    },
    attr: attr.slice(0, 14).map((a) => ({ kind: a.kind, usd: a.lifetimeUSD, tokens: a.tokens })),
    rent: leaderboard.slice(0, 25).map((r) => ({
      kind: r.kind, label: r.label, tokens: r.tokens,
      lifetime: r.lifetimeTokens, usd: r.lifetimeUSD, n: r.entries,
    })),
    smells: smells.map((s) => ({
      title: s.title, usd: s.wastedUSD,
      findings: s.findings.slice(0, 8).map((f) => ({
        label: f.label, usd: f.wastedUSD, evidence: f.evidence, rx: f.prescription,
      })),
    })),
    timeline: timeline.slice(-160),
  };

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>drainspotting report</title>
<style>
:root{--bg:#0d1117;--panel:#161b22;--line:#21262d;--fg:#e6edf3;--dim:#8b949e;
--cyan:#39c5cf;--yellow:#d29922;--red:#f85149;--green:#3fb950;--purple:#bc8cff}
*{box-sizing:border-box;margin:0}
body{background:var(--bg);color:var(--fg);font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;padding:32px;max-width:1080px;margin:0 auto}
h1{font-size:22px}h1 span{color:var(--dim);font-weight:400;font-size:14px}
h2{font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:var(--dim);margin:36px 0 12px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:20px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:14px}
.card .v{font-size:22px;font-weight:700}.card .l{color:var(--dim);font-size:11px;margin-top:2px}
.bar-row{display:flex;align-items:center;gap:10px;margin:6px 0}
.bar-label{width:280px;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bar-track{flex:1;height:14px;background:var(--line);border-radius:3px;overflow:hidden}
.bar-fill{height:100%;background:var(--cyan)}
.bar-val{width:130px;text-align:right}
table{width:100%;border-collapse:collapse}
td,th{padding:6px 8px;border-bottom:1px solid var(--line);text-align:left;font-size:13px}
th{color:var(--dim);font-weight:400}td.num{text-align:right;font-variant-numeric:tabular-nums}
.smell{background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--red);border-radius:6px;padding:14px;margin:10px 0}
.smell h3{font-size:14px}.smell .cost{float:right;color:var(--red)}
.finding{margin:8px 0 0 12px;color:var(--dim);font-size:13px}
.finding b{color:var(--fg);font-weight:500}
.rx{margin:10px 0 0 12px;color:var(--green);font-size:13px}
.tl{display:flex;align-items:flex-end;gap:2px;height:140px;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px;overflow-x:auto}
.tl .col{display:flex;flex-direction:column-reverse;width:6px;min-width:6px;height:100%}
.tl .seg{width:100%}.legend{color:var(--dim);font-size:12px;margin-top:8px}
.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 4px 0 12px;vertical-align:-1px}
.mult{color:var(--yellow)}.dim{color:var(--dim)}
footer{margin-top:48px;color:var(--dim);font-size:12px}
</style></head><body>
<h1>drainspotting <span>· every token pays rent · ${esc(data.scope)}</span></h1>
<div class="cards" id="cards"></div>
<h2>Where the money went <span class="dim">(lifetime cost = entry + rent)</span></h2>
<div id="attr"></div>
<h2>Burn timeline <span class="dim">(per API turn, last ${data.timeline.length})</span></h2>
<div class="tl" id="tl"></div>
<div class="legend"><i style="background:var(--cyan)"></i>cache read (0.1×)<i style="background:var(--yellow)"></i>cache write<i style="background:var(--red)"></i>fresh input<i style="background:var(--purple)"></i>output<i style="background:#fff"></i>cache bust</div>
<h2>Rent ledger — top payers</h2>
<table id="rent"><thead><tr><th>item</th><th class="num">at entry</th><th class="num">lifetime</th><th class="num">multiplier</th><th class="num">cost</th></tr></thead><tbody></tbody></table>
<h2>Smells &amp; prescriptions</h2>
<div id="smells"></div>
<footer>generated ${esc(data.generated)} · drainspotting v0.1 · lifetime = tokens × (1.25 + 0.1×re-bills + 1.15×busts)</footer>
<script>
const D=${JSON.stringify(data)};
const $=(s)=>document.querySelector(s);
const fmt=(n)=>n>=1e6?(n/1e6).toFixed(2)+"M":n>=1e3?(n/1e3).toFixed(1)+"k":Math.round(n);
const usd=(n)=>n>=100?"$"+n.toFixed(0):n>=1?"$"+n.toFixed(2):"$"+n.toFixed(3);
$("#cards").innerHTML=[
 [D.cards.total,"total spend"],[D.cards.saved,"saved by cache"],
 [D.cards.hitRate+"%","cache hit rate"],[D.cards.wasted,"recoverable waste"],
 [D.cards.sessions+" / "+D.cards.turns,"sessions / turns"],[D.cards.busts,"cache busts"],
].map(([v,l])=>'<div class="card"><div class="v">'+v+'</div><div class="l">'+l+'</div></div>').join("");
const maxA=Math.max(...D.attr.map(a=>a.usd),1e-9);
$("#attr").innerHTML=D.attr.map(a=>'<div class="bar-row"><div class="bar-label">'+a.kind+'</div><div class="bar-track"><div class="bar-fill" style="width:'+(100*a.usd/maxA)+'%"></div></div><div class="bar-val">'+usd(a.usd)+' <span class="dim">'+fmt(a.tokens)+' tok</span></div></div>').join("");
const maxT=Math.max(...D.timeline.map(t=>t.read+t.write+t.fresh+t.out),1);
$("#tl").innerHTML=D.timeline.map(t=>{
 const h=(v)=>Math.max(v>0?1:0,100*v/maxT)+"%";
 return '<div class="col"'+(t.bust?' style="outline:1px solid #fff"':'')+'>'+
 '<div class="seg" style="background:var(--cyan);height:'+h(t.read)+'"></div>'+
 '<div class="seg" style="background:var(--yellow);height:'+h(t.write)+'"></div>'+
 '<div class="seg" style="background:var(--red);height:'+h(t.fresh)+'"></div>'+
 '<div class="seg" style="background:var(--purple);height:'+h(t.out)+'"></div></div>';}).join("");
$("#rent tbody").innerHTML=D.rent.map(r=>'<tr><td><span class="dim">['+r.kind+']</span> '+r.label.replace(/</g,"&lt;")+(r.n>1?' <span class="dim">×'+r.n+'</span>':'')+'</td><td class="num">'+fmt(r.tokens)+'</td><td class="num">'+fmt(r.lifetime)+'</td><td class="num mult">×'+(r.lifetime/Math.max(1,r.tokens)).toFixed(1)+'</td><td class="num">'+usd(r.usd)+'</td></tr>').join("");
$("#smells").innerHTML=D.smells.length?D.smells.map(s=>'<div class="smell"><span class="cost">'+usd(s.usd)+'</span><h3>'+s.title.replace(/</g,"&lt;")+'</h3>'+s.findings.map(f=>'<div class="finding"><b>'+f.label.replace(/</g,"&lt;")+'</b> — '+f.evidence.replace(/</g,"&lt;")+'</div>').join("")+'<div class="rx">Rx: '+s.findings[0].rx.replace(/</g,"&lt;")+'</div></div>').join(""):'<div class="dim">✓ no waste patterns detected</div>';
</script></body></html>`;
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
}
