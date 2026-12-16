import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { readLogicalLines } from './erb/logical-line.js';
import { analyzeErb } from './merge.js';
import { readTextFile } from './encoding/encoding.js';

export function inspect(text: string, macros: string[] = []) {
  const logical = readLogicalLines(text, { macros });
  const { blockDelta, parenDelta, labels } = analyzeErb(logical.lines.map(l => l.content).join('\n'));
  return {
    lines: logical.totalPhysicalLines, labels: labels.length, blockDelta, parenDelta,
    issues: logical.issues.slice(0, 50).map(i => ({ line: i.lineNo + 1, message: i.message })),
    issueCount: logical.issues.length, unclosed: logical.unbalanced,
  };
}

export async function symbols(root: string, directory: string, query: string, limit: number, macros: string[]) {
  const matches = [];
  let scanned = 0, skipped = 0, truncated = false;
  const pending = [directory];
  const target = query.trim().replace(/^[@$]/, '').toUpperCase();
  if (!target) throw new Error('请输入函数名或标签。');
  outer: while (pending.length) {
    const dir = pending.pop()!;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && !/^(\.|node_modules$|backups?$|bak$|备份|バックアップ)/i.test(entry.name)) {
        pending.push(file);
      }
      if (!entry.isFile() || !/\.er[bh]$/i.test(entry.name)) continue;
      if (++scanned > 50000) { truncated = true; break outer; }
      const data = await readTextFile(file, { maxBytes: 8 * 1024 * 1024 }).catch(() => null);
      if (!data || data.lossy || data.truncated) { skipped++; continue; }
      if (!data.text.toUpperCase().includes(target)) continue;
      for (const row of readLogicalLines(data.text, { macros }).lines) {
        const hit = /^([@$]|(?:TRY)?(?:CALLF?|JUMP|GOTO)(?:FORM)?\s+)([^\s,(（;:]+)/i.exec(row.content);
        if (!hit || !hit[2].toUpperCase().includes(target)) continue;
        matches.push({ path: path.relative(root, file), line: row.lineNo + 1,
          kind: /^[@$]/.test(hit[1]) ? 'definition' : 'call', name: hit[2].slice(0, 200) });
        if (matches.length >= limit) { truncated = true; break outer; }
      }
    }
  }
  return { matches, scanned, skipped, truncated };
}
