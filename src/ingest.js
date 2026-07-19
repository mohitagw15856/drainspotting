// Locates and parses Claude Code session transcripts (~/.claude/projects/**/*.jsonl).

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function projectsRoot() {
  return process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), '.claude', 'projects');
}

/** Claude Code encodes a project cwd as a directory name: '/' and '.' become '-'. */
export function projectDirFor(cwd) {
  const slug = path.resolve(cwd).replace(/[/\\.]/g, '-');
  return path.join(projectsRoot(), slug);
}

export function listProjects() {
  const root = projectsRoot();
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(root, d.name));
}

export function listSessionFiles(projectDir) {
  if (!fs.existsSync(projectDir)) return [];
  return fs
    .readdirSync(projectDir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => {
      const full = path.join(projectDir, f);
      const st = fs.statSync(full);
      return { file: full, size: st.size, mtime: st.mtimeMs };
    })
    .filter((s) => s.size > 0)
    .sort((a, b) => a.mtime - b.mtime);
}

/** Parses one .jsonl transcript into an ordered array of records. Tolerant of junk lines. */
export function parseSessionFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      // partial/corrupt line (e.g. session killed mid-write) — skip
    }
  }
  return records;
}
