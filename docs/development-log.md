# 开发记录

按本地 Git 历史整理，日期为北京时间。可用 `git log --reverse --format="%as %h %an %s"` 核对。截至 0557776 共 33 个提交。下表两个端点均计入。

| 日期 | 阶段与提交 | 工作和验证 |
| --- | --- | --- |
| 2026-12-13 | 初始化与 Phase 1，af17991 至 904f69c | 初始化、立项、CLI 只读探针、代理解析和双路径 doctor。见[环境记录](environment.md) |
| 2026-12-14 | Phase 2，fcd7d23 至 4647fa3 | 探测超时参数、快照校验、批处理与 stdio MCP。历史阶段独立测试数待复核 |
| 2026-12-14 | Phase 3，60f9b3a 至 08c6c8d | MIT、熔断、局部索引、Diff 和 Skill。DSH Lead 审计记录本地和干净克隆各通过 32 项 |
| 2026-12-14 | Phase 4A，d8eb8b1 至 950b6e0 | 工程根保护、Source API、缓存隔离、三组离线基准与文档。Lead 独立复跑 38/38，三个离线案例通过 |
| 2026-12-14 | Phase 4B，302c52c 至 65c816d，封版 `v0.2.0-phase4b` | Windows 目录占用时校验备份并原地恢复，覆盖复制失败恢复和 EIO 拒绝。增加真机对照脚本与 Node 24 CI，归档首次 E2E、两轮对照、R3 加载超时及真实代理诊断。单测 43/43，离线基准 3/3 |
| 2026-12-14 | Phase 5A，f818835 至 e38b7ec，`v0.2.1-phase5a` | 工程外会话缓存 30 秒，每次 invoke 无条件核验 expectedProject。真机脚本增加索引计量、故障模式、关窗清理与冷却 |
| 2026-12-15 | Phase 5B，0557776 与本次归档 | live.js 改用 Node 侧轮询探针并显式设置 invoke 超时。Antigravity 在隔离副本完成[五轮交替与故障实测](results/phase4-e2e.md)，子进程 14 → 4，耗时中位数降 72.34%，字节中位数降 97.33%，Token 待验。熔断期间新增写 0，回滚 7/7 文件一致。归档自检单测 52/52，离线基准 3/3 |
| 2026-12-15 | Step 5C，冻结基线 `f706f0b`（`v0.2.2-phase5b`） | 归档 [OpenAI Codex CLI 与 Google Antigravity IDE 实测](model-validation.md)。两家离线案例均为 3/3。按 Skill 验证 stdio MCP，Codex 调整审批后原生调用 6/6，Antigravity 核验 JSON-RPC 请求与错误处理。当时 DeepSeek 待测 |
| 2026-12-15 | Step 5C，第三家厂商与独立终审 | 归档 [DeepSeek Harness 44.11.5 / deepseek-flash 实测](model-validation.md#厂商-3--deepseek)。实测 HEAD `4f875a7` 与 `f706f0b` 在冻结范围内零差异。首轮沙箱阻塞未计通过，次轮离线 3/3，按 Skill 核验 stdio MCP 10 帧通过。DSH Lead 独立复跑单测 52/52 并签发终审，已按整改单替换 `HANDOFF.md` 8 处私有路径 |

GPT/Codex 负责编码、测试、脚本、数据整理和交付文档。Antigravity 负责监工、真机操作与复核。DSH Lead 负责独立审计、交接和指标口径复核。前 9 个提交使用自动化开发代理的本地 Git 身份 LCEDA Turbo Bot，后续使用 ywsxc-15。保留原始作者与时间记录。开发阶段使用 AI 不构成宿主或模型兼容性验证。

复查时运行 `node --test` 和 `npm run bench`。机型与磁盘负载会影响离线时间。真实工程和带路径的原始日志不进入仓库。
