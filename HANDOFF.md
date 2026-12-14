# LCEDA Turbo 交接文档（HANDOFF）

更新时间：2026-12-14 22:51（UTC+8）
仓库：`https://github.com/ywsxc-15/lceda-turbo`
本地路径：`C:\Users\15248\Documents\Codex\2026-12-13\eda-eda-ai-lceda-turbo-ai\outputs\lceda-turbo`
当前标签：`v0.2.0-phase4b`（指向 Phase 4B 代码基线 `65c816d`）；上一节点 `v0.1.0-phase4a`
当前 HEAD：本 HANDOFF 文档提交（在 `65c816d` 之上，仅文档变更；`5edf628` 是其首个文档提交，以 `git log` 为准）；Phase 4B 基线 28 commits、42 文件；含本文件后共 29 commits、43 个跟踪文件，工作区干净。
许可证：MIT；公开仓库；赛事：嘉立创EDA AI驱动硬件开发工具生态热身赛 · 工具生态赛道。

> **用户最新指令（2026-12-14 22:05）：Phase 4B 做完即停止工作，不进入 Phase 5。**
> 该指令已执行：Phase 4B 已封版推送；`docs/model-validation.md` 保持“未测”模板；没有继续多模型验证、录视频或正式提交。

---

## 一、已完成的工作（修改了哪些文件、实现了什么）

### 1.1 阶段与提交概览

| 阶段 | Commit 范围 | 内容 |
| --- | --- | --- |
| Phase 0–1 | `af17991`–`904f69c` | 初始化、立项书、CLI 只读探针、代理诊断与 `doctor` |
| Phase 2 | `fcd7d23`–`4647fa3` | `.eprj3` 快照/回滚、批处理、stdio MCP、CLI 入口 |
| Phase 3 | `60f9b3a`–`08c6c8d` | MIT、局部索引/Diff、2/3/5 秒退避熔断、Skill |
| Phase 4A | `d8eb8b1`–`950b6e0` | 真实工程根解耦、Source API 迁移、离线 3 案例、README 重构 |
| Phase 4B | `302c52c`–`65c816d` | EPERM 原地回滚兜底、真机脚本/证据、开发日志/模板/CI/CHANGELOG |

完整文件清单见 `git ls-files`；核心改动如下。

### 1.2 核心代码文件

- **`src/snapshot.js`**（Phase 2/4A/4B）
  - `projectInfo()` 兼容真实 EDA 工程布局：`项目目录/项目名.eprj3 + sch/ + pcb/`。支持传项目目录、内层 `.eprj3`、单文件 `.eprj3`、同名 `.eprj3` 目录；识别 `.eprj3` JSON 的 `"format":"folder"`；会话入口用 `entryFile`，保护根用 `rootPath`。
  - `createSnapshot` / `verifySnapshot` / `rollbackSnapshot` / `diff_since_snapshot` 覆盖整个工程根（`sch/*.esch2`、`pcb/*.epcb2` 等）。
  - 锁与状态文件放在 `rootPath + '.turbo.lock' / '.turbo.pending' / '.turbo.circuit.json'`（目录工程的兄弟路径，不进入快照）。
  - 新增 Windows 顶层目录被占用（`EPERM`/`EBUSY`/`EACCES`）时的回滚 fallback：先完整备份并校验，再目录内原地同步，失败尝试从 `previous` 恢复；原地操作非原子。
  - 回滚前检查工程锁、pending、相邻 `.lock`；`guardWrites` 重置时校验快照目录存在。
- **`src/batch.js`**（Phase 2/4A）
  - `apply()` 使用 4.1.105 官方 CLI 推荐的 Source API：`sch_SourcePrimitiveComponent.add/update/get`、`sch_SourcePrimitiveWire.add`；不再使用画布 `create`，不使用不存在的 `sch_Document.waitForAllDocsConsistent`。
  - 解析 `projectId`、`schematicName`、`pageName`；写后对新增/修改器件最多 3 次回读；`save()` 前 `openDocument(page.uuid)` + `waitForDocumentReady`。
  - `sessionFor()` 支持默认路径匹配和显式 `sessionId`；GUI 无路径会话可用 `--session`；校验工程名（`friendlyName`/`name`/团队前缀后缀）；`extract()`/`apply()` 核验工程。
  - `manifestSchema` 的 `place` 需 `libraryUuid`、`name`、`x`、`y`（可选 `designator`/`uuid`）；`modify` 改位号；`wire` 传线段与网络。
