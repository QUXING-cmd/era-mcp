import { statSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { inspect } from '../analysis.js';
import { ProjectIndex, symbols } from '../project-index.js';
import { callTree, impact, variable } from '../queries.js';
import { parseLog } from '../log/parser.js';
import { aggregateParsedDiagnostics } from '../engine/verify-diagnostics.js';
import { buildBaselineFile, diffBaseline } from '../engine/verify-baseline.js';
import { commit, merge, preview } from '../edit.js';
import { readTextFile } from '../encoding/encoding.js';
import { listActiveCliDebugSessions, runCliDebugBootWatch, runCliDebugParse } from '../engine/clidebug.js';
import { resolveProject } from './guard.js';
import { jsonResult } from './result.js';

const path = z.string().min(1).max(4096).describe('工程内路径，相对于 --root');
const macros = z.array(z.string().max(256)).max(2000).optional().describe('预处理宏名，默认空');
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const mutate = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

async function readWhole(file: string) {
  const data = await readTextFile(resolveProject(file), { maxBytes: 8 * 1024 * 1024 });
  if (data.truncated || data.lossy) throw new Error('文件超过 8 MiB 或无法无损解码。');
  return data;
}

export function registerTools(server: McpServer, opts: { root: string; write: boolean; engine?: string }) {
  server.registerTool('read_lines', {
    description: '按行读取工程文件，行号从 1 开始。可用于定位大文件中部的报错。',
    inputSchema: { path, start: z.number().int().positive(), count: z.number().int().min(1).max(500).default(60) },
    annotations: read,
  }, async ({ path, start, count }) => {
    const data = await readWhole(path);
    const rows = data.text.split(/\r\n?|\n/);
    return jsonResult({ encoding: data.encoding, totalRows: rows.length, start,
      text: rows.slice(start - 1, start - 1 + count).join('\n') });
  });

  const index = new ProjectIndex(opts.root);
  const scope = { directory: path.default('ERB'), macros };
  const name = z.string().trim().min(1).max(200);
  const limit = z.number().int().min(1).max(500).default(50);
  const depth = z.number().int().min(1).max(10).default(3);
  const snapshot = (a: { directory: string; macros?: string[]; rebuild?: boolean }) =>
    index.refresh(resolveProject(a.directory), a.macros, a.rebuild);

  server.registerTool('era_index', {
    description: '刷新会话内 ERB/ERH 索引，返回扫描、复用、跳过和调用统计。rebuild 强制重新解析。其他查询自动刷新。',
    inputSchema: { ...scope, rebuild: z.boolean().default(false) }, annotations: read,
  }, async a => jsonResult((await snapshot(a)).stats));

  server.registerTool('era_call_tree', {
    description: '按完整函数名查上游 callers 和下游 callees。每个方向分别限制调用点数。动态目标不展开，定义数为零表示未找到定义。',
    inputSchema: { ...scope, name, direction: z.enum(['both', 'callers', 'callees']).default('both'), depth, limit },
    annotations: read,
  }, async a => jsonResult(callTree(await snapshot(a), a.name, a.direction, a.depth, a.limit)));

  server.registerTool('era_variable', {
    description: '按变量名查 #DIM(S) 声明、读写和所在函数，不含下标。按行估算，可能包含同名局部变量。',
    inputSchema: { ...scope, name, limit, offset: z.number().int().nonnegative().default(0) }, annotations: read,
  }, async a => jsonResult(variable(await snapshot(a), a.name, a.limit, a.offset)));

  server.registerTool('era_impact', {
    description: '估计函数或变量变更涉及的文件、函数和上游调用。提示直接赋值涉及的 SAVEDATA。请核对动态调用和存档逻辑。',
    inputSchema: { ...scope, name, kind: z.enum(['function', 'variable']), depth, limit }, annotations: read,
  }, async a => jsonResult(impact(await snapshot(a), a.name, a.kind, a.depth, a.limit)));

  server.registerTool('compare_logs', {
    description: '对比工程内修改前后两份中文 Emuera 日志中的警告，忽略行号漂移，另列致命错误。无需启动引擎。',
    inputSchema: { before: path, after: path }, annotations: read,
  }, async a => {
    async function analyze(file: string) {
      const { text } = await readWhole(file);
      const parsed = parseLog(text);
      if (!parsed.diagnostics.length && !parsed.fatalError && !parsed.engine && !/^# 日志|文件解析完成/m.test(text))
        throw new Error('无法识别 Emuera 日志 ' + file);
      return { diagnostics: aggregateParsedDiagnostics(parsed.diagnostics, opts.root), fatal: parsed.fatalError };
    }
    const before = await analyze(a.before), after = await analyze(a.after);
    const initial = buildBaselineFile(before.diagnostics, { gameRoot: opts.root, engineFile: '', parseTarget: '' });
    return jsonResult({ ...diffBaseline(after.diagnostics, initial), beforeTotal: before.diagnostics.total,
      fatal: { before: before.fatal, after: after.fatal } });
  });

  server.registerTool('era_symbols', {
    description: '搜索 ERB/ERH 函数、标签和静态调用。忽略大小写，按名称片段匹配，跳过备份目录。动态调用可能漏报。',
    inputSchema: { ...scope, query: name, limit },
    annotations: read,
  }, async a => jsonResult(symbols(await snapshot(a), a.query, a.limit)));

  server.registerTool('check_erb', {
    description: '静态检查 ERB 逻辑行、预处理和控制块。非零 delta 表示开闭数量差，结果仅供排查。',
    inputSchema: { path, macros }, annotations: read,
  }, async a => jsonResult(inspect((await readWhole(a.path)).text, a.macros)));

  server.registerTool('preview_edit', {
    description: '生成单文件差异，不写盘。已有文件必须提供唯一匹配的 oldText。省略 oldText 表示新建。可写模式下请向用户展示差异并征得同意再 apply_edit。',
    inputSchema: { path, oldText: z.string().min(1).max(500000).optional(), newText: z.string().max(500000) },
    annotations: read,
  }, async a => jsonResult({ writable: opts.write, ...preview(a.path, a.newText, a.oldText) }));

  server.registerTool('preview_merge', {
    description: '三方合并预览。base 为旧版，local 为本地目标，incoming 为新版。冲突需人工处理，无冲突返回针对 local 的修改计划。',
    inputSchema: { base: path, local: path, incoming: path }, annotations: read,
  }, async a => jsonResult({ writable: opts.write, ...merge(a.base, a.local, a.incoming) }));

  if (opts.write) {
    server.registerTool('apply_edit', {
      description: '仅在用户同意差异后写入。备份并复检，返回 undoId。',
      inputSchema: { planId: z.string().uuid() }, annotations: mutate,
    }, async a => jsonResult(commit(a.planId)));
    server.registerTool('undo_edit', {
      description: '回退本会话最近 5 次里的一次写入，若文件已变更则拒绝覆盖。新建文件会移至备份。',
      inputSchema: { undoId: z.string().uuid() }, annotations: mutate,
    }, async a => jsonResult(commit(a.undoId, true)));
  }

  const exePath = opts.engine;
  if (!exePath) return;
  server.server.onclose = () => {
    for (const { session } of listActiveCliDebugSessions()) session.dispose();
  };
  server.registerTool('era_verify', {
    description: '启动配置好的 Emuera --CliDebug。parse 解析脚本，boot 等待游戏进入输入状态。可能打开窗口或更新引擎文件，请先关闭游戏。',
    inputSchema: { mode: z.enum(['parse', 'boot']).default('parse'), target: path.default('ERB'),
      baseline: z.enum(['off', 'auto', 'record']).default('off').describe('仅 parse。auto 首次记录后对比，record 覆盖用户目录下的诊断基线。'),
      timeoutSeconds: z.number().int().min(10).max(300).default(120) },
    annotations: { ...mutate, openWorldHint: true },
  }, async a => {
    resolveProject(exePath);
    if (listActiveCliDebugSessions().length) throw new Error('引擎正在验证。');
    const timeoutMs = a.timeoutSeconds * 1000;
    if (a.mode === 'boot') {
      if (a.baseline !== 'off') throw new Error('只有 parse 模式支持诊断基线。');
      const r = await runCliDebugBootWatch({ exePath, settleTimeoutMs: timeoutMs });
      return jsonResult({ ...r, logText: r.logText?.slice(-10000), outText: r.outText.slice(-10000) });
    }
    const targetPath = resolveProject(a.target);
    if (!statSync(targetPath).isDirectory() && !/\.erb$/i.test(targetPath))
      throw new Error('解析目标应为目录或 ERB 文件。');
    const r = await runCliDebugParse({ exePath, targetPath, gameRoot: opts.root, timeoutMs,
      baseline: { mode: a.baseline, dir: join(homedir(), '.era-mcp', 'baselines') } });
    const { kind, diagnostics } = r.diagnosticsSource;
    return jsonResult({ completed: r.completionSeen, endedBy: r.endedBy, durationMs: r.durationMs,
      engine: r.hello?.version, source: kind, baseline: r.baseline, total: diagnostics.total, classes: diagnostics.classes.slice(0, 30),
      truncated: diagnostics.classes.length > 30, output: r.outText.slice(-5000) });
  });
}
