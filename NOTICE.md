# Sources and licensing

Era MCP v0.1.0 derives from [1438998005/era-harness](https://github.com/1438998005/era-harness/tree/c5bd230028bcaf5e157eb581c31759e75de9f02b) at commit `c5bd230028bcaf5e157eb581c31759e75de9f02b`. Credit goes to the era-harness authors and contributors, the upstream projects below and contributors to this standalone port.

The project code is distributed under [Apache-2.0](LICENSE), subject to the following third-party notices. This repository includes non-commercial reference material. The code license does not relicense that material.

| Content | Origin and terms |
| --- | --- |
| Core, MCP handlers and settings | Selected files from `packages/era-harness-core/src`, Apache-2.0 |
| `src/engine`, `src/merge.ts` | Adapted from `src/core/era` and `src/core/update/merge.ts`, Apache-2.0 |
| ERB logical reader, identifier rules and builtin table | Poboking and contributors, emuera-lsp / Kotera, MIT. [Attribution and license text](notices/NOTICE-emuera-lsp-port.md) |
| `src/reference/data` | [qirchen421/emuera.sk.doc](https://github.com/qirchen421/emuera.sk.doc/tree/41451be6091363e37ed066aaf04416decbf0127f) contributors, [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). [Snapshot and attribution](notices/NOTICE-emuera-sk-doc.md) |
| `src/knowledge/data` | A entries Apache-2.0. B entry `erabasic-syntax-directives` derived from emuera.sk.doc, CC BY-NC 4.0. [Entry inventory and sources](notices/NOTICE-knowledge-sources.md) |

The data snapshots are carried over unchanged from era-harness. The port changes the server entry point and path handling, adapter imports, engine lifecycle and merge logic, adds editing, scanning, tests and documentation, and omits the editor UI. Upstream notices are retained as historical records. Their build instructions refer to the upstream tree.

请保留上述署名和 notice 文件。指令数据和 B 类知识仅供非商业使用。仓库不包含游戏、引擎、用户工程或存档。
