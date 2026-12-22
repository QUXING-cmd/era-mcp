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

test('parse baselines compare repeated runs and keep prior data on incomplete or tail-only results', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'era-baseline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const baselineDir = path.join(dir, 'cache');
  const run = (mode, output, complete = true, tail = false) => runCliDebugParse({
    targetPath: dir, gameRoot: dir, exePath: path.join(dir, 'Emuera.exe'),
    baseline: { mode, dir: baselineDir }, timeoutMs: 10000,
    spawnFn: (_exe, _args, options) => {
      const script = [
        'const send = o => console.log(JSON.stringify(o));',
        "send({ type: 'hello', protocol: 1, version: 'fixture' }); send({ type: 'ready' });",
        tail ? "require('node:fs').writeFileSync('Analysis.log'," + JSON.stringify(output) + ');'
          : "send({type:'out',text:" + JSON.stringify(output) + '});',
        complete ? "send({type:'out', text:'文件解析完成'});" : 'setTimeout(()=>process.exit(0), 100);',
        "require('node:readline').createInterface({input:process.stdin}).on('line', s => {",
        "if(JSON.parse(s).cmd==='quit') process.exit(0); });",
      ];
      return spawn(process.execPath, ['-e', script.join('\n')], options);
    },
  });
  const old = '警告Lv1:ERB/main.ERB:第2行:old';
  const next = '警告Lv1:ERB/main.ERB:第3行:new';
  assert.equal((await run('auto', old)).baseline.created, true);
  assert.equal((await run('record', next, false)).baseline.skipReason, 'incomplete');
  assert.equal((await run('record', next, true, true)).baseline.skipReason, 'incomplete');
  const diff = (await run('auto', next)).baseline;
  assert.deepEqual([diff.mode, diff.newCount, diff.removedCount], ['compare', 1, 1]);
  assert.equal((await run('record', next)).baseline.created, true);
  assert.equal((await run('auto', next)).baseline.unchangedCount, 1);
});
