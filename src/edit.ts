import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import iconv from 'iconv-lite';
import { createTwoFilesPatch } from 'diff';
import { decodeToUtf8 } from './encoding/encoding.js';
import { detectEol } from './encoding/write.js';
import { findLostLocalSizeDirectives } from './erb/directives.js';
import { inspect } from './analysis.js';
import { assemble, planMergeWindows } from './merge.js';
import { resolveProject } from './mcp/guard.js';

const MAX = 8 * 1024 * 1024;
const lf = (s: string) => s.replace(/\r\n?/g, '\n');
type Change = { path: string; before?: Buffer; after: Buffer; expires: number };
const pending = new Map<string, Change>();
const history = new Map<string, Change>();

function remember(map: Map<string, Change>, change: Change) {
  const id = randomUUID();
  if (map.size >= 5) map.delete(map.keys().next().value!);
  map.set(id, change);
  return id;
}

function current(file: string) {
  const info = statSync(file);
  if (!info.isFile() || info.size > MAX) throw new Error('需要不超过 8 MiB 的普通文件。');
  return readFileSync(file);
}

function load(input: string, create = false) {
  const path = resolveProject(input, create);
  if (!/\.(erb|erh|csv)$/i.test(path)) throw new Error('仅支持 ERB、ERH 和 CSV。');
  const before = create ? undefined : current(path);
  if (create && existsSync(path)) throw new Error('创建目标已存在。');
  const decoded = decodeToUtf8(before ?? Buffer.alloc(0));
  const eol = before ? detectEol(before) : 'crlf';
  if (decoded.lossy || decoded.encoding === 'unknown' || decoded.text.includes('\0') ||
      eol === 'mixed' || eol === 'cr') throw new Error('编码或换行不适合安全写回。');
  const encoding = create ? 'utf8Bom' : decoded.encoding;
  const newline = eol === 'crlf' ? '\r\n' : '\n';
  const encode = (text: string) => {
    const normalized = lf(text).replaceAll('\n', newline);
    const bytes = encoding === 'cp932' ? iconv.encode(normalized, 'cp932')
      : Buffer.from((encoding === 'utf8Bom' ? '\uFEFF' : '') + normalized);
    if (bytes.length > MAX || normalized.includes('\0') || normalized.startsWith('\uFEFF') ||
        decodeToUtf8(bytes).text !== normalized) throw new Error('文本过大或无法用原编码无损写入。');
    return bytes;
  };
  if (before && !encode(decoded.text).equals(before)) throw new Error('原文件无法逐字节往返。');
  return { path, before, text: lf(decoded.text), encode, encoding, eol };
}

function plan(source: ReturnType<typeof load>, next: string) {
  const { path, before, text, encode, encoding, eol } = source;
  const after = encode(next);
  if (before?.equals(after)) throw new Error('没有变化。');
  const diff = createTwoFilesPatch(path, path, text, next, '', '', { context: 3, timeout: 1500 });
  if (!diff || diff.length > 100000) throw new Error('差异过大，请拆分修改。');
  const checks = /\.er[bh]$/i.test(path) ? {
    before: inspect(text), after: inspect(next), lostLocalSize: findLostLocalSizeDirectives(text, next),
  } : undefined;
  const expires = Date.now() + 10 * 60 * 1000;
  return { path, encoding, eol, diff, checks, expires, planId: remember(pending, { path, before, after, expires }) };
}

export function preview(input: string, replacement: string, oldText?: string) {
  const src = load(input, oldText === undefined);
  if (oldText === undefined) return plan(src, lf(replacement));
  const needle = lf(oldText);
  const start = src.text.indexOf(needle);
  if (!needle || start < 0 || start !== src.text.lastIndexOf(needle))
    throw new Error('oldText 必须恰好命中一次，请补充上下文。');
  return plan(src, src.text.slice(0, start) + lf(replacement) + src.text.slice(start + needle.length));
}

export function merge(basePath: string, localPath: string, incomingPath: string) {
  const base = load(basePath).text.split('\n');
  const local = load(localPath);
  const incoming = load(incomingPath).text.split('\n');
  const windows = planMergeWindows(base, local.text.split('\n'), incoming);
  const conflicts = windows.filter(w => w.kind === 'conflict');
  if (conflicts.length) return { conflictCount: conflicts.length, conflicts: conflicts.slice(0, 10)
    .map(w => ({ line: w.baseStart + 1, base: w.base.join('\n').slice(0, 3000),
      local: w.local.join('\n').slice(0, 3000), incoming: w.theirs.join('\n').slice(0, 3000) })) };
  return plan(local, assemble(base, windows, new Map()));
}

// Synchronous commit keeps competing requests in this process from interleaving.
export function commit(id: string, undo = false) {
  const map = undo ? history : pending;
  const job = map.get(id);
  if (!job || job.expires < Date.now()) throw new Error('计划已失效，请重新预览。');
  const expected = undo ? job.after : job.before;
  const desired = undo ? job.before : job.after;
  const file = resolveProject(job.path, !expected);
  const check = () => {
    if (expected ? !current(file).equals(expected) : existsSync(file))
      throw new Error('文件已变化，拒绝覆盖。');
  };
  check();
  const backup = expected ? file + '.' + randomUUID() + '.bak' : undefined;
  if (backup) writeFileSync(backup, expected!, { flag: 'wx', mode: 0o600 });
  if (desired) {
    const temp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, desired, { flag: 'wx', mode: expected ? statSync(file).mode : 0o600, flush: true });
    try {
      check();
      if (expected) renameSync(temp, file);
      else linkSync(temp, file);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
    if (!current(file).equals(desired)) throw new Error('写后校验失败，请检查备份 ' + backup);
  } else {
    check();
    unlinkSync(file); // only on undo of a newly created file, after copying it to a backup
  }
  map.delete(id);
  return { path: file, backup, restored: undo,
    undoId: undo ? undefined : remember(history, { ...job, expires: Infinity }) };
}
