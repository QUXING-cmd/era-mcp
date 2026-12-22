import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import iconv from 'iconv-lite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function project(t, ...flags) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'era mcp-'));
  const file = name => path.join(dir, name);
  fs.mkdirSync(file('ERB'));
  fs.writeFileSync(file('ERB/main.ERB'), '\uFEFF@MAIN\r\nCALL HELLO\r\n; CALL HELLO\r\n@HELLO\r\nIF 1\r\n');
  if (flags.includes('--engine')) fs.writeFileSync(file('EmueraFixture.exe'), '');
  const client = new Client({ name: 'test', version: '1' });
  t.after(async () => {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['dist/mcp/server.js', '--root', dir, ...flags],
  }));
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  return { file, call, names: (await client.listTools()).tools.map(t => t.name) };
}

test('stdio defaults, project scan, help and offline reference', async t => {
  const { names, call, file } = await project(t);
  assert.equal(names.length, 18);
  assert(!names.includes('apply_edit') && !names.includes('era_verify'));
  assert.equal((await call('profile_project')).scale.erbFileCount, 1);
  assert.match((await call('lookup_reference', { name: 'SETCOLOR' })).markdown, /SETCOLOR/i);
  assert((await call('search_reference', { query: 'PRINT' })).hits.length);
  assert((await call('search_knowledge', { query: '编码' })).hits.length);
  assert((await call('lookup_knowledge', { id: 'interpreter-encoding-discipline' })).markdown);
  assert((await call('setting_help')).categories);
  fs.writeFileSync(file('emuera.log'), 'test');
  assert(await call('parse_emuera_log', { path: 'emuera.log' }));
  await assert.rejects(call('read_erb_file', { path: '../outside' }), /范围/);
  fs.symlinkSync(os.tmpdir(), file('link'), 'junction');
  await assert.rejects(call('profile_project', { path: 'link' }), /链接/);
});

test('optional tools are gated and boot rejects parse-only baseline options before launch', async t => {
  const { call, names } = await project(t, '--write', '--engine', 'EmueraFixture.exe');
  assert.equal(names.length, 21);
  assert(names.includes('era_verify') && names.includes('undo_edit') && names.includes('apply_edit'));
  await assert.rejects(call('era_verify', { mode: 'boot', baseline: 'record' }), /parse/);
});

test('line windows, preprocessor, calls, comments and imbalance', async t => {
  const { call, file } = await project(t);
  const path = 'ERB/main.ERB';
  fs.appendFileSync(file(path), '[SKIPSTART]\r\nCALL HELLO\r\n[SKIPEND]\r\n');
  assert.equal((await call('read_lines', { path, start: 2, count: 1 })).text, 'CALL HELLO');
  assert.equal((await call('check_erb', { path })).blockDelta.IF, 1);
  assert.deepEqual((await call('era_symbols', { query: 'hello' })).matches.map(m => m.line), [2, 4]);
  assert.equal((await call('read_erb_file', { path })).encoding, 'utf8Bom');
  assert.equal((await call('preview_edit', { path, oldText: 'IF 1', newText: 'SIF 1' })).writable, false);
});

test('CP932, CRLF, backup, byte-exact undo and unrepresentable text', async t => {
  const { call, file } = await project(t, '--write');
  const path = 'ERB/台詞.ERB';
  const original = iconv.encode('@台詞\r\nPRINT 日本語\r\n', 'cp932');
  fs.writeFileSync(file(path), original);
  const change = newText => call('preview_edit', { path, oldText: '日本語', newText });
  await assert.rejects(change('🌙'), /无损/);
  const plan = await change('こんにちは');
  assert.equal(plan.encoding, 'cp932');
  assert.deepEqual(fs.readFileSync(file(path)), original);
  const { undoId, backup } = await call('apply_edit', { planId: plan.planId });
  assert.deepEqual(fs.readFileSync(backup), original);
  assert.deepEqual(fs.readFileSync(file(path)), iconv.encode('@台詞\r\nPRINT こんにちは\r\n', 'cp932'));
  await call('undo_edit', { undoId });
  assert.deepEqual(fs.readFileSync(file(path)), original);
});

test('ambiguous edits, stale previews and stale undo never overwrite changes', async t => {
  const { call, file } = await project(t, '--write');
  const path = 'ERB/main.ERB';
  const change = oldText => call('preview_edit', { path, oldText, newText: 'SIF 1' });
  await assert.rejects(change('HELLO'), /一次/);
  const { planId } = await change('IF 1');
  fs.appendFileSync(file(path), ';changed');
  await assert.rejects(call('apply_edit', { planId }), /已变化/);
  const { undoId } = await call('apply_edit', { planId: (await change('IF 1')).planId });
  assert.equal(fs.readFileSync(file(path), 'utf8')[0], '\uFEFF');
  fs.appendFileSync(file(path), ';later');
  await assert.rejects(call('undo_edit', { undoId }), /已变化/);
});

