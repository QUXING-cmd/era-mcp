import { isIdentifierTerminator } from './erb/identifier.js';
import { declaration, type Site, type Call, type Snapshot } from './project-index.js';

function identifier(input: string, fn: boolean) {
  const name = (fn ? input.trim().replace(/^@/, '') : input.trim()).toUpperCase();
  if (!name || [...name].some(isIdentifierTerminator) || /\s/.test(name))
    throw new Error(fn ? '请提供完整函数名。' : '请提供变量名，不含下标。');
  return name;
}

type Direction = 'callers' | 'callees';
function traverse(index: Snapshot, roots: string[], direction: Direction, depth: number, limit: number) {
  const upstream = direction === 'callers';
  const links = upstream ? index.incoming : index.outgoing;
  const edges: (Call & { depth: number; cycle: boolean })[] = [];
  const visited = new Set(roots);
  const queue = roots.map(name => [name]);
  let truncated = false, depthLimited = false;
  outer: for (const chain of queue) {
    const items = links.get(chain.at(-1)!);
    if (!items?.length) continue;
    if (chain.length > depth) { depthLimited = true; continue; }
    for (const call of items) {
      if (edges.length === limit) { truncated = true; break outer; }
      const next = upstream ? call.from : call.to;
      edges.push({ ...call, depth: chain.length, cycle: !call.dynamic && chain.includes(next) });
      if (!next || call.dynamic || visited.has(next)) continue;
      visited.add(next);
      queue.push([...chain, next]);
    }
  }
  return { edges, visited, truncated, depthLimited };
}

export function callTree(index: Snapshot, input: string, direction: Direction | 'both', depth: number, limit: number) {
  const name = identifier(input, true);
  const up = direction === 'callees' ? undefined : traverse(index, [name], 'callers', depth, limit);
  const down = direction === 'callers' ? undefined : traverse(index, [name], 'callees', depth, limit);
  const names = new Set([...(up?.visited ?? []), ...(down?.visited ?? [])]);
  const nodes = Array.from(names, name => {
    const defs = index.definitions.get(name) ?? [];
    return { name, definitionCount: defs.length, definitions: defs.slice(0, 5).map(({ path, line }) => ({ path, line })) };
  });
  return { name, nodes, callers: up?.edges, callees: down?.edges,
    depthLimited: !!(up?.depthLimited || down?.depthLimited),
    truncated: !!(up?.truncated || down?.truncated || nodes.some(n => n.definitionCount > 5) || index.stats.truncated),
    index: index.stats };
}

interface Usage extends Site {
  function: string;
  kind: 'definition' | 'read' | 'write' | 'readWrite';
  modifiers?: string[];
  savedTarget?: string;
}

