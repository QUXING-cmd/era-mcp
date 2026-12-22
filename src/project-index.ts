import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { readTextFile } from './encoding/encoding.js';
import { readLogicalLines } from './erb/logical-line.js';

export interface Site { path: string; line: number }
interface SymbolSite extends Site { kind: 'definition' | 'call'; name: string }
export interface Call extends Site { from: string; to: string; command: string; dynamic: boolean }
interface Facts {
  path: string;
  symbols: SymbolSite[];
  functions: SymbolSite[];
  calls: Call[];
  saved: Set<string>;
  code: string;
}
const MAX_BYTES = 8 * 1024 * 1024;
const ignore = /^(\.|node_modules$|backups?$|bak$|备份|バックアップ)/i;
const invocation = /^((?:TRYC?)?(?:CALLF?|JUMP|GOTO)(?:FORM)?)\s+([^\s,(（;:]+)/i;
export const declaration = /^#DIMS?\s+((?:(?:CONST|SAVEDATA|CHARADATA|GLOBAL|DYNAMIC|REF|STATIC)\s+)*)([^\s,=;]+)/;

// Preserve expressions in formatted output but omit plain dialogue and comments.
function expression(raw: string): string {
  const line = raw.replace(/"(?:\\.|[^"\\])*"|;.*/g, ' ').trimEnd();
  const print = /^(?:DEBUG)?PRINT([A-Z]*)(?:\s+|$)/i.exec(line);
  if (!print) return line;
  const suffix = print[1].toUpperCase();
  if (/^(?:PLAIN)?FORM(?!S)/.test(suffix))
    return (line.match(/\{[^{}]+\}|%[^%]+%/g) ?? []).join(' ');
  if (/^(?:PLAIN)?[KDLWC]*$/.test(suffix)) return '';
  return line;
}

function parseFile(path: string, text: string, macros: string[]): Facts {
  const symbols: SymbolSite[] = [], functions: SymbolSite[] = [], calls: Call[] = [];
  const saved = new Set<string>(), lines: string[] = [];
  let from = '';
  for (const row of readLogicalLines(text, { macros }).lines) {
    const line = row.lineNo + 1;
    const label = /^([@$])([^\s,(（;:]+)/.exec(row.content);
    if (label) {
      const site: SymbolSite = { path, line, name: label[2], kind: 'definition' };
      symbols.push(site);
      if (label[1] === '@') {
        from = site.name.toUpperCase();
        functions.push(site);
        lines.push('@' + from);
      }
      continue;
    }
    let code = expression(row.content);
    if (!code) continue;
    const call = invocation.exec(code);
    if (call) {
      const command = call[1].toUpperCase(), to = call[2].toUpperCase();
      const dynamic = /[%{}\[\]]/.test(to);
      if (!dynamic) symbols.push({ path, line, kind: 'call', name: call[2] });
      if (!command.includes('GOTO')) calls.push({ path, line, from, to, command, dynamic });
      code = code.slice(dynamic ? call[1].length : call[0].length).trimStart();
    }
    if (!code) continue;
    code = code.toUpperCase();
    const dim = declaration.exec(code);
    if (dim && dim[1].includes('SAVEDATA')) saved.add(dim[2]);
    lines.push(line + ' ' + code);
  }
  return { path, symbols, functions, calls, saved, code: lines.join('\n') };
}

interface CachedFile { stamp: string; facts?: Facts }
function group<T>(map: Map<string, T[]>, key: string, site: T) {
  const items = map.get(key);
  if (items) items.push(site);
  else map.set(key, [site]);
}
function graph(files: Map<string, CachedFile>) {
  const definitions = new Map<string, SymbolSite[]>(), incoming = new Map<string, Call[]>();
  const outgoing = new Map<string, Call[]>(), saved = new Set<string>();
  let calls = 0, dynamicCalls = 0;
  for (const { facts } of files.values()) {
    if (!facts) continue;
    for (const item of facts.functions) group(definitions, item.name.toUpperCase(), item);
    for (const call of facts.calls) {
      group(outgoing, call.from, call);
      if (!call.dynamic) group(incoming, call.to, call);
      else dynamicCalls++;
      calls++;
    }
    for (const name of facts.saved) saved.add(name);
  }
  return { definitions, incoming, outgoing, saved, calls, dynamicCalls };
}

async function* walk(directory: string): AsyncGenerator<string> {
  const dirs = [directory];
  while (dirs.length) {
    const dir = dirs.pop()!;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
      if (entry.isDirectory() && !ignore.test(entry.name)) dirs.push(path.join(dir, entry.name));
      else if (entry.isFile() && /\.er[bh]$/i.test(entry.name)) yield path.join(dir, entry.name);
    }
  }
}

