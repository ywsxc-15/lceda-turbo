---
name: lceda-turbo
description: 使用 LCEDA Turbo 为嘉立创 EDA 专业版原理图执行模块批处理、局部查询、快照差异核验和熔断恢复指导。
---

# 嘉立创 EDA 操作规范

1. **预检与快照**　提醒用户手动保存云端版本快照和本地工程，确认已关闭 PCB 动态铺铜实时重建、实时 DRC。核对工程路径、会话与活动页，先执行 `lceda_snapshot` 或 `dryRun: true` 预演，保留 snapshotId。预演不检查实际连接。
2. **模块化批量事务**　按电源、主控、接口等模块分别编制清单。同一模块同一图页仅调用一次 `lceda_batch_apply_module` 实写，获授权后才传 `dryRun: false`。严禁放一个查一次。
3. **局部查询与 Diff**　仅用 `lceda_query_designators`、`lceda_query_region` 和 `lceda_diff_since_snapshot` 核验变更。禁止拉取整板全量网表。需要未保存状态时用 `live: true` 刷新活动页，文件 Diff 只覆盖本地已保存内容。
4. **延迟保存与熔断即停**　模块末尾统一保存一次。写入超时由工具按 2、3、5 秒只读核验，禁止重放。三次失败或提前确认异常触发 OPEN 时立即停止，展示报告中的 doctor、attempts、snapshotId 和 recovery。请用户核实工程、确认无在途写入并关闭工程后人工解除，必要时按该 ID 回滚并核验 SHA-256。禁止自动重置或循环重试。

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
$project = "D:/eda/demo.eprj3"
node $cli doctor --json
node $cli batch module.json --dry-run --json
node $cli query-designators $project "U1,C1" --live --json
node $cli query-region $project "0,0,200,300" --page page-uuid --json
node $cli diff <snapshotId> --json
node $cli circuit-status $project --json
```
