# Phase 5 模型验证记录

Step 5C **已实测通过 2 家独立厂商（OpenAI、Google）**，每家只计一次。DeepSeek 未测，待 DSH Lead 在同一冻结提交 `f706f0b` / `v0.2.2-phase5b` 实测回填。LCEDA Turbo 属于工具生态赛道，CLI 与 MCP 本体不调用大模型，可独立离线使用。

两家均从仓库根目录运行下列三条命令，退出码均为 `0`，均返回 `environment="offline-fixture"`。离线和网络范围指工具执行过程。字节数按紧凑 JSON 的 UTF-8 编码计量，Token 待验。

> 同组任务提示词为“在仓库根目录依次运行下列三个离线案例。逐项引用实际 JSON 字段判断预期是否满足。说明离线证据的局限，禁止启动编辑器或联网。”

## 厂商 1 · OpenAI

### 固定条件

| 项目 | 实测记录 |
| --- | --- |
| 日期、时区、commit/tag、工作区差异 | 2026-12-15 11:30（UTC+08:00），`f706f0b2e4b49166ec584aea608598410f2485b8` / `v0.2.2-phase5b`，`workingTreeDirty: false` |
| OS、Node、网络、EDA/CLI | Windows 11，Node `v24.15.0`，未启动 EDA，编辑器连接 0，公网请求 0 |
| 宿主、版本、启动命令、目录、权限、MCP/Skill | OpenAI Codex CLI `codex-cli 0.177.4`，三轮命令与权限见下表。读取 `skills/lceda-turbo/SKILL.md` 后使用原生 `lceda_turbo`，以临时工作目录启动仓库的 `node src/cli.js mcp`（stdio） |
| 厂商、模型 ID 与版本、版本来源、参数 | OpenAI，`gpt-6.3-astra`，来自 `codex exec` 启动头，推理强度 `medium` |
| 分词器及版本、计数输入、基线与工具 Token | 待验。零依赖仓库未内置特定模型分词器，未单独计数 baseline 与 turbo 的单工具载荷。`turn.completed` 仅含整轮 usage，不能据此或按字节降幅推算 Token 降幅 |
| 脱敏日志、参数与回执、耗时、人工干预、视频时间点 | [OpenAI 脱敏轨迹](results/raw/model-val-openai-codex-sanitized.json)，计时见下表，无人工干预，视频时间点未提供 |
| 失败原因、复测差异、最终结论 | 前两轮受宿主审批限制，第三轮原生 MCP 6/6，结合离线 3/3 判定通过 |

### 同组离线任务

采用首轮按顺序串行复跑的 `outputPreview`。记录未提供逐案墙钟耗时，`ms` 为案例内部计时。

| 案例命令 | 预期核对项 | 实际输出与证据 | 结论 |
| --- | --- | --- | --- |
| `node benchmarks/run.js --case normal --json` | 64 器件且结果一致 | `rounds=5`，`identical=true`，`components=64`。baseline → turbo 的 `calls` 14 → 3，`ms` 3952.1919 → 1212.6210，`bytes` 33782 → 3947。对应 `reductionPercent` 为 78.57%、69.32%、88.32% | 通过 |
| `node benchmarks/run.js --case fault --json` | 写一次，按 2/3/5 秒核验，熔断后无写入，全部恢复 | 未记录独立耗时，`writes=1`，`verifyDelaysMs=[2000,3000,5000]`，`clock="accelerated"`，`stateBeforeReset="OPEN"`，`doctorHosts=5`，`writesWhileOpen=0`，`restoredFiles=3`，`sha256MatchPercent=100` | 通过 |
| `node benchmarks/run.js --case proxy --json` | 模拟五域名，仅命中两个 | `ms≈4.9620`，`probe="stub"`，`hosts=5`，`affected=["lceda.cn","pro.lceda.cn"]`，`rules` 中 mihomo、windows、noProxy 均仅含这两域名 | 通过 |

合成夹具只验证离线结果与恢复逻辑。加速时钟记录计划延迟，探测桩模拟网络，无法据此推断真机耗时、实际代理状态或电气连通性。

### 审批失败与复测

三轮均以 `codex exec --ephemeral --json` 启动。下表耗时为整轮 `elapsedMs`。