- **`src/index.js`**（Phase 3/4A）
  - 局部索引、位号查询、区域查询（含穿越/边界导线）、快照结构化 Diff。
  - `extract()` 用 `getAll('part', false)` 过滤非器件；`footprint` 对象转字符串；支持 `targetPageUuid`（`openDocument + waitForDocumentReady`）。
  - 离线仅解析 ≤2 MiB 的 `.json`/`.eprj3`；真实 `.esch2` 记录流不解析，需要 `--live` 首建缓存。
  - `options.data` 写独立 `.data.json`，不污染离线磁盘索引。
- **`src/breaker.js`**（Phase 3/4A）
  - `[2000, 3000, 5000]` 毫秒退避；只读最多重试 3 次；写只发 1 次，后续只做只读核验；熔断 OPEN 后拦截写入/回滚；自动 doctor；错误 snapshotId 拒绝；报告含 `snapshotDir`、实际 `recovery` 路径、快照缺失时拒绝重置。
- **`src/cli.js` / `src/mcp.js`**（Phase 2/3/4A）
  - CLI 支持 `--session <id>`、`query-designators --page <uuid>`、`query-region --page`、`batch --dry-run`、`snapshot/rollback/diff/circuit-*`、`mcp`。
  - MCP 7 工具：`lceda_doctor`、`lceda_snapshot`、`lceda_rollback`、`lceda_batch_apply_module`、`lceda_query_designators`、`lceda_query_region`、`lceda_diff_since_snapshot`；换行分隔 JSON-RPC 2.0，含 `sessionId`、`targetPageUuid` 可选参数。
- **`src/doctor.js` / `src/proxy.js`**（Phase 1/4A）
  - 五域名双路径代理诊断（`lceda.cn`、`pro.lceda.cn`、`oshwhub.com`、`szlcsc.com`、`passport.jlc.com`）；默认预算调整到 3600ms；支持 `--timeout 8000` 复测；输出 Mihomo/Windows/NO_PROXY 规则；不修改系统设置。
- **`src/probe.js`**：官方 CLI 只读环境探针。

### 1.3 测试、基准与文档

- **`tests/`**：43 项 `node:test`（覆盖快照/回滚、真实布局、EPERM/EBUSY/EACCES、breaker、index、MCP、CLI、proxy/doctor、benchmarks）。新增 `tests/benchmarks.test.js` 与 5 项 EPERM 相关测试。
- **`benchmarks/`**：
  - `run.js`（`npm run bench`，`--case all|normal|fault|proxy`，离线、不访问 EDA/公网）；
  - `normal.js`（60 器件 5 轮交替，G1/G2/G3 离线断言）；
  - `fixture.js`（模拟 CLI 子进程）；
  - `live.js` + `count-live.mjs`（独立真机 9 项操作对照脚本，项目特定，需授权隔离副本；默认不参与离线测试/CI）。
- **`docs/results/`**：`phase4-e2e.md`、`live-e2e.json`、`raw/` 三份脱敏 JSON（第一轮 E2E、2 轮基准、真实代理故障）。原始带本机路径的终端日志未入库，脱敏数据已归档。
- **`docs/`**：`environment.md`、`proposal.md`（立项书+G4 目标+三案例）、`development-log.md`、`model-validation.md`（Phase 5 未测模板）、`video-script.md`（7 分钟分镜草案，未录制）。
- **根目录/CI**：`README.md`（安装、3 案例预期结果、目标验收表离线/真机分栏、MCP/快照/限制）、`CHANGELOG.md`、`LICENSE`、`.github/workflows/test.yml`（Windows + Node 24，离线 `node --test` + `npm run bench`）、`skills/lceda-turbo/SKILL.md`。

### 1.4 真机已完成的事实（详细见 `docs/results/phase4-e2e.md`）

