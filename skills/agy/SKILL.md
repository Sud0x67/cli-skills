---
name: agy
description: 用户点名让 Google Antigravity（Antigravity CLI，agy）在指定项目里审查、分析或修改代码时，通过本机 CLI 委派并实时汇报进度。仅询问产品用法时无需调用。Delegate a task to Google Antigravity with live CLI status.
---

# 调用 Google Antigravity

先说明将交给 Google Antigravity 的任务和范围。若自己就是目标 Agent，通常直接执行。除非用户明确需要第二个实例，避免自我调用。若已有 `CLI_SKILLS_PARENT`，完成收到的任务，不再转交。

## 执行

从本文件所在目录定位 `scripts/run.mjs`。把示例中的路径换成实际绝对路径，工作目录指向用户项目。使用带引号的 here-document 传入目标、必要上下文、边界和验收条件。子进程不继承对话内容，勿发送密钥或无关文件。

```sh
node "/path/to/agy/scripts/run.mjs" --cwd "/path/to/project" <<'TASK'
检查当前改动中的边界条件。仅报告能复现的问题，给出文件、行号及验证方法。不要改文件或继续委派。
TASK
```

- 脚本通过 `agy --input-format stream-json --output-format stream-json` 启动已登录的 CLI，默认使用 `plan`。用户授权修改时加 `--write`（`accept-edits`），在任务里限定可改文件。不要自行放宽其他权限。
- 用户指定模型时加 `--model NAME`。默认超时 900 秒，可用 `--timeout 秒数` 调整。多次委派时避免并发改同一文件。

## 汇报

用户要求详细进度、操作路径或修改清单时加 `--details`，汇报可用的工具路径、命令摘要和耗时。写入任务结束时核对 `file_change` 和 `change_summary`，并发修改也可能计入。不要把缺失的增删行数当作零。

使用支持流式输出的终端，保留 stderr 的状态。若宿主支持轮询，读同一进程的新增输出，在工具切换、阻塞或长时间运行时简短同步进度。默认每 15 秒无状态变化时显示心跳。看不到实时输出时只报告已知状态，勿重复启动。

默认 stdout 只有最终答复。需要解析分片时加 `--jsonl`，按行读取 stdout。展示工具名和进度，最终只取一次 `completed.text`，勿重复拼接 `delta`。脚本将任务编码为一条 user 事件。按 step_update 区分工具和文本，等待 result.status 为 SUCCESS。

退出码非零时说明错误或超时，检查是否已有部分改动，避免自动重试写任务。成功后核实答复、实际 diff 和必要测试，向用户区分已验证的结果与待确认项。