// Exact token boundaries, including CFLAG:TARGET:slot and non-Latin identifiers.
function token(code: string, name: string, start = 0) {
  for (let i = code.indexOf(name, start); i >= 0; i = code.indexOf(name, i + 1)) {
    const end = i + name.length;
    if ((i === 0 || isIdentifierTerminator(code[i - 1])) &&
        (end === code.length || isIdentifierTerminator(code[end]))) return i;
  }
  return -1;
}
const assignment = /^([^\s:,=+*/%&|^!<>'\-()]+)(?::[^:\s=+*/%&|^!<>'\-]+)*\s*(\+\+|--|(?:[+*/%&|^'\-]|<<|>>)?=(?!=))/;
function destination(code: string) {
  const match = assignment.exec(code);
  if (match) return { name: match[1], compound: !['=', "'="].includes(match[2]) };
  const prefix = /^(?:\+\+|--)([^\s:]+)/.exec(code);
  if (prefix) return { name: prefix[1], compound: true };
  const command = /^(?:VARSET|FOR)\s+([^\s:,]+)/.exec(code);
  if (command) return { name: command[1], compound: false };
}

// Visit only files defining the requested function. This is a direct write check,
// not an inference about runtime branches or the side effects of callees.
function* savedWrites(index: Snapshot, name: string): Generator<Usage> {
  const paths = new Set(index.definitions.get(name)?.map(site => site.path));
  for (const { facts } of index.files.values()) {
    if (!facts || !paths.has(facts.path)) continue;
    let inside = false;
    for (const row of facts.code.split('\n')) {
      if (row.startsWith('@')) { inside = row.slice(1) === name; continue; }
      if (!inside) continue;
      const split = row.indexOf(' '), code = row.slice(split + 1);
      const target = destination(code);
      if (!target || !index.saved.has(target.name)) continue;
      yield { path: facts.path, line: Number(row.slice(0, split)), function: name, savedTarget: target.name,
        kind: target.compound || token(code, target.name, code.indexOf(target.name) + target.name.length) >= 0
          ? 'readWrite' : 'write' };
    }
  }
}

function* usages(index: Snapshot, name: string): Generator<Usage> {
  for (const { facts } of index.files.values()) {
    if (!facts?.code.includes(name)) continue;
    let scope = '';
    for (const row of facts.code.split('\n')) {
      if (row.startsWith('@')) { scope = row.slice(1); continue; }
      if (!row.includes(name)) continue;
      const split = row.indexOf(' '), code = row.slice(split + 1);
      const pos = token(code, name);
      if (pos < 0) continue;
      const site = { path: facts.path, line: Number(row.slice(0, split)), function: scope };
      const dim = declaration.exec(code);
      if (dim?.[2] === name) {
        yield { ...site, kind: 'definition', modifiers: dim[1].trim().split(/\s+/).filter(Boolean) };
        continue;
      }
      const write = destination(code);
      const target = write?.name ?? dim?.[2];
      if (target === name) {
        const compound = write?.compound || token(code, name, pos + name.length) >= 0;
        yield { ...site, kind: compound ? 'readWrite' : 'write' };
      } else {
        yield { ...site, kind: 'read', savedTarget: target && index.saved.has(target) ? target : undefined };
      }
    }
  }
}

export function variable(index: Snapshot, input: string, limit: number, offset: number) {
  const name = identifier(input, false), matches: Usage[] = [];
  const counts = { definition: 0, read: 0, write: 0, readWrite: 0 };
  let total = 0;
  for (const hit of usages(index, name)) {
    counts[hit.kind]++;
    total++;
    if (total > offset && matches.length < limit) matches.push(hit);
  }
  return { name, savedata: index.saved.has(name), counts, total, matches,
    offset, nextOffset: total > offset + limit ? offset + limit : undefined,
    truncated: total > offset + limit || index.stats.truncated, index: index.stats };
}

export function impact(index: Snapshot, input: string, kind: 'variable' | 'function', depth: number, limit: number) {
  const name = identifier(input, kind === 'function');
  const roots = new Set<string>(), files = new Set<string>(), saved = new Set<string>();
  const evidence: Usage[] = [];
  let total = 0;
  if (kind === 'function' && (index.definitions.has(name) || index.incoming.has(name))) roots.add(name);
  if (kind === 'variable' && index.saved.has(name)) saved.add(name);
  const hits = kind === 'function' ? savedWrites(index, name) : usages(index, name);
  for (const hit of hits) {
    if (hit.function) roots.add(hit.function);
    files.add(hit.path);
    if (hit.savedTarget) saved.add(hit.savedTarget);
    if (evidence.length < limit) evidence.push(hit);
    total++;
  }
  const up = traverse(index, [...roots].slice(0, limit), 'callers', depth, limit);
  for (const edge of up.edges) files.add(edge.path);
  for (const fn of up.visited) {
    for (const def of index.definitions.get(fn) ?? []) files.add(def.path);
  }
  return { kind, name, directFunctions: [...roots].slice(0, limit), callers: up.edges,
    files: [...files].slice(0, limit), evidence, savedata: [...saved].slice(0, limit),
    warnings: saved.size ? ['涉及 SAVEDATA。旧存档可能保留原值，请核对初始化、迁移和读档逻辑。'] : [],
    depthLimited: up.depthLimited, truncated: up.truncated || index.stats.truncated || total > limit ||
      roots.size > limit || files.size > limit || saved.size > limit, index: index.stats };
}