- 隔离副本：`16P1D_EDA_complete`（3 页 ESP32/DC/RELAY，114 器件/116 导线；原工程 `F:\文档\LCEDA-Pro\projects\16P1D_EDA_complete` 未修改）。
- 第一轮：整目录快照 7 文件 `verified`；DC 页 `--live` 查询 C7/C8 `7820→425B`（0.9456）；缓存区域 `0.6482`；Source batch 放 C901/C902 + 2 段线 `saved:true`；modify C902→C903；diff 命中 `dc.esch2` 与 `.eprj3`；关闭测试进程后整目录 rollback 7/7 `verified`、diff 为空。
- 真实代理注入：`WALL_MS=4235`（<5000），`elapsedMs=3838`，`timeoutMs=3600`，`affected=[lceda.cn, szlcsc.com, passport.jlc.com]`，三套规则匹配、无凭据泄露。
- 真机交替基准：只完成 R1/R2（N=2）；R3 因 `Project load timeout`（连续开 Electron 窗口资源耗尽）中止；R4/R5 未执行。

---

## 二、核心架构与约束（绝对不能违背）

1. **技术栈**：Node.js 24 原生 ESM、零第三方依赖、`node:test`/`node:assert/strict`。不得引入 npm 依赖或构建步骤。
2. **赛道与模型边界**：工具本体不调用大模型，离线独立可用，属**工具生态赛道**；模型仅通过 MCP/`SKILL.md` 宿主接入。不要把它改成 AI Agent 赛道或让核心依赖 LLM。
3. **真实 EDA 写路径**：
   - 必须走 Source API（`sch_SourcePrimitiveComponent.add/update/get`、`sch_SourcePrimitiveWire.add`），**禁止**用画布 `sch_PrimitiveComponent.create`/`sch_PrimitiveWire.create` 作为 CLI 写盘方案（官方标注 `notRecommendedFor: cli`，有 300s 挂起前科）。
   - **不存在** `eda.sch_Document.waitForAllDocsConsistent()`；`SCH_Document.save()` 保存当前激活原理图；写后先回读、保存前 `openDocument` + `waitForDocumentReady`。
   - Source API 写入异步生效（约 1s）；`save()` 在 headless 可能返回 true 但未真正落盘；保存后仍应核对本地文件/哈希。
   - 4.1.105 环境：Node 24、`lceda-pro 4.1.105.0339a6cd`、Windows 11。
4. **工程布局/保护范围**：
   - 真实工程不是单文件，而是 `项目目录/项目名.eprj3 + sch/ + pcb/`；会话 `open --path`/`session list` 的 `path` 指向内层 `.eprj3`。
   - 快照/回滚/Diff 必须覆盖整个工程根（含 `.esch2`），不能只保护内层索引文件。
   - 锁/待核实/熔断状态文件必须在保护根之外（`rootPath + '.turbo.*'` 兄弟路径）；不得进入快照。
   - 不接受符号链接/特殊文件；不修改用户原工程；测试只用隔离副本。
5. **回滚安全**：回滚前必须停止写入、关闭对应编辑器窗口并等待进程退出；`session abort` 不够；优先 `session close --session <id> --destroy`，确认会话列表/进程退出后再 rollback。Windows 目录 rename 可能 EPERM，fallback 是“备份后目录内原地同步”，非原子；失败会从 `previous` 恢复，但断电/再次失败仍可能留下部分文件。
6. **G4 熔断语义**：初次失败后固定等待 `[2000,3000,5000]` 最多 3 次只读核验；写 invoke 只发 1 次，禁止重放变更；OPEN 后新增写请求必须为 0，后续 batch/rollback 被拦截；自动 doctor；错误 snapshotId 不得重置；人工 `circuit-reset --confirm <snapshotId>` 后才可解除/回滚。
7. **指标诚实口径（已写入 README，不得改回夸大）**：
   - **G1 真机**：底层 `lceda-pro` 子进程 `14 → 6`，降幅 **57.14%，未达 ≥70%**；baseline `agentToolCalls` 未测（旧脚本误把子进程数当 Agent 工具数）；不得用 69.23% 或离线 78.57% 冒充真机 G1。
   - **G2 真机**：只有 R1（70.0%）、R2（54.4%），**N=2，仅供参考**；不得写成 5 轮中位数。R3 为资源耗尽导致的 Project load timeout。
   - **G3**：真机模型可见字节 R1 `119893→3210`、R2 `119894→3210`（约 97.32%）；**Token 待验**；首轮 live 建索引约 12.7s（参考），缓存体积未单测；diff 的 `8104935B / 0.9999` 是文件字节差异，**不得计入 G3**。
   - **G4**：真机只验证正常写入、整目录回滚（7/7）与真实代理（4.235s）；真机超时重试/熔断/错误 ID 重置待测（离线 C2 覆盖）；代理 affected 集合随网络环境变化，不固定。
   - 离线 `environment: "offline-fixture"` 与真机 `live-eda` 必须分栏；合成数据不得冒充真机。
