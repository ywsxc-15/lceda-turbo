---
name: lceda-turbo
description: 使用 LCEDA Turbo 为嘉立创 EDA 专业版原理图执行模块批处理、局部查询、快照差异核验和熔断恢复指导。
---

# 嘉立创 EDA 操作规范

工具本体不调用大模型。宿主通过本指南与 stdio MCP 接入。Node.js 24 即可运行离线快照、预演、查询和基准。安装后可在仓库根目录执行 `npm run bench`，或 `node benchmarks/run.js --case normal --json`。normal 验证批处理与局部查询，fault 验证零重放和目录恢复，proxy 验证五域名诊断。只将 offline-fixture 作为离线结果汇报。

1. **预检与快照**　提醒用户手动保存云端版本快照和本地工程，确认已关闭 PCB 动态铺铜实时重建、实时 DRC。核对工程根、入口文件、会话与目标页，先执行 `lceda_snapshot` 或 `dryRun: true` 预演，保留 snapshotId。预演不检查实际连接。
2. **模块化批量事务**　按电源、主控、接口等模块分别编制清单。同一模块同一图页仅调用一次 `lceda_batch_apply_module` 实写，获授权后才传 `dryRun: false`。严禁放一个查一次。
3. **局部查询与 Diff**　仅用 `lceda_query_designators`、`lceda_query_region` 和 `lceda_diff_since_snapshot` 核验变更。禁止拉取整板全量网表。真实 .esch2 首次查询用 live: true，targetPageUuid 可指定图页，实时缓存只保留最近一页。需要未保存状态时用 `live: true` 刷新活动页，文件 Diff 只覆盖本地已保存内容。
4. **延迟保存与熔断即停**　模块末尾统一保存一次。写入超时由工具按 2、3、5 秒只读核验，禁止重放。三次失败或提前确认异常触发 OPEN 时立即停止，展示报告中的 doctor、attempts、snapshotId 和 recovery。请用户核实工程、确认无在途写入并关闭工程后人工解除，必要时按该 ID 回滚并核验 SHA-256。禁止自动重置或循环重试。

## 工程与会话

- 普通工程传 Board 目录或其唯一入口 Board/Board.eprj3。快照与回滚覆盖整个工程，包括 sch、pcb 和 panel。回滚会清除快照后新增的内容。使用固定的工程外工作目录，保留快照、锁与熔断状态文件。快照目录缺失时不能重置。
- 批处理与两项实时查询可在工具参数顶层提供字符串 sessionId。默认按入口文件或根目录匹配唯一活动会话。GUI 路径为空时明确给出 ID，核对工程 UUID 或名称，同名项目优先使用有路径的会话。
- 清单提供 projectPath、module、pageUuid、operations。place 必填 libraryUuid、name、x、y，可传 designator。modify 使用 primitiveId 和 designator。wire 使用 net 和四个坐标组成的 line，端点必须是真实引脚连接点。仅支持原理图 Source 操作。回读器件、统一保存后检查落盘与实际连通性。
- CLI batch 默认实写，预演须显式加 --dry-run。MCP 默认预演。OPEN 后用报告内 recovery 指导人工处理，禁止自动执行重置。代理诊断预算 3600 ms，慢网可用 --timeout 8000 复测。

## stdio MCP

替换脚本绝对路径，客户端工作目录固定在工程外的可写目录。

```json
{
  "mcpServers": {
    "lceda-turbo": { "command": "node", "args": ["D:/tools/lceda-turbo/src/cli.js", "mcp"] }
  }
}
```

## CLI 快速调用

在同一工作目录运行，按实际路径替换示例。

```powershell
$cli = "D:/tools/lceda-turbo/src/cli.js"
$project = "D:/eda/Board"
node $cli doctor --json
node $cli batch module.json --dry-run --json
node $cli query-designators $project "U1,C1" --live --session 42 --json
node $cli query-region $project "0,0,200,300" --page page-uuid --live --session 42 --json
node $cli diff $snapshotId --json
node $cli circuit-status $project --json
```
