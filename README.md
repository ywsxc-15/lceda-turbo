# LCEDA Turbo

#嘉立创EDA AI生态热身赛

Phase 5 · 工具生态赛道 · [MIT](LICENSE)

工具本体不调用大模型（离线独立可用，属工具生态赛道），大模型经 MCP / `SKILL.md` 宿主接入。快照、回滚、本地索引、预演和三个基准可离线执行。真实批处理和实时查询需要嘉立创 EDA 专业版，联网诊断使用系统 curl。

| 目录 | 内容 |
| --- | --- |
| src/ | CLI、stdio MCP、Source 脚本编译、索引、快照、熔断与代理诊断 |
| benchmarks/ | run.js 入口与故障、代理案例，normal.js 五轮对照，fixture.js 模拟 CLI 子进程。live.js 为独立真机脚本 |
| tests/ | node:test 单元测试、协议和端到端回归，含三项基准 |
| skills/lceda-turbo/ | [宿主操作指南](skills/lceda-turbo/SKILL.md) |
| docs/ | [环境记录](docs/environment.md)和[立项申报书](docs/proposal.md) |

## 安装步骤

1. 真机记录环境为 Windows 11、Node.js 24.15.0、嘉立创 EDA Pro 4.1.105.0339a6cd。离线只需安装 Node.js 24，使用原生 ESM 和内置模块，零第三方依赖。
2. 克隆仓库后进入仓库根目录。无需 npm install。Windows 若限制 npm.ps1，可用 npm.cmd。
3. 仅在真机操作时，确认与编辑器配套的 lceda-pro 在 PATH 中，或将环境变量 LCEDA_CLI 指向该可执行文件。工程放在仓库外，固定一个工程外可写目录运行工具。

```powershell
git clone https://github.com/ywsxc-15/lceda-turbo.git
cd lceda-turbo
node -v
node src/cli.js --help
```

## 运行命令与 3 个可运行测试案例（含各案例预期结果）

```powershell
node --test
npm run bench
node benchmarks/run.js --case normal --json
node benchmarks/run.js --case fault --json
node benchmarks/run.js --case proxy --json
```

默认 --case all。成功退出码为 0，断言失败或参数错误为非零。所有案例在临时目录执行并清理，报告标记 `environment: "offline-fixture"`。不访问真实工程、编辑器或公网。

- **C1 normal** 在 Demo60/Demo60.eprj3 与 sch/P1.json、P2.json 上，从两页共 60 个器件开始，放置 4 个、修改 2 个位号、连接 3 段导线。预期两组最终图元相同，64 个器件无重复，P2 不变，调用次数、耗时和 JSON 字节降幅达到离线断言阈值，Token 未测。
- **C2 fault** 在 Board/Board.eprj3、sch/Schematic1/P1.esch2、pcb/PCB1.epcb2 上模拟部分写入和持续超时。预期写入一次，按 2、3、5 秒只读核验三次（加速时钟），OPEN 自动诊断，拒绝再次批处理、回滚和错误 ID。正确重置后回滚三个文件，逐项校验 SHA-256。
- **C3 proxy** 在隔离环境对象注入 HTTPS_PROXY=http://127.0.0.1:1 并清空 NO_PROXY，用探测桩模拟五域名双路径。预期仅 lceda.cn 和 pro.lceda.cn 进入 affected，三种规则精确匹配，凭据不出现在结果中，耗时低于 5 秒。

## 目标验收表

[立项目标](docs/proposal.md) · [真机过程与复现步骤](docs/results/phase4-e2e.md) · [脱敏 JSON](docs/results/live-e2e.json)

| 目标 | 门槛 | 离线 fixture | 真机实测 |
| --- | --- | --- | --- |
| G1 外部 CLI / 桥接请求 | 减少 ≥70% | 14 → 3，78.57% | `lceda-pro` 子进程 14 → 6 → 4。Phase 4B（`v0.2.0-phase4b` / `65c816d`）减少 57.14%，Phase 5A 优化后，5B（`0557776`）五轮均减少 **71.43%** |
| G2 端到端耗时 | 各至少 5 次交替，中位数减少 ≥40% | 4119 → 1206 ms，70.72% | 交替 N=5，就绪后耗时中位数 **63128 → 17460 ms（72.34%）**，单轮降幅 69.91%–78.85% |
| G3 上下文与输入 Token | 各减少 ≥80% | 33782 → 3947 B，88.32%，Token 待验 | 模型可见紧凑 JSON UTF-8 字节中位数 **119895 → 3198 B（97.33%）**。首次建索引 `liveQueryMs` 中位数 5202 ms，磁盘 `indexCacheBytes` 11497 B 不计入上下文。**Token 待验** |
| G4 有界退出与恢复 | 最多三次重试，OPEN 新增写 0，恢复 100%，代理诊断 5 秒内 | C2 核验 3 次，新增写 0，3/3 文件一致。C3 五域名代理桩约 0.92 ms | 5B 实写保存返回后注入回执超时，写 `invoke` 仅 1 次。依次等待 2、3、5 秒，各绕过缓存实时只读核验一次，进入 OPEN。拒绝 `batch`、`rollback`，新增写 0。拒绝全零 `snapshotId`，人工确认正确 ID 后恢复 CLOSED。测试窗口进程退出后整目录回滚，7/7 文件 SHA-256 100% 一致。4B 真实 `curl.exe` 代理故障诊断 4.235 s < 5 s，识别 3 个受影响域名并输出规则 |