8. **验证与提交**：
   - 当前任务只允许离线测试/读写；不得在无人授权时对真实 EDA 工程写入。
   - 不重写历史、不 force-push；提交作者使用 `ywsxc-15`；当前 tags `v0.1.0-phase4a`、`v0.2.0-phase4b` 供回退。
   - 真实工程数据/BOM/带路径原始日志/凭据不得入库；脱敏证据只放 `docs/results/`，`benchmarks/results/`、`*.log` 被忽略。
   - 不得虚构功能、数据或在未测时宣称“已达成”。
9. **用户当前指令**：Phase 4B 已停止；**不要自行进入 Phase 5**（多模型验证、视频录制/发布、正式提交等），除非用户明确要求继续。

---

## 三、未解决的问题 / 报错 / 当前卡点

### 3.1 真机基线与性能未完成

- **5 轮基准只完成 2 轮**：R3 基线 `Project load timeout`；原因：连续快速打开多个 Electron 窗口导致资源耗尽。已清理会话/临时目录；R4/R5 未跑。
- **G1 真机未达 70%**：真实为 14→6（57.14%）。当前 batch 与 live query 每次各执行 doctor+session+invoke（3 次底层调用），有优化空间：复用会话/连接预检或 MCP 会话内复用；尚未实现。
- **G2 样本不足**：N=2，且两次差异大（70.0% / 54.4%）；需要稳定环境、逐轮清理后补测。
- **G3 Token 未测**：尚未用同一模型/分词器测 Token；首轮 live 建索引耗时约 12.7s 只是 task-360 写后查询参考值；缓存体积未测。
- **真机故障路径未测**：真实超时重试 2/3/5s、熔断 OPEN、错误 snapshotId 重置、真机写超时后的只读核验，均未在真实 EDA 上执行；目前由离线 C2 模拟覆盖。
- **真机写入的完整性**：只验证了 C901/C902 放置、两段线、C902→C903 与文字回读；属性、网络连通性、非目标模块一致性未逐项核验；DRC/动态铺铜是人工检查项。
- **`benchmarks/live.js` 新脚本尚未真机运行**：它是根据 5 轮脚本整理的独立复跑脚本（支持 `--copy`、`--rounds`、`--load-ms`、会话清理），尚未在真实 EDA 上执行；`benchmarks/live.js` 写死 `16P1D_EDA_complete` 的页面 UUID/原理图名/目标位号，换工程需改。
- **GitHub Actions 尚未远程运行**：`.github/workflows/test.yml` 只做了本地静态检查；需 push 后由 GitHub 实际跑一次确认。
- **`docs/results/` 与 `handoff` 的关系**：仓库内已放脱敏 raw JSON（`docs/results/raw/`）；原始终端日志含本机路径、未入库，仅 Lead 工作区 `F:\文档\deepseek-harness\default-workspace\handoff\` 有归档。不要尝试把带路径日志直接提交。
- **旧测试 PID 2432**：Phase 4B 收尾时 Antigravity 已清理临时目录/会话；残留测试进程 2432 由 DSH Lead 手动结束；用户窗口 PID 23488 保持正常。

### 3.2 真实 EDA/代码边界（已知限制，不是本轮待修 bug）

- 离线索引不解析真实 `.esch2`/`.epcb2` 记录流；真实工程必须先 `--live` 建缓存，离线只对 JSON fixture/已有有效缓存有效；真实结构化 Diff 为 `null`，仅文件级 Diff。
- `getState_Net()` 在导线/器件上可能不完整或过期；README 已说明 nets 可能为空/不完整。
- `wire` 坐标必须是真实引脚连接点；工具不自动计算引脚几何；不保证电气连通/DRC。
- Source API 只支持原理图，不支持 PCB 写入；`save()` 的云端同步不在工具保护范围。
- Windows 原地回滚 fallback 非原子；若原地同步再次失败，虽有备份恢复，仍存在中断窗口。
- `docs/results/phase4-e2e.md` 的 2 轮数据来自历史日志整理，不是新脚本复跑结果；`live.js` 与历史 5 轮脚本的统计口径可能略有差异（新版按实际子进程计数、增加 `liveQueryMs`），需实跑确认。

### 3.3 合规/最终提交仍缺（Phase 5 暂停，未做）

- **演示视频未录制/未发布**：`docs/video-script.md` 只有 7 分钟分镜草案；README 无视频链接；视频简介尚无 `#嘉立创EDA AI生态热身赛`。
- **模型验证未测**：`docs/model-validation.md` 为模板；工具本体不接模型，工具生态赛道不强制，但若演示经 Agent/模型调用，仍需至少 1 家厂商的精确模型/版本/命令/预期/实际/脱敏日志；当前没有任何已测厂商记录。
- **正式提交/资格确认未做**：无法从仓库核实立项是否通过、报名赛道=工具生态、嘉立创账号=owner、是否唯一项目；尚未在赛事页正式提交；评审期（至 2027-03-08）需保持仓库/视频可访问。
- **G1/G2/G3/G4 真机仍有“未达/待测”**：README 已如实标注；若最终提交仍保持现状，需要在视频/说明中诚实披露。
- **视频/模型/正式提交** 不在“Phase 4B 已完成”范围内；按用户指示，Phase 4B 后停止。

