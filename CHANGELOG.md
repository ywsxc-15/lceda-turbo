# 变更记录

## 未发布 · Phase 4B

- Windows 顶层目录重命名因 EPERM、EBUSY、EACCES 失败时，先校验备份再原地恢复。同步失败尝试回退并复核，非原子。操作前关闭测试编辑器并等待进程退出。
- 增加回滚故障注入测试、Node 24 离线 CI 和独立的真机对照脚本。
- 整理[两轮真机结果](docs/results/phase4-e2e.md)，区分子进程、上层命令、JSON 字节与 Token。保留未达与待验项。

## Phase 4A · 950b6e0

- 保护文件夹工程根目录，迁移原理图批处理至 Source API，核验会话与图页。
- 隔离实时缓存，提供 normal、fault、proxy 离线案例。
