# Era MCP

**源码可用 · [MITNC-1.0（MIT + NO CLAUDE）](LICENSE)**　自 0.1.1 起适用于 Era MCP 的原创部分。[第三方组件和数据另有许可](NOTICE.md)。

把 **EraTW / Emuera** 的脚本工具接到你常用的 AI 助手里。适用于支持本地 stdio MCP 的客户端，独立运行，无需 VS Code、模型密钥或额外的聊天界面。

> “找到 `@EVENTFIRST` 的定义和调用，看看它会改哪些变量。先给我看差异，保留原文件的编码和换行。”

Era MCP 可以查找函数、读日文脚本、检索指令手册、分析报错，再把拟议修改做成可审阅的差异。默认提供 **13 个只读工具**。开启写入和引擎验证后共有 **16 个**。

[快速接入](#快速接入) · [工具清单](#工具清单) · [写入与回退](#写入与回退) · [实机验证](#实机验证) · [来源与许可](#来源与许可)

## 快速接入

需要 Node.js 22.14 或更高版本、npm 和 Git。首次安装需要下载依赖，构建后默认离线运行。

```sh
git clone https://github.com/QUXING-cmd/era-mcp.git
cd era-mcp
npm ci
npm run build
node dist/mcp/server.js --help
```

### Codex

把下面一段加入客户端的 `config.toml`，替换**工具位置**和**游戏目录**。游戏目录通常包含 `ERB` 和 `CSV`。

```toml
[mcp_servers.era]
command = "node"
args = ["D:/Tools/era-mcp/dist/mcp/server.js", "--root", "D:/Games/EraTW"]
tool_timeout_sec = 360
```

### Claude Code、Cline 及其他使用 mcpServers 的客户端

将 `era` 合并到已有配置，保留其他服务器。也可以在图形界面选择 stdio，分别填入命令和参数。

```json
{
  "mcpServers": {
    "era": {
      "command": "node",
      "args": ["D:/Tools/era-mcp/dist/mcp/server.js", "--root", "D:/Games/EraTW"]
    }
  }
}
```

重启或刷新客户端，试着说 **“请用 era 的 profile_project 扫描当前游戏，告诉我 ERB 数量、编码分布和引擎版本线索。”** 无需手动保持一个终端窗口。直接启动服务后没有输出是正常现象，它正在等待客户端请求。

- [JSON 配置](examples/mcp.json) · [TOML 配置](examples/codex.toml) · [可选的 Agent 工作说明](skills/era/SKILL.md)
- 多个游戏可以分别注册为 `era_tw`、`era_other`，各自指定 `--root`。省略时依次尝试 `ERA_MCP_ROOT` 和进程工作目录。
- 读取允许工程内的普通文件。请只选择可信游戏目录，不要包含私人文件。服务拒绝直接路径越界和符号链接。客户端自己的终端和编辑器权限需要另外管理。
- Windows 示例使用正斜杠。找不到 `node` 时，将 command 改为 Node 可执行文件的绝对路径。

## 工具清单

| 目标 | 工具 | 用法与限制 |
| --- | --- | --- |
| 了解工程 | `profile_project` | 统计 ERB / CSV、角色、口上、变量、配置和编码样本。优先支持标准 EraTW 目录 |
| 读取脚本 | `read_erb_file` · `read_lines` | 自动识别 UTF-8、CP932、带 BOM 的 UTF-16/32。前者最多读 256 KiB，后者从指定行读最多 500 行 |
| 查函数 | `era_symbols` | 默认扫描 ERB 目录，以名字片段查找定义和静态调用，返回路径和行号 |
| 检查结构 | `check_erb` | 报告逻辑行问题、预处理状态、括号和控制块数量差。支持指定宏名数组 `macros` |
| 读日志 | `parse_emuera_log` | 从日志开头读取最多 256 KiB，提取分类、位置和致命错误。注意截断标记 |
| 查手册 | `search_reference` · `lookup_reference` | 离线快照含 404 条、725 个名字。可查 `PRINTFORMS` 或 `#LOCALSIZE` |
| 查经验 | `search_knowledge` · `lookup_knowledge` | 编码、口上结构、存档迁移、版本合并等 |
| 查上游设置 | `setting_help` | 供从 era-harness 迁移的用户查原 VS Code 插件设置 |
| 预览 | `preview_edit` · `preview_merge` | 返回差异和结构检查，合并遇到冲突时返回冲突片段 |
| 修改 | `apply_edit` · `undo_edit` | 需显式启用 `--write` |
| 验证 | `era_verify` | 需显式指定 `--engine` |

指令查询默认不用网络。如需联网更新单页，在服务环境中设置 `ERA_HARNESS_REFERENCE_ONLINE=auto`。此时可能访问上游文档站，单次请求仍可传 `online: false`。

## 写入与回退

在 `args` 末尾添加 `"--write"`。建议在客户端为 `apply_edit`、`undo_edit` 和 `era_verify` 开启逐次确认。**计划编号只把预览和写入关联起来，人工批准由客户端负责。**

1. 用 `preview_edit` 提交相对路径、唯一命中的原文和新文本。省略 `oldText` 表示新建，父目录需已存在。
2. 审阅差异、编码和 `checks`。确认后在同一会话用 `apply_edit` 提交返回的 `planId`。计划保留 10 分钟，最多 5 个。
3. 服务再次核对原始字节，备份到原文件旁的 `*.bak`，写入后逐字节复检。如需回退，向 `undo_edit` 提交 `undoId`。会话保留最近 5 次可撤销写入，重启后磁盘备份仍在。撤销新建会把内容保留在备份里。

例如，将一处输出从早安改成晚安，可向 `preview_edit` 传入以下参数。

```json
{"path":"ERB/HELLO.ERB","oldText":"PRINTL おはよう","newText":"PRINTL こんばんは"}
```

**更新魔改文件**时，把公共旧版、本地版、新版放在工程内不同位置，向 `preview_merge` 提交 `base`、`local` 和 `incoming`。只有本地版会成为写入目标。建议把对照文件放在 ERB 加载目录外，避免游戏重复加载。当前支持逐文件三方合并，社区版下载和批量更新需另行处理。

只允许修改 ERB、ERH 和 CSV。新建默认 UTF-8 BOM 和 CRLF。已有文件保留检测到的 UTF-8 / CP932、BOM 和 LF / CRLF。遇到混合换行、损坏编码、无法逐字节往返或无法表示的新字符时拒绝写入。纯 ASCII 和部分无 BOM 文本存在编码歧义，严格 UTF-8 校验通过时优先按 UTF-8 处理。请避免多进程同时修改同一个文件。

## 实机验证

在 Windows 上将 `"--engine", "Emuera_skiaV16.1_x64.exe"` 加入参数，替换为游戏根目录内可信的实际文件名。需要支持 `--CliDebug` 的引擎。调用之前关掉手动运行的游戏。引擎可能显示窗口、写日志、刷新缓存或执行游戏脚本，即使没有开启 `--write` 也一样。

- `{"mode":"parse","target":"ERB/HELLO.ERB"}` 请求解析。检查 `completed` 和诊断数，解析完成仍可能有错误。
- `{"mode":"boot"}` 观察启动并退出。`reachedInputWait` 仅代表引擎在等输入，具体玩法仍需验证。

默认等待 120 秒，可用 `timeoutSeconds` 指定 10 至 300 秒。客户端超时应留出握手和退出时间。自动测试使用模拟 CliDebug 进程。

## 局限与测试

- 按行读取、检查和编辑的单文件上限为 8 MiB。符号扫描跳过超限或解码失败的文件，查看 `skipped` 与 `truncated`。
- 静态分析可能漏掉动态调用、重命名和未传入的宏。结构计数相抵也可能隐藏顺序错误。
- 运行 `npm test` 会重新构建并通过 stdio 客户端测试。测试使用临时工程，无需个人存档或游戏文件。

## 来源与许可

感谢 [1438998005/era-harness](https://github.com/1438998005/era-harness) 的核心库、原有 8 个只读工具、合并和引擎协议实现。本项目将这些能力独立打包，增加项目路径约束、符号和行范围检索、可回退的编辑流程及可选引擎验证。

自 0.1.1 起，Era MCP 的原创代码、对上游的修改、文档、测试和示例采用 [MITNC-1.0（MIT + NO CLAUDE）](LICENSE)。这是一份自定义的源码可用许可，不属于 OSI 认可的开源许可。0.1.0 已授出的权利继续有效。

**还能用 Claude Code 吗？** 第 2(c) 条允许独立用户为自身的非 Anthropic 目的选择工具。该许可排除 Anthropic、其关联方及第 2 条规定的其他主体，使用工具不会赋予这些主体留存、训练或评测本项目的权利。再分发时须保留版权和许可声明，并遵守第 2 条。

本项目取用的 era-harness 旧版代码和 A 类知识保留 [Apache-2.0](LICENSE-APACHE) 授权。部分 ERB 组件保留 MIT 许可。**内置指令数据和 B 类知识仍按 CC BY-NC 4.0 授权，仅限非商业用途。** 详见 [来源、署名与许可范围](NOTICE.md)。