---

## 四、下一步行动清单（新会话接手后第一件要做的事）

### 4.1 新会话第一件事（只读确认，不修改）

1. 读取本 `HANDOFF.md`、`README.md`、`docs/results/phase4-e2e.md`、`docs/results/live-e2e.json`、`src/batch.js`、`src/snapshot.js`、`src/index.js`、`tests/snapshot.test.js`、`benchmarks/live.js`。
2. 检查：`git status -sb`（应干净）、`git log -n 3`、`git tag --sort=-creatordate`；确认 tag `v0.2.0-phase4b` 指向 `65c816d`（Phase 4B 代码基线），当前 HEAD 为本 HANDOFF 文档提交或其后的文档提交。
3. 运行 `node --test`（应 43/43）与 `node benchmarks/run.js --json`（应三项通过），不要访问真实 EDA/改原工程。
4. 向用户确认已读取 HANDOFF 和代码，复述当前状态、核心约束与未解决项；**不要自行推进 Phase 5，不要修改文件，除非用户明确要求**。

### 4.2 如果用户要求继续（按优先级）

1. **先确认用户决定**：是否继续 Phase 5？若用户说“继续”，再按下面顺序；否则停止。
2. **补真机 5 轮（可选、先征得用户同意）**：使用 `benchmarks/live.js` 在授权隔离副本上逐轮运行、每轮关闭会话并清理进程；不要把 R1/R2 写成 5 轮；核查 G1 14→6 仍不足 70%，记录真实变化；若仍失败，保持“未完成”诚实标注，不伪造。
3. **补 G3 Token/首轮成本**：同一模型+分词器、同一组命令，记录 Token 与缓存体积/索引耗时；与字节列分栏。
4. **补真机故障路径**：在隔离副本上验证超时重试 2/3/5s、OPEN 禁止写、错误 ID 拒绝、人工 reset 后回滚；使用安全注入，确认编辑器进程已退出后再 rollback。
5. **录视频**：按 `docs/video-script.md`，展示真实输入/操作/异常/完成情况；发布时简介含现行话题 `#嘉立创EDA AI生态热身赛`；README 补链接。
6. **模型验证（若演示/宣称使用模型）**：至少 1 家厂商实测，填 `docs/model-validation.md`；保存脱敏日志到 `docs/results/`；只写实测通过厂商，不虚构。
7. **提交前**：确认立项/赛道/账号/单项目；干净 clone 跑 `node --test` + `npm run bench`；确认仓库/视频公开可访问至 2027-03-08；在 2027-02-12 前完成赛事页正式提交并留存回执；必要时打最终 tag（如 `v1.0.0`）。
8. **合规红线**：视频话题/README 话题、3 个可运行案例+预期结果、目标验收表、真实/离线分栏、脱敏、无原工程/凭据入库、不重写历史、不虚假宣传。