离线列来自 Windows 11、Node 24.15.0 的一次运行，路径与机器负载会影响数值。真机基线由脚本驱动，`agentToolCalls=null`。Phase 5B 每轮 Turbo 上层 CLI 命令 `agentToolCalls=4`，底层子进程 `lcedaSubprocessCalls=4`，G1 只比较底层次数。

C1 交替先后顺序跑五轮，每组从新副本开始。计时从首次预检或建索引开始，到核验完成为止，不含造数和跨组比较。每次 CLI 调用实际启动 Node 子进程，无人工延时。两组都执行 doctor、session list。Baseline 初读全板，逐条 invoke 并保存 9 次，位号和区域核验各读一次全板。Turbo 首建索引、整目录快照、单次 invoke 并保存一次，随后本地查位号、查区域和 Diff。保存包含在 invoke 内。G3 累加模型可见的紧凑 JSON UTF-8 字节，含基线预检、全量读取和操作回执，以及 Turbo 首建摘要、完整批处理报告、两次查询和 Diff。内部缓存和协议封装不计入。

## 工程快照与 Source 批处理

普通目录优先采用同名入口，否则要求唯一 .eprj3 文件。传入内层文件时，若父目录仅含这一个入口且有 sch、pcb 任一子目录或目录同名，保护范围提升为整个父目录。独立 .eprj3 文件及同后缀目录也可使用。用于回滚的整个目录应只存放本工程数据。

```powershell
$p = "D:/eda/Board"
node src/cli.js snapshot $p --json
node src/cli.js batch module.json --dry-run --json
```

module.json 示例。先替换库、器件名、页 UUID、已有图元 ID 和实际坐标。

```json
{
  "projectPath": "D:/eda/Board/Board.eprj3",
  "module": "电源去耦",
  "pageUuid": "page-uuid",
  "operations": [
    { "type": "place", "libraryUuid": "lib-uuid", "name": "100nF", "designator": "C61", "x": 100, "y": 200 },
    { "type": "modify", "primitiveId": "existing-id", "designator": "C62" },
    { "type": "wire", "net": "VCC", "line": [100, 190, 120, 190] }
  ]
}
```

CLI batch 默认实写，预演会生成经校验的快照和 module.js，跳过连接检查。实写前先保存本地与云端版本，核对会话并停止其他写入。默认仅匹配唯一 alive 且路径指向工程根或入口的会话。显式 --session 也校验非空路径。GUI 无路径时必须指定 ID，脚本优先比对入口 UUID，缺失则按工程名称核对，重名工程请使用带路径的会话。按页 UUID 或唯一页名解析工程、原理图、图页，再用 Source API 批量操作，回读器件后统一保存。

```powershell
node src/cli.js batch module.json --session 42 --json
node src/cli.js query-designators $p "C61,C62" --page page-uuid --live --session 42 --json
node src/cli.js query-region $p "80,160,160,230" --page page-uuid --live --session 42 --json
node src/cli.js diff $snapshotId --json
```

将 $snapshotId 设为报告里的 snapshotId。快照和索引位于当前工作目录的 .turbo/snapshots、.turbo/index。快照覆盖子目录和空目录，拒绝链接与特殊文件。回滚会移除快照后新增的工程内容，先校验副本，再在同一文件系统分步重命名替换并复核，替换校验失败时尝试恢复旧目录。两个重命名之间存在中断窗口。工程根旁的 .turbo.lock、.turbo.pending、.turbo.circuit.json 分别用于互斥、待核实标记和熔断记录。

`.turbo/sessions/` 默认缓存会话 ID 30 秒，命中不续期。工程目录与入口文件共用记录，自动匹配与各个显式 `--session` 分开缓存。过期或损坏时重新探测。每次批处理写入或 `--live` 提取前都核对当前工程，优先比对 UUID，缺失时按名称核对，无法区分同名工程。

缓存命中后若会话失效或断连，`--live` 清除记录并重新探测一次。写入失败不重放，熔断核验每次都绕过缓存，实时执行 `doctor` 和 `session list`。

## 熔断与人工恢复

连接预检、实时只读提取失败后依次等待 2、3、5 秒，最多重试三次。写入 invoke 只发一次，结果未知时按相同节奏核验连接和会话。仅连接恢复不能确认保存。JS 调用方可注入只读 verifyFn，回执须匹配 snapshotId、saved 和 count。默认无独立回执，三次仍未知或确认异常即进入 OPEN。

