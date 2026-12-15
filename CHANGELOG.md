# 变更记录

## 未发布 · Phase 5

- Step 5C 完成 [OpenAI、Google、DeepSeek 三厂商验证](docs/model-validation.md)。三家在同一代码基线 `f706f0b` 上均通过离线三案例和 `SKILL.md` 配合 stdio MCP 的验证。Token 待验。
- 按 DSH Lead 终审整改单脱敏历史交接文档 `HANDOFF.md` 中的 8 处本机路径。

- 在工程外 `.turbo/sessions/` 缓存会话 ID 30 秒，每次 `invoke` 无条件核验 `expectedProject`。
- `benchmarks/live.js` 使用 Node 侧轮询探针和显式 invoke 超时，增加逐轮清理冷却、实时索引计量与保存后回执超时注入。
- 归档 `0557776` 的[五轮真机对照与故障实测](docs/results/phase4-e2e.md)。子进程每轮 14 → 4，耗时中位数降 72.34%，JSON 字节中位数降 97.33%，Token 待验。OPEN 期间新增写 0，整目录回滚 7/7 文件 SHA-256 一致。

## Phase 4B · 65c816d (v0.2.0-phase4b)

- Windows 顶层目录重命名因 EPERM、EBUSY、EACCES 失败时，先校验备份再原地恢复。同步失败尝试回退并复核，非原子。操作前关闭测试编辑器并等待进程退出。
- 增加回滚故障注入测试、Node 24 离线 CI 和独立的真机对照脚本。
- 整理[两轮真机结果](docs/results/phase4-e2e.md)，区分子进程、上层命令、JSON 字节与 Token。保留未达与待验项。

## Phase 4A · 950b6e0

- 保护文件夹工程根目录，迁移原理图批处理至 Source API，核验会话与图页。
- 隔离实时缓存，提供 normal、fault、proxy 离线案例。
