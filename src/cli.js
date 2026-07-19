import fs from 'node:fs';
import path from 'node:path';
import {
  projectDirFor,
  listProjects,
  listSessionFiles,
  parseSessionFile,
  projectsRoot,
} from './ingest.js';
import { buildSession } from './model.js';
import { computeRent, rentLeaderboard, attribution } from './rent.js';
import { runDetectors } from './detectors.js';
import { printScan, printDoctor, printRent } from './report/terminal.js';
import { renderHTML } from './report/html.js';
import { setPriceOverride } from './pricing.js';

const HELP = `
drainspotting — token profiler for coding agents. Every token pays rent.

USAGE
  drainspotting [command] [options]

COMMANDS
  scan      (default) the bill, cache health, attribution, top rent-payers
  doctor    waste smells with evidence and prescriptions
  rent      full rent ledger — lifetime cost of everything in context
  report    write a self-contained HTML report (drainspotting-report.html)
  help      this text

OPTIONS
  --project <path>   analyze transcripts for a specific project dir (default: cwd)
  --all              analyze every project on this machine
  --last <n>         only the n most recent sessions
  --session <id>     a single session by id prefix
  --price <in,out>   override $/MTok pricing (e.g. --price 5,25)
  --out <file>       output path for 'report'
  --json             machine-readable output

Reads Claude Code transcripts from ~/.claude/projects (never modifies them).
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--all' || a === '--json') args[a.slice(2)] = true;
    else if (a.startsWith('--')) args[a.slice(2)] = argv[++i];
    else args._.push(a);
  }
  return args;
}

function loadSessions(args) {
  let dirs;
  let scope;
  if (args.all) {
    dirs = listProjects();
    scope = 'all projects';
  } else if (args.project) {
    dirs = [projectDirFor(args.project)];
    scope = args.project;
  } else {
    dirs = [projectDirFor(process.cwd())];
    scope = process.cwd();
  }

  let files = dirs.flatMap(listSessionFiles);
  if (!files.length) {
    console.error(
      `No transcripts found under ${projectsRoot()} for this scope.\n` +
        `Try --all, or --project <path-you-run-claude-in>.`,
    );
    process.exit(1);
  }
  files.sort((a, b) => a.mtime - b.mtime);
  if (args.session) {
    files = files.filter((f) => path.basename(f.file).startsWith(args.session));
    scope = `session ${args.session}`;
  }
  if (args.last) files = files.slice(-Number(args.last));

  const sessions = [];
  for (const f of files) {
    try {
      const s = buildSession(parseSessionFile(f.file), f.file);
      if (!s.turns.length) continue;
      computeRent(s);
      sessions.push(s);
    } catch (err) {
      console.error(`  (skipped ${path.basename(f.file)}: ${err.message})`);
    }
  }
  if (!sessions.length) {
    console.error('No analyzable sessions in scope (no usage data found).');
    process.exit(1);
  }
  return { sessions, scope };
}

export function main(argv) {
  const args = parseArgs(argv);
  const cmd = args._[0] || 'scan';

  if (cmd === 'help' || args.help) {
    console.log(HELP);
    return;
  }
  if (args.price) {
    const [pin, pout] = args.price.split(',').map(Number);
    if (pin && pout) setPriceOverride(pin, pout);
  }

  const { sessions, scope } = loadSessions(args);
  const attr = attribution(sessions);
  const leaderboard = rentLeaderboard(sessions, cmd === 'rent' ? 40 : 20);
  const smells = runDetectors(sessions);

  if (args.json) {
    const strip = ({ toolUses, entries, ...rest }) => ({
      ...rest,
      models: [...rest.models],
      entryCount: entries.length,
    });
    console.log(
      JSON.stringify(
        { scope, sessions: sessions.map(strip), attribution: attr, leaderboard, smells },
        null,
        2,
      ),
    );
    return;
  }

  switch (cmd) {
    case 'scan':
      printScan({ sessions, attr, leaderboard, smells, scope });
      break;
    case 'doctor':
      printDoctor(smells);
      break;
    case 'rent':
      printRent(leaderboard);
      break;
    case 'report': {
      const out = args.out || 'drainspotting-report.html';
      fs.writeFileSync(out, renderHTML({ sessions, attr, leaderboard, smells, scope }));
      console.log(`report written to ${path.resolve(out)}`);
      break;
    }
    default:
      console.error(`unknown command: ${cmd}`);
      console.log(HELP);
      process.exit(1);
  }
}