test('new files, mixed endings and extensions', async t => {
  const { call, file } = await project(t, '--write');
  const path = 'ERB/新建.ERH';
  assert.equal((await call('era_variable', { name: 'TEST' })).total, 0);
  const { planId } = await call('preview_edit', { path, newText: '#DIM TEST\n' });
  const { undoId } = await call('apply_edit', { planId });
  assert.equal(fs.readFileSync(file(path), 'utf8'), '\uFEFF#DIM TEST\r\n');
  assert.equal((await call('era_variable', { name: 'TEST' })).total, 1);
  const { backup } = await call('undo_edit', { undoId });
  assert(!fs.existsSync(file(path)) && fs.existsSync(backup));
  assert.equal((await call('era_variable', { name: 'TEST' })).total, 0);
  fs.writeFileSync(file(path), 'A\r\nB\n');
  await assert.rejects(call('preview_edit', { path, oldText: 'A', newText: 'Z' }), /换行/);
  await assert.rejects(call('preview_edit', { path: 'bad.exe', newText: 'X' }), /仅支持/);
});

test('three-way merge applies independent changes and blocks conflicts', async t => {
  const { call, file } = await project(t, '--write');
  const paths = { base: 'base.csv', local: 'local.csv', incoming: 'next.csv' };
  fs.writeFileSync(file(paths.base), 'A\nB\nC\n');
  fs.writeFileSync(file(paths.local), 'X\nB\nC\n');
  fs.writeFileSync(file(paths.incoming), 'Y\nB\nC\n');
  const conflict = await call('preview_merge', paths);
  assert.equal(conflict.conflictCount, 1);
  assert(!conflict.planId);
  fs.writeFileSync(file(paths.incoming), 'A\nB\nY\n');
  const { planId } = await call('preview_merge', paths);
  await call('apply_edit', { planId });
  assert.equal(fs.readFileSync(file(paths.local), 'utf8'), 'X\nB\nY\n');
});

test('incremental index tracks edits, moves, deletes, macros, rebuilds and guarded directories', async t => {
  const { call, file } = await project(t);
  fs.mkdirSync(file('ERB/backup'));
  fs.writeFileSync(file('ERB/backup/old.ERB'), '@OLD');
  fs.symlinkSync(file('ERB'), file('ERB/link'), 'junction');
  const first = await call('era_index');
  assert.equal(first.scanned, 1);
  assert.equal(first.parsed, 1);
  assert.equal((await call('era_index')).reused, 1);
  fs.writeFileSync(file('ERB/other.erb'), '[IF FEATURE]\n@YES\n[ELSE]\n@NOW\n[ENDIF]');
  const added = await call('era_index');
  assert.equal(added.reused, 1);
  assert.equal(added.parsed, 1);
  assert.equal((await call('era_symbols', { query: 'now' })).matches.length, 1);
  fs.writeFileSync(file('ERB/other.erb'), '[IF FEATURE]\n@YES\n[ELSE]\n@NEW\n[ENDIF]');
  assert.equal((await call('era_symbols', { query: 'now' })).matches.length, 0);
  assert.equal((await call('era_symbols', { query: 'new' })).matches.length, 1);
  const [on, off] = await Promise.all([['feature'], []].map(macros => call('era_symbols', { query: 'yes', macros })));
  assert.equal(on.matches.length, 1);
  assert.equal(off.matches.length, 0);
  assert.equal((await call('era_index', { rebuild: true })).parsed, 2);
  fs.renameSync(file('ERB/other.erb'), file('ERB/new.erb'));
  const moved = await call('era_index');
  assert.equal(moved.removed, 1);
  assert.equal(moved.parsed, 1);
  fs.unlinkSync(file('ERB/new.erb'));
  assert.equal((await call('era_index')).removed, 1);
  assert.equal((await call('era_symbols', { query: 'new' })).matches.length, 0);
  await assert.rejects(call('era_index', { directory: 'ERB/link' }), /链接/);
  await assert.rejects(call('era_call_tree', { directory: '..', name: 'MAIN' }), /范围/);
});