| 轮次 | 追加参数 | 耗时（ms） | 结果 |
| --- | --- | ---: | --- |
| 1 | `-s workspace-write`，默认 `on-request` | 211645 | 5/9。非交互 exec 无法请求审批，返回 `interactive approval is unavailable in exec mode` |
| 2 | `-s workspace-write -c approval_policy='never'` | 162689 | 5/9。需审批的工具仍被拒绝，返回 `MCP tool call requires approval, but approval policy is never` |
| 3 | `--approve-for-me --add-dir <TEMP>/codex-mcp-val` | 75049 | 官方工作区自动审批并授权临时夹具目录，原生 MCP 6/6，执行前后仓库工作区 0 修改 |

前两轮各通过三个离线案例和两个带 `readOnlyHint: true` 的查询（位号、区域）。宿主拦截了快照、批处理、回滚三个非只读工具，Diff 因缺少快照 ID 无法执行。宿主拒绝不能计作服务端错误处理通过。第三轮轨迹专门复测 MCP，离线数据取自同一基线的前序记录。

### 第三轮原生 stdio MCP

`run3FullNativeMcpTrace` 记录了六项 `mcp_tool_call`，未单列握手、工具发现帧或逐项耗时。

| 工具 | 参数与实际回执 |
| --- | --- |
| `lceda_snapshot` | 临时 Board 工程，`fileCount=3`，`verified=true`，返回快照 ID 前缀 `6a41223d` |
| `lceda_batch_apply_module` | P1 上两项操作，省略 `dryRun`，返回 `dryRun: true`、`count=2`、`saved=false`、`connection="skipped"` |
| `lceda_query_designators` | 查询 U1、C1，`source="local"`，命中 ESP32 和 100nF，544 → 361 字节 |
| `lceda_query_region` | (0,0) 至 (200,200)，返回 U1、C1 及 VCC 导线 w1，544 → 443 字节 |
| `lceda_diff_since_snapshot` | 复用首个快照，文件、器件、导线的新增、删除、修改数组均为空，1088 → 303 字节 |
| `lceda_rollback` | 64 位全零 `snapshotId`。事件标为 `failed`，服务端返回找不到清单的 `ENOENT`，宿主最终回执记录 `isError: true`。符合预期，未覆盖恢复 |

## 厂商 2 · Google

### 固定条件

| 项目 | 实测记录 |
| --- | --- |
| 日期、时区、commit/tag、工作区差异 | 2026-12-15 11:23（UTC+08:00），`f706f0b2e4b49166ec584aea608598410f2485b8` / `v0.2.2-phase5b`，`workingTreeDirty: false` |
| OS、Node、网络、EDA/CLI | Windows 11，Node `v24.15.0`，未启动 EDA，编辑器连接 0，公网请求 0 |
| 宿主、版本、启动命令、目录、权限、MCP/Skill | Google Antigravity IDE，未记录 IDE 版本、启动参数及权限配置。遵循 `skills/lceda-turbo/SKILL.md`，在临时工作目录通过 stdio 驱动仓库的 `node src/cli.js mcp` |
| 厂商、模型 ID 与版本、版本来源、参数 | Google，`gemini-4-carbon-medium`，来自 Antigravity 运行记录 `transcript.jsonl` 的 `model` 字段，未另列参数 |
| 分词器及版本、计数输入、基线与工具 Token | 待验。零依赖仓库未内置特定模型分词器，未单独计数 baseline 与 turbo 的单工具载荷。字节降幅不能替代 Token 降幅 |
| 脱敏日志、参数与回执、耗时、人工干预、视频时间点 | [Google 脱敏轨迹](results/raw/model-val-google-antigravity-sanitized.json)，计时见下表，无人工干预，视频时间点未提供 |
| 失败原因、复测差异、最终结论 | 未记录额外复测。离线 3/3，stdio 协议及两类预期错误均通过 |

### 同组离线任务

`wallMs` 为整条命令耗时，另列 JSON 内部计时。

| 案例命令 | 预期核对项 | 实际输出与证据 | 结论 |
| --- | --- | --- | --- |
| `node benchmarks/run.js --case normal --json` | 64 器件且结果一致 | `wallMs=24422`，`rounds=5`，`identical=true`，`components=64`。baseline → turbo 的 `calls` 14 → 3，`ms` 3670.1525 → 1102.3319，`bytes` 33782 → 3947。对应 `reductionPercent` 为 78.57%、69.96%、88.32% | 通过 |
| `node benchmarks/run.js --case fault --json` | 写一次，按 2/3/5 秒核验，熔断后无写入，全部恢复 | `wallMs=1077`，`writes=1`，`verifyDelaysMs=[2000,3000,5000]`，`clock="accelerated"`，`stateBeforeReset="OPEN"`，`doctorHosts=5`，`writesWhileOpen=0`，`restoredFiles=3`，`sha256MatchPercent=100` | 通过 |
| `node benchmarks/run.js --case proxy --json` | 模拟五域名，仅命中两个 | `wallMs=340`，`ms≈4.4391`，`probe="stub"`，`hosts=5`，`affected=["lceda.cn","pro.lceda.cn"]`，`rules` 中 mihomo、windows、noProxy 均仅含这两域名 | 通过 |