OPEN 在工程旁写入 `.turbo.circuit.json`，自动运行一次网络 doctor，CLI 标准错误和 MCP 错误包含 attempts、doctor、snapshotId、recovery。后续批处理和回滚均被拦截，仍可查询、比对。**先停止操作并核实工程，确认没有在途写入、关闭工程后才可人工解除。** 用报告中相同的快照 ID 解除熔断与匹配的 pending 标记。如需恢复，立即执行回滚并核实云端版本。快照目录缺失时拒绝重置。重置不会自动回滚，MCP 未开放重置。

```powershell
node src/cli.js circuit-status $p --json
node src/cli.js circuit-reset $p --confirm $snapshotId --json
node src/cli.js rollback $snapshotId --json
```

## stdio MCP 服务

将客户端命令设为 node，参数为 src/cli.js 的绝对路径和 mcp，工作目录固定在工程外且可写。也可运行 `node src/cli.js mcp`。标准输入输出每行一个 JSON-RPC 2.0 消息，支持 initialize、notifications/initialized、ping、tools/list 和 tools/call。仅向可信客户端开放，回滚和真实批处理会修改本地工程。

| 工具 | arguments |
| --- | --- |
| lceda_doctor | 可选 timeoutMs |
| lceda_snapshot | projectPath |
| lceda_rollback | snapshotId |
| lceda_batch_apply_module | 可选 sessionId，manifest 为上面的清单对象，dryRun 默认 true，明确传 false 才写入 |
| lceda_query_designators | projectPath、designators 非空字符串数组、可选 live、sessionId、targetPageUuid |
| lceda_query_region | projectPath、region 含 minX、minY、maxX、maxY 和可选 pageUuid，另可传 live、sessionId、targetPageUuid |
| lceda_diff_since_snapshot | snapshotId，比较本地文件和可解析图元 |

工具结果以 content 中的 JSON 文本返回。业务错误带 isError，协议和参数错误返回 JSON-RPC error。CLI 的 --json 可省略，运行错误写入标准错误。

## 代理诊断

```powershell
node src/cli.js doctor --json
node src/cli.js doctor --timeout 8000 --json
```

默认共享探测预算 3600 ms，启动开销另计。异常或无法判断时退出码为 1，参数错误为 2。慢网可用 8000 ms 复测。

- 按 NO_PROXY、HTTPS_PROXY、ALL_PROXY、HTTP_PROXY、Windows 当前用户手动代理及例外解析路径。支持常见域名和 *.域名 例外。未执行 PAC 或自动发现脚本，显式 PAC 在没有环境代理覆盖时报告未知。直连仅绕过应用层代理，不能排除透明代理或 TUN 影响。
- 同时对五个域名发出 HTTPS HEAD 请求，保留证书校验，不跟随重定向。2xx 和 3xx 视为可达。直连成功且代理失败，或代理耗时至少为直连两倍且多出至少 300 毫秒时，生成建议。单次波动不能证明存在拦截，请重复测量。
- 将 Mihomo 片段放入 rules 列表，排在宽泛匹配规则前。Windows 片段用分号追加到代理例外，环境变量代理需用逗号追加到 NO_PROXY。工具不会修改设置。若代理由组织管理，请遵守其网络策略。

## 完成情况与已知限制

- Phase 4A 已覆盖整目录保护、原理图 Source 放置、改位号、导线、局部查询与熔断恢复。未实现 PCB 写入。导线坐标须为真实引脚连接点，需另行检查电气连通和 DRC。
- 离线仅尝试解析不超过 2 MiB 的 .json 和 .eprj3 图元 JSON。真实 .esch2 记录流需 --live 首建缓存，指定页时会切换图页。实时缓存仅保留最近一页，磁盘变化后需重建。文件 Diff 仅比较已落盘内容，缺少可解析图元时 structured 为 null。
- Source 保存成功不保证异步落盘已经完成。请核实落盘后再做 Diff 或关闭工程。快照仅保护本地文件，无法撤销云端操作。
- **rollback 前关闭对应编辑器窗口并等待进程退出**。仅 session abort 不够。核对测试会话后可用 `lceda-pro session close --session <id> --destroy`。Windows 目录 rename 遇 EPERM、EBUSY、EACCES 会先备份校验，再原地同步，失败尝试从 previous 恢复。原地操作非原子，仍有中断风险。
- Phase 5B（`0557776`）用 Node 侧轮询探针等待工程就绪，逐轮关窗清理并冷却，已完成五轮交替对照和真机故障回滚。冷加载耗时随环境变化，不计入 G2。真机脚本仅限授权隔离副本，默认测试和 CI 均不运行。
- Token 待验。仓库零第三方依赖，未内置大模型分词器。后续跨厂商模型验证或固定模型与分词器后单独核验，不能用字节降幅替代 Token 降幅。

## 交付记录

[开发日志与 AI 分工](docs/development-log.md) · [Phase 5 模型验证记录（已验 OpenAI / Google / DeepSeek 三厂商）](docs/model-validation.md) · [视频分镜（尚未发布）](docs/video-script.md) · [变更记录](CHANGELOG.md)。仓库仅提供合成夹具和脱敏实测摘要，不分发真实工程。