// Keep only the latest directory and macro set. Publish a complete snapshot per scan.
export class ProjectIndex {
  private key = '';
  private files = new Map<string, CachedFile>();
  private links = graph(this.files);
  private queue = Promise.resolve();
  constructor(private root: string) {}

  refresh(directory: string, macros: string[] = [], rebuild = false) {
    const normalized = [...new Set(macros.map(m => m.toUpperCase()))].sort();
    const task = this.queue.then(() => this.scan(directory, normalized, rebuild));
    this.queue = task.then(() => {}, () => {});
    return task;
  }

  private async scan(directory: string, macros: string[], rebuild: boolean) {
    const start = Date.now(), key = JSON.stringify([directory, macros]);
    const previous = this.key === key ? this.files : new Map<string, CachedFile>();
    const files = new Map<string, CachedFile>();
    let parsed = 0, reused = 0, skipped = 0, bytes = 0, truncated = false;
    const paths: string[] = [];
    for await (const file of walk(directory)) {
      if (paths.length >= 50000) { truncated = true; break; }
      paths.push(file);
    }
    for (let i = 0; i < paths.length; i += 16) {
      const batch = paths.slice(i, i + 16);
      const stats = await Promise.all(batch.map(file => lstat(file, { bigint: true }).catch(() => null)));
      const results = await Promise.all(batch.map(async (file, j): Promise<CachedFile> => {
        const stat = stats[j];
        if (!stat?.isFile() || stat.size > MAX_BYTES) return { stamp: '' };
        bytes += Number(stat.size);
        if (bytes > 512 * 1024 * 1024) { truncated = true; return { stamp: '' }; }
        const stamp = [stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino].join(':');
        const old = previous.get(file);
        if (!rebuild && old?.facts && old.stamp === stamp) { reused++; return old; }
        const data = await readTextFile(file, { maxBytes: MAX_BYTES }).catch(() => null);
        if (!data || data.lossy || data.truncated) return { stamp };
        parsed++;
        return { stamp, facts: parseFile(path.relative(this.root, file), data.text, macros) };
      }));
      results.forEach((result, j) => {
        if (!result.facts) skipped++;
        files.set(batch[j], result);
      });
    }
    let removed = 0;
    for (const file of previous.keys()) if (!files.has(file)) removed++;
    if (key !== this.key || removed || reused !== files.size) this.links = graph(files);
    this.files = files;
    this.key = key;
    const stats = { scanned: files.size, parsed, reused, removed, skipped, truncated,
      functions: this.links.definitions.size, calls: this.links.calls, dynamicCalls: this.links.dynamicCalls,
      durationMs: Date.now() - start };
    return { files, ...this.links, stats };
  }
}
export type Snapshot = Awaited<ReturnType<ProjectIndex['refresh']>>;

export function symbols(index: Snapshot, query: string, limit: number) {
  const matches: SymbolSite[] = [], { scanned, skipped, truncated } = index.stats;
  const target = query.trim().replace(/^[@$]/, '').toUpperCase();
  if (!target) throw new Error('请输入函数名或标签。');
  for (const { facts } of index.files.values()) {
    if (!facts) continue;
    for (const item of facts.symbols) {
      if (!item.name.toUpperCase().includes(target)) continue;
      if (matches.length === limit) return { matches, scanned, skipped, truncated: true };
      matches.push({ ...item, name: item.name.slice(0, 200) });
    }
  }
  return { matches, scanned, skipped, truncated };
}