### 4.3 不要做的事

- 不要在未隔离副本上执行真实 EDA 写入；不要直接改 `F:\文档\LCEDA-Pro\projects\16P1D_EDA_complete`。
- 不要使用画布 `sch_PrimitiveComponent.create`/`sch_PrimitiveWire.create` 作为 CLI 写盘路径。
- 不要调用/假设 `sch_Document.waitForAllDocsConsistent`。
- 不要让锁/待核实/熔断文件进入快照；不要只快照内层 `.eprj3`。
- 不要在编辑器窗口未退出时直接 rollback；不要依赖 `session abort` 关闭窗口。
- 不要把离线 78.57% 或误标 69.23% 写成真实 G1；不要把 N=2 写成 5 轮；不要把 8.1MB/0.9999 当 G3。
- 不要在未确认前进入 Phase 5、录视频、发布或正式提交（当前用户指令是 Phase 4B 后停止）。

---

## 五、关键路径、命令与证据索引

### 5.1 路径

- 项目：`C:\Users\15248\Documents\Codex\2026-12-13\eda-eda-ai-lceda-turbo-ai\outputs\lceda-turbo`
- 原工程（不要动）：`F:\文档\LCEDA-Pro\projects\16P1D_EDA_complete`
- Lead 审计/交接工作区：`F:\文档\deepseek-harness\default-workspace`
  - `audit/compliance-audit.md`（合规审计）
  - `audit/phase3-code-audit.md`（独立代码审计）
  - `lead_to_agy.md`（协同/口径记录）
  - `handoff/`（真机原始日志与 GPT 报告；含本机路径，不要直接入库）
- 证据：`docs/results/phase4-e2e.md`、`docs/results/live-e2e.json`、`docs/results/raw/*-sanitized.json`

### 5.2 必跑命令

```powershell
cd 'C:\Users\15248\Documents\Codex\2026-12-13\eda-eda-ai-lceda-turbo-ai\outputs\lceda-turbo'
node --test
node benchmarks/run.js --json
git status -sb
git log -n 5 --oneline
```

真机脚本（仅在用户授权、隔离副本、`lceda-pro` 运行中时）：

```powershell
node benchmarks/live.js --copy 'D:/lab/isolated/16P1D_EDA_complete' --rounds 2 --load-ms 120000
```

（会真实写入临时副本；不要把 `--copy` 指向原工程；结束后确认编辑器和临时目录已清理。）

### 5.3 关键事实速查

- 43/43 tests；离线 bench 3/3；真机 E2E 1 次；真机基准 2/5 轮；真实代理 4.235s。
- 原工程 16P1D_EDA_complete 文件 mtime 保持 2026-12-08 / 2026-12-04；测试只用临时副本。
- 当前 `docs/model-validation.md` 未测；`docs/video-script.md` 未录制；正式提交未做。
- Phase 4B 代码基线 = `65c816d`（tag `v0.2.0-phase4b`，28 commits、42 文件）；当前 HEAD 包含 HANDOFF 文档提交（仅文档改动）。

---

## 六、协作分工与停工状态

- **GPT/Codex**：编码、测试、脚本、数据整理、文档起草（Phase 4B 由 Lead 直接派发并在 22:08 完成）。
- **Antigravity（反重力）**：真机 EDA 隔离副本操作、证据采集、审计与 GitHub 提交/推送/tag；Phase 4B 完成并已停工。
- **DSH Lead（当前会话）**：独立审计（合规/代码）、指标口径复核、独立复跑、交接文档；Phase 4B 后按用户要求停止。
- **已停止**：Phase 5、多模型验证、视频录制/发布、正式提交均未开始；不再派发新的 GPT 任务，不再启动自动巡检/定时器。

> 本 HANDOFF.md 写入后，当前会话将启动一个新会话来读取本文件与相关代码；新会话只需确认理解，不需要继续推进 Phase 5。
