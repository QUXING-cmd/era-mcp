import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCliDebugBootWatch, runCliDebugParse } from '../dist/engine/clidebug.js';

const simulate = (exe, args, options) => {
  assert.equal(args[0], '--CliDebug');
  const script = [
    "const send = o => console.log(JSON.stringify(o));",
    "send({ type: 'hello', protocol: 1, version: 'fixture' });",
    "send({ type: 'ready' });",
    args.length > 1 ? "send({ type: 'out', text: '文件解析完成' });" : "send({ type: 'wait' });",
    "require('node:readline').createInterface({input:process.stdin}).on('line', s => {",
    "const {cmd, id} = JSON.parse(s); if (cmd === 'quit') process.exit(0);",
    "if (cmd === 'log') send({type:'result', id, log:'title'}); });"
  ].join('\n');
  return spawn(process.execPath, ['-e', script], options);
};

test('CliDebug fixture handles parse completion, boot wait, console and quit', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'era-engine-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const options = { exePath: path.join(dir, 'Emuera.exe'), spawnFn: simulate, timeoutMs: 10000, settleTimeoutMs: 10000 };
  const parse = await runCliDebugParse({ ...options, targetPath:dir });
  assert.equal(parse.completionSeen, true);
  assert.equal(parse.endedBy, 'quit');
  const boot = await runCliDebugBootWatch(options);
  assert.equal(boot.reachedInputWait, true);
  assert.equal(boot.logText, 'title');
  assert.equal(boot.endedBy, 'quit');
});
