import { readLogicalLines } from './erb/logical-line.js';
import { analyzeErb } from './merge.js';

export function inspect(text: string, macros: string[] = []) {
  const logical = readLogicalLines(text, { macros });
  const { blockDelta, parenDelta, labels } = analyzeErb(logical.lines.map(l => l.content).join('\n'));
  return {
    lines: logical.totalPhysicalLines, labels: labels.length, blockDelta, parenDelta,
    issues: logical.issues.slice(0, 50).map(i => ({ line: i.lineNo + 1, message: i.message })),
    issueCount: logical.issues.length, unclosed: logical.unbalanced,
  };
}
