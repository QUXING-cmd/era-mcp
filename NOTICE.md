# Sources and licensing

## Era MCP contributions

Copyright (c) 2026 QUXING-cmd and Era MCP contributors.

Starting with 0.1.1, Era MCP's original contributions are available under [MITNC-1.0 (MIT + NO CLAUDE)](LICENSE), identified as `LicenseRef-MITNC-1.0`. The terms follow the [era-harness license text at 2d84f91](https://github.com/1438998005/era-harness/blob/2d84f917109fbf381a099b384d8050399d73d2ec/LICENSE) with project-specific attribution and scope. This is a custom source-available license. See Section 2 for the exclusion, independent use and redistribution conditions.

These contributions include the standalone editing and analysis tools, project path handling, integration changes, tests, examples and documentation. In mixed files, MITNC-1.0 covers only Era MCP's own contributions. Earlier grants remain in effect, including the [0.1.0 license](https://github.com/QUXING-cmd/era-mcp/blob/916f63c5ba7b57bcc96ad4967dd70d5cc66b2650/LICENSE) and its [third-party notices](https://github.com/QUXING-cmd/era-mcp/blob/916f63c5ba7b57bcc96ad4967dd70d5cc66b2650/NOTICE.md).

## Third-party material

Era MCP derives from [1438998005/era-harness at c5bd230](https://github.com/1438998005/era-harness/tree/c5bd230028bcaf5e157eb581c31759e75de9f02b). That snapshot was distributed under [Apache-2.0](LICENSE-APACHE) with the exceptions below. Credit goes to the era-harness authors and contributors and the respective upstream authors. Dependencies retain their own licenses.

| Content | Origin and terms |
| --- | --- |
| Imported core, MCP handlers and settings | Portions from `packages/era-harness-core/src`, Apache-2.0 |
| Imported engine and merge logic in `src/engine` and `src/merge.ts` | Portions from `src/core/era` and `src/core/update/merge.ts`, Apache-2.0 |
| ERB logical reader, identifier rules and builtin table | Poboking and contributors, emuera-lsp / Kotera, MIT. [Attribution and license text](notices/NOTICE-emuera-lsp-port.md) |
| `src/reference/data` | [qirchen421/emuera.sk.doc](https://github.com/qirchen421/emuera.sk.doc/tree/41451be6091363e37ed066aaf04416decbf0127f) contributors, [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/). [Snapshot and attribution](notices/NOTICE-emuera-sk-doc.md) |
| `src/knowledge/data` | A entries Apache-2.0. B entry `erabasic-syntax-directives` derived from emuera.sk.doc, CC BY-NC 4.0. [Entry inventory and sources](notices/NOTICE-knowledge-sources.md) |

The data snapshots are carried over unchanged from era-harness. The port changes the server entry point and path handling, adapter imports, engine lifecycle and merge logic, adds editing, scanning, tests and documentation, and omits the editor UI. Upstream notices are retained as historical records. Their build instructions refer to the upstream tree.

请保留上述署名、许可全文和第三方声明。`notices/` 中的“本仓库”指取用时的 era-harness 上游仓库。指令数据和 B 类知识仅供非商业使用。仓库不包含游戏、引擎、用户工程或存档。
