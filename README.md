# cli-skills

让一个编程 Agent 点名调用另一个 Agent 的本机 CLI，并把执行进度传回当前会话。四个技能可以单独安装，也可以一起使用。每个技能以**接收任务的 Agent** 命名。

| 技能 | 调用的 CLI | 流式协议 | 默认模式 | 加 `--write` |
| --- | --- | --- | --- | --- |
| [codex](skills/codex/SKILL.md) | OpenAI Codex | [exec --json](https://developers.openai.com/blog/eval-skills) | read-only | workspace-write |
| [agy](skills/agy/SKILL.md) | Google Antigravity | [stream-json](https://antigravity.google/docs/cli/headless/) | plan | accept-edits |
| [qwen](skills/qwen/SKILL.md) | Qwen Code | [stream-json](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/) | plan | auto-edit |
| [claude](skills/claude/SKILL.md) | Claude Code | [stream-json](https://code.claude.com/docs/en/cli-reference) | plan | acceptEdits |

## 安装到项目

需要 Node.js 20+ 和已安装、已登录的目标 CLI。脚本只用 Node.js 内置模块，沿用目标 CLI 的模型配置和额度。请先确认调用方的终端可以通过 `PATH` 找到目标命令。

```sh
git clone https://github.com/Sud0x67/cli-skills.git
cd cli-skills
node install.mjs /path/to/project
```

把 `/path/to/project` 换成要使用技能的项目根目录。只需要两个目标时，可以运行 `node install.mjs /path/to/project codex claude`。

安装器将所选技能复制到项目的 `.agents/skills/`（[Codex](https://developers.openai.com/codex/skills/)、[Antigravity](https://antigravity.google/docs/skills/)、[Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/skills/)）和 `.claude/skills/`（[Claude Code](https://code.claude.com/docs/en/skills)）。每个技能先复制到临时目录，验证必需文件后再整体移入。已有同名目录会跳过。也可以手动复制一个完整的 `skills/<名称>/` 目录。重新打开项目会话后使用。

## 在 Agent 中使用

在目标项目的对话中点名调用，或通过宿主的技能菜单选择。按顺序委派多个任务时，由最初的调用方分别发起，避免子进程互相调用。

| 当前会话 | 示例 |
| --- | --- |
| Codex | `$claude 请审查未提交的修改，只报告能复现的问题，显示工具进度。` |
| Claude Code | `/codex 给解析器补一个空输入测试，只改 tests/，完成后报告测试结果。` |
| Qwen Code | `/agy 只读检查启动流程，列出配置加载顺序。` |
| Antigravity | `/qwen 找出这个项目里最容易遗漏的边界条件，先别改代码。` |

调用方会收到带 Agent 名称和耗时的状态。下面是一次审查任务的示例输出。

```text
[claude 0.0s] starting review requestedModel=CLI Default
[claude 0.4s] running
[claude 1.2s] tool_start Read
[claude 1.3s] tool_end Read
[claude 2.7s] responding
[claude 2.9s] completed
```

宿主是否能在对话中逐条显示进度，取决于它对终端输出的处理。若宿主等命令结束才显示输出，可直接在终端运行下方脚本查看实时进度。

## 直接运行

在本仓库根目录执行。任务可写在 `--` 后面，也可以通过标准输入传入多行文本。使用标准输入可避免将任务写入启动脚本的命令行参数。

```sh
node skills/codex/scripts/run.mjs --cwd /path/to/project -- '检查未提交的修改'
node skills/agy/scripts/run.mjs --cwd /path/to/project --jsonl -- '解释项目结构'
node skills/qwen/scripts/run.mjs --cwd /path/to/project --write <<'TASK'
仅在 tests/ 中补充解析器的空输入测试。
说明覆盖了什么，以及是否实际运行了测试。
TASK
```

| 参数 | 作用 |
| --- | --- |
| `--cwd DIR` | 目标项目，默认使用当前目录 |
| `--model NAME` | 指定目标 CLI 的模型，省略时沿用 CLI 配置 |
| `--write` | 在用户授权后启用对应 CLI 的编辑模式 |
| `--heartbeat SEC` | 无状态变化时发送心跳，默认 15 秒，设为 0 关闭 |
| `--timeout SEC` | 包括等待标准输入在内的时间上限，默认 900 秒，设为 0 关闭。超时后另留最多 1.5 秒清理管道 |
| `--details` | 显示文件路径、命令摘要，写入模式下还会汇总 Git 工作区变化 |
| `--jsonl` | 向标准输出逐行发送结构化事件，供调用方解析 |

默认进度写入 stderr，stdout 只输出一次最终答复。加 `--jsonl` 后，每行包含 `agent`、`type` 和 `elapsed_ms`。下面截取了部分示例事件。

```jsonl
{"agent":"qwen","type":"starting","elapsed_ms":0,"mode":"review","requestedModel":null}
{"agent":"qwen","type":"tool_start","elapsed_ms":500,"tool":"Read","id":"read-1"}
{"agent":"qwen","type":"tool_end","elapsed_ms":610,"tool":"Read","id":"read-1"}
{"agent":"qwen","type":"delta","elapsed_ms":920,"text":"检查完成。"}
{"agent":"qwen","type":"completed","elapsed_ms":970,"text":"检查完成。","exit_code":0}
```

- `starting.requestedModel` 记录传给 CLI 的 `--model` 参数。省略时为 `null`，终端显示 `CLI Default`。该字段无法确认服务端实际使用的模型。
- `delta` 用于预览，粒度由 CLI 决定。Codex 通常按整条消息输出。以 `completed.text` 作为最终结果，避免把预览重复拼接到答复里。
- `tool_error` 或 `warning` 表示需要留意执行情况。只有收到成功的结束事件、获得非空最终答复且进程正常退出，才会报告 `completed`。完成后仍需检查实际改动和测试结果。
- `failed`、`timeout`、`cancelled` 均表示未成功。超时返回 124，Ctrl+C 返回 130，找不到目标 CLI 返回 127。如果 CLI 返回空答复，脚本会报告失败，即使之前已收到部分文本。失败时先检查工作区，已写入的文件不会自动回滚。

## 详细进度

默认情况下，能按工具 ID 配对的 `tool_end` 和 `tool_error` 会包含 `duration_ms`，记录脚本收到开始和结束事件之间的毫秒数。使用以下命令查看详细进度，可叠加 `--jsonl`。

```sh
node skills/claude/scripts/run.mjs --cwd . --write --details -- '补充解析器测试，只改 tests/ 目录'
```

示例输出节选

```text
[claude 1.1s] tool_start Edit
[claude 1.2s] tool_update Edit tests/parser.test.mjs
[claude 1.3s] tool_end Edit tests/parser.test.mjs (200ms)
[claude 2.1s] tool_start Bash node --test
[claude 3.4s] tool_end Bash node --test (1300ms)
[claude 3.6s] file_change tests/parser.test.mjs +12 -0
[claude 3.6s] change_summary 1 file
```

- 工具事件按上游提供的字段显示 `files` 或 `command`。输入晚于开始事件到达时，可能收到同一 ID 的 `tool_update`。工作区外路径显示为 `[external]`。命令仅显示白名单中的程序和常用子命令，未知命令显示为 `[command]`。详细日志可能包含敏感文件名，分享前请检查。
- `--write --details` 在任务前后比较目标目录的 Git 工作区，结束时按文件发送 `file_change`（`path` 及可用的 `added`、`removed`），再发送 `change_summary`（`total`）。失败时也可能有改动，仍以最后的终止事件判断任务是否成功。
- 忽略 Git 已忽略的未跟踪文件。对原有改动按大小、修改时间和权限判断变化，可能漏报或包含并发修改。原有改动和二进制文件省略行数。新未跟踪文件仅统计前 32 个中不超过 1 MiB 的普通文本文件。重命名按删除和新增展示。
- Git 不可用、目录不在仓库中、快照达到 5000 个差异文件或 Git 查询超限时，仅提示汇总不可用，不影响任务结果。

## 权限与边界

只向允许接触项目内容的 CLI 委派任务。目标进程会继承当前环境并读取自己的配置，可能将代码发给其模型服务。规划模式的具体权限由目标 CLI 决定。脚本不添加跳过审批的参数，也不建立独立的系统沙箱。父进程通过 `CLI_SKILLS_PARENT` 标记委派，脚本在检测到该变量时拒绝再次启动。

## 开发与验证

```sh
node tools/sync.mjs
node --test tests/skills.test.mjs
```

修改共享脚本时，编辑 `skills/codex/scripts/bridge.mjs` 和 `skills/claude/scripts/messages.mjs` 中对应的文件，再同步到其他技能。离线测试使用临时 CLI 模拟事件，覆盖工具状态、文本去重、错误、超时、取消和独立安装，不会调用付费模型。