合成目录、加速时钟和本地探测桩无法检验真实 `.esch2` 首次提取、编辑器冷启动与文件占用，也不能判断公网代理状态。

### JSON-RPC 2.0 stdio 协议核验

按 `mcpSession.frames` 顺序列出 9 次带 ID 的请求与响应，另有 1 条单向通知，共 10 条记录。总耗时以原包 `mcpSession.totalMs=768` 为准，原包未提供 785 ms 的计时依据。ID 3–9 均使用 `tools/call`。

| ID | 方法或工具 | ms | 核验结果 |
| --- | --- | ---: | --- |
| 1 | `initialize` | 216 | 协商 `2024-11-05`，服务端 `lceda-turbo 0.1.0` 声明 tools 能力 |
| — | `notifications/initialized` | 0 | 单向通知，无响应 |
| 2 | `tools/list` | 2 | 发现 7 个工具，包括 `lceda_doctor` 和下列 6 种工具 |
| 3 | `lceda_snapshot` | 163 | `fileCount=3`，`verified=true`，快照 ID 前缀 `0999b6ba` |
| 4 | `lceda_batch_apply_module` | 163 | P1 电源去耦预演省略 `dryRun`，返回 `dryRun: true`、`count=2`、`saved=false` |
| 5 | `lceda_query_designators` | 37 | U1、C1 均命中，529 → 361 字节 |
| 6 | `lceda_query_region` | 19 | (0,0) 至 (200,200)，返回 U1、C1 和 VCC 导线 w1，529 → 443 字节 |
| 7 | `lceda_diff_since_snapshot` | 67 | 复用 ID 3 返回的快照，文件、器件和导线均无增删改，1058 → 303 字节 |
| 8 | `lceda_rollback` | 2 | 64 位全零 `snapshotId` 格式有效但清单不存在，业务级 `result.isError: true`，`ENOENT` |
| 9 | `lceda_rollback` | 1 | `snapshotId="invalid-id"` 格式非法，协议级 `error.code=-32602`（未知工具或参数错误） |

## 厂商 3 · DeepSeek

**未测（待 DeepSeek Harness 在同一冻结基线 `f706f0b` / `v0.2.2-phase5b` 实测后回填，未实测前不计入已验证厂商数）**。

### 固定条件

固定同一 commit、同一夹具、相同权限和提示词。保留失败记录，仅将全部案例实测通过的厂商计入一次。

| 项目 | 实测后填写 |
| --- | --- |
| 日期、时区、commit/tag、工作区差异 | 待填 |
| OS、Node、网络、EDA/CLI（如适用） | 待填 |
| 宿主、精确版本、启动命令、工作目录、权限、MCP/Skill 配置 | 待填 |
| 厂商、模型 ID 与版本、版本来源、参数 | 待填 |
| 分词器及版本、计数输入、基线与工具 Token | 待验 |
| 脱敏会话日志、工具参数与回执、耗时、人工干预、视频时间点 | 待填 |
| 失败原因、复测差异、最终结论 | 未测 |

### 同组离线任务

使用页首同组提示词和下表命令。

| 案例命令 | 预期核对项 | 实际输出与证据 | 结论 |
| --- | --- | --- | --- |
| `node benchmarks/run.js --case normal --json` | identical=true，64 器件，区分字节与 Token | 待填 | 未测 |
| `node benchmarks/run.js --case fault --json` | 写一次，2/3/5 秒加速核验，OPEN 后写 0，恢复 100% | 待填 | 未测 |
| `node benchmarks/run.js --case proxy --json` | stub 五域名，仅 lceda.cn、pro.lceda.cn 命中 | 待填 | 未测 |

逐项检查退出码、模型实际调用轨迹和解释。只有人工运行日志时保留未测状态。若声明 MCP 兼容性，另附宿主 initialize、tools/list、实际 tools/call 与错误处理记录。脱敏后按厂商保存到 docs/results/，移除密钥、账号及私有路径。
