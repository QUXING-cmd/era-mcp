import { statSync } from 'node:fs';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { inspect, symbols } from '../analysis.js';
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

  server.registerTool('era_symbols', {
    description: '搜索 ERB/ERH 函数、标签和静态调用。忽略大小写，按名称片段匹配，跳过备份目录。动态调用可能漏报。',
    inputSchema: { directory: path.default('ERB'), query: z.string().min(1).max(200),
      limit: z.number().int().min(1).max(500).default(50), macros },
    annotations: read,
  }, async a => jsonResult(await symbols(opts.root, resolveProject(a.directory), a.query, a.limit, a.macros ?? [])));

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
      timeoutSeconds: z.number().int().min(10).max(300).default(120) },
    annotations: { ...mutate, openWorldHint: true },
  }, async a => {
    resolveProject(exePath);
    if (listActiveCliDebugSessions().length) throw new Error('引擎正在验证。');
    const timeoutMs = a.timeoutSeconds * 1000;
    if (a.mode === 'boot') {
      const r = await runCliDebugBootWatch({ exePath, settleTimeoutMs: timeoutMs });
      return jsonResult({ ...r, logText: r.logText?.slice(-10000), outText: r.outText.slice(-10000) });
    }
    const targetPath = resolveProject(a.target);
    if (!statSync(targetPath).isDirectory() && !/\.erb$/i.test(targetPath))
      throw new Error('解析目标应为目录或 ERB 文件。');
    const r = await runCliDebugParse({ exePath, targetPath, gameRoot: opts.root, timeoutMs });
    const { kind, diagnostics } = r.diagnosticsSource;
    return jsonResult({ completed: r.completionSeen, endedBy: r.endedBy, durationMs: r.durationMs,
      engine: r.hello?.version, source: kind, total: diagnostics.total, classes: diagnostics.classes.slice(0, 30),
      truncated: diagnostics.classes.length > 30, output: r.outText.slice(-5000) });
  });
}
