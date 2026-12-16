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
  assert.equal(names.length, 13);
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
  const { planId } = await call('preview_edit', { path, newText: '#DIM TEST\n' });
  const { undoId } = await call('apply_edit', { planId });
  assert.equal(fs.readFileSync(file(path), 'utf8'), '\uFEFF#DIM TEST\r\n');
  const { backup } = await call('undo_edit', { undoId });
  assert(!fs.existsSync(file(path)) && fs.existsSync(backup));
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
