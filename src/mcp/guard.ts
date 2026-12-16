import path from 'node:path';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  root: { type: 'string' }, write: { type: 'boolean' }, engine: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
}});
if (values.help) {
  console.log('era-mcp --root <game-directory> [--write] [--engine <Emuera.exe>]');
  process.exit(0);
}
const root = realpathSync(values.root || process.env.ERA_MCP_ROOT || process.cwd());
if (!statSync(root).isDirectory() || path.parse(root).root === root)
  throw new Error('请指定游戏目录，不能使用整块磁盘作为工程目录。');

export function resolveProject(input: string, create = false): string {
  const file = path.resolve(root, input);
  const rel = path.relative(root, file);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) || /[:\0]/.test(rel))
    throw new Error('路径超出工程范围或无效。');
  let current = root;
  for (const part of rel.split(path.sep).filter(Boolean)) {
    if (process.platform === 'win32' && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)))
      throw new Error('无效的 Windows 路径。');
    current = path.join(current, part);
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (!info && create && current === file) return file;
    if (!info) throw new Error('路径不存在 ' + current);
    if (info.isSymbolicLink() || !(info.isDirectory() || info.isFile()))
      throw new Error('不支持链接或特殊文件 ' + current);
  }
  return current;
}

// The profiler reads these conventional locations implicitly, even when not listed by a scan.
export function checkProfile(input: string) {
  const dir = resolveProject(input);
  for (const name of ['emuera.config', 'lazyloading.cfg', 'ERB', 'CSV', 'CSV/Chara',
    'ERB/DIM.ERH', 'ERB/DIM_als.ERH', 'ERB/口上・メッセージ関連',
    'ERB/口上・メッセージ関連/個人口上', 'ERB/魔改内容']) {
    const target = path.join(dir, name);
    if (lstatSync(target, { throwIfNoEntry: false })) resolveProject(target);
  }
  return dir;
}

const engine = values.engine ? resolveProject(values.engine) : undefined;
if (engine && (path.dirname(engine) !== root || !/^emuera.*\.exe$/i.test(path.basename(engine)) || !statSync(engine).isFile()))
  throw new Error('引擎必须是工程根目录中的 Emuera*.exe。');
export const options = { root, write: !!values.write, engine };