test('graph respects direction, limits, local labels, dynamic calls, duplicates and cycles', async t => {
  const { call, file } = await project(t);
  fs.appendFileSync(file('ERB/main.ERB'), [
    '$LOCAL', 'GOTO LOCAL', 'TRYCALL MAIN', 'CALLFORM %TARGET%', 'JUMP UNKNOWN',
    'PRINTL CALL BAD', 'PRINTS "CALL BAD"', '@HELLO', 'CALLF サブ()', '@サブ',
  ].join('\n'));
  const tree = await call('era_call_tree', { name: '@hello' });
  assert.equal(tree.callers[0].from, 'MAIN');
  assert.equal(tree.nodes.find(n => n.name === 'HELLO').definitionCount, 2);
  assert.equal(tree.nodes.find(n => n.name === 'UNKNOWN').definitionCount, 0);
  assert(tree.callees.some(c => c.cycle && c.line === 2));
  assert(tree.callees.some(c => c.dynamic && c.to === '%TARGET%'));
  assert(tree.callees.some(c => c.to === 'サブ'));
  assert(!tree.nodes.some(n => ['LOCAL', 'BAD', '%TARGET%'].includes(n.name)));
  assert.equal((await call('era_symbols', { query: '$LOCAL' })).matches.length, 2);
  const limited = await call('era_call_tree', { name: 'HELLO', direction: 'callees', limit: 1 });
  assert.equal(limited.callers, undefined);
  assert.equal(limited.callees.length, 1);
  assert(limited.truncated);
  const impact = await call('era_impact', { kind: 'function', name: 'サブ', depth: 1 });
  assert.deepEqual(impact.callers.map(c => c.from), ['HELLO']);
  assert(impact.depthLimited);
});

test('variable usage and impact find saved assignments beyond the output limit', async t => {
  const { call, file } = await project(t);
  fs.writeFileSync(file('ERB/DIM.ERH'), '#DIM CONST 間隔 = 1\n#DIM SAVEDATA MONTHS\n#DIMS SAVEDATA 名前');
  fs.writeFileSync(file('ERB/main.ERB'), [
    '@CHANGE_MONTH', 'CALL CHECK', '@CHECK', 'MONTHS = MAX(間隔, 1)', 'MONTHS -= 1',
    'SIF MONTHS > 0', 'RETURN', 'PRINTL MONTHS', 'PRINTS "MONTHS"', 'PRINTFORMW 残り{MONTHS}',
    'MONTHS_LEFT = 3 ; MONTHS', 'CFLAG:TARGET:1 += MONTHS', 'MONTHS = MONTHS + 2', '++MONTHS',
  ].join('\n'));
  const usage = await call('era_variable', { name: 'months' });
  assert.deepEqual(usage.counts, { definition: 1, read: 3, write: 1, readWrite: 3 });
  assert.equal(usage.matches[1].function, 'CHECK');
  assert.equal(usage.savedata, true);
  const page = await call('era_variable', { name: 'MONTHS', limit: 2, offset: 2 });
  assert.deepEqual(page.matches, usage.matches.slice(2, 4));
  assert.equal(page.nextOffset, 4);
  const fn = await call('era_impact', { name: 'CHECK', kind: 'function' });
  assert.deepEqual(fn.savedata, ['MONTHS']);
  assert.deepEqual(fn.evidence.map(hit => hit.line), [4, 5, 13, 14]);
  assert.equal((await call('era_variable', { name: '名前' })).savedata, true);
  assert.equal((await call('era_variable', { name: 'CFLAG' })).counts.readWrite, 1);
  assert.equal((await call('era_variable', { name: 'TARGET' })).counts.read, 1);
  const impact = await call('era_impact', { name: '間隔', kind: 'variable', limit: 1 });
  assert.equal(impact.callers[0].from, 'CHANGE_MONTH');
  assert.deepEqual(impact.savedata, ['MONTHS']);
  assert(impact.warnings.length && impact.truncated);
  assert(!path.isAbsolute(impact.evidence[0].path));
  await assert.rejects(call('era_variable', { name: 'CFLAG:TARGET' }), /下标/);
});

test('offline comparison counts repetitions, ignores line drift and reports fatal separately', async t => {
  const { call, file } = await project(t);
  const args = { before: 'old.log', after: 'new.log' };
  fs.writeFileSync(file(args.before), '警告Lv1:ERB/Foo.ERB:第20行:重复\n警告Lv2:ERB/B.ERB:第7行:旧');
  fs.writeFileSync(file(args.after), [
    '警告Lv1:erb/foo.erb:第22行:重复', '警告Lv1:erb/foo.erb:第23行:重复',
    '警告Lv2:ERB/B.ERB:第7行:新', '发生了预期以外的错误:Emuera', 'System.Exception:错误',
  ].join('\n'));
  const result = await call('compare_logs', args);
  assert.deepEqual([result.newCount, result.unchangedCount, result.removedCount], [2, 1, 1]);
  assert(result.fatal.after && !result.fatal.before);
  fs.writeFileSync(file(args.after), 'unknown log');
  await assert.rejects(call('compare_logs', args), /无法识别/);
  await assert.rejects(call('compare_logs', { ...args, after: '../outside' }), /范围/);
});
