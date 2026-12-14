# LCEDA Turbo

#嘉立创EDA AI生态热身赛

工具生态赛道参赛项目。为 AI Agent 提供嘉立创 EDA 专业版批量操作、局部查询、故障恢复和代理诊断能力。采用 [MIT 许可证](LICENSE)。

Phase 3（0.1.0）提供局部索引、快照 Diff、限次退避与写入熔断、7 个 stdio MCP 工具及 [Agent 操作指南](skills/lceda-turbo/SKILL.md)。已用临时工程和模拟会话验证，真实编辑器提取、写入与性能指标待验。使用 Node.js 24 原生 ES 模块和内置测试运行器，零第三方依赖。

| 目录 | 用途 |
| --- | --- |
| src/ | CLI 与 stdio MCP 入口，共用 EDA 适配器与业务逻辑 |
| skills/lceda-turbo/ | Agent 调用指南 |
| tests/ | 单元测试与集成测试 |
| benchmarks/ | 真实工程验收脚本，本机结果放入忽略目录 results/ |
| docs/ | 环境记录、立项申报书及验收口径 |

请将工程副本、快照和运行日志保存在版本库外或受忽略的 .turbo/ 目录中。

[环境记录与探针复测](docs/environment.md)

[立项申报书](docs/proposal.md)

## 代理诊断

使用 Node.js 24 和系统 curl（本机 curl.exe 8.23.0）。在仓库根目录运行以下命令，无需安装 npm 依赖。

```powershell
node src/cli.js doctor
node src/cli.js doctor --timeout 8000 --json
node --test
```

默认共享探测预算为 4250 毫秒，JSON 的 timeoutMs 记录本次预算。--timeout 接受 1 至 2147483497 的正整数，进程启动等开销另计。出现双路径异常时，可用 --timeout 8000 复测并检查透明代理/TUN。

如需命令行短名，可在仓库根目录运行 `npm link`，然后使用 `lceda-turbo doctor`。退出码 0 表示正常，1 表示发现异常或无法判断，2 表示参数错误。JSON 中 results 包含域名、路径来源、两次探测的 HTTP 状态、CONNECT 状态、毫秒数及错误。affected 仅列出建议绕过的域名。

- 按 NO_PROXY、HTTPS_PROXY、ALL_PROXY、HTTP_PROXY、Windows 当前用户手动代理及例外解析路径。支持常见域名和 *.域名 例外。未执行 PAC 或自动发现脚本，显式 PAC 在没有环境代理覆盖时报告未知。直连仅绕过应用层代理，不能排除透明代理或 TUN 影响。
- 同时对五个域名发出 HTTPS HEAD 请求，保留证书校验，不跟随重定向。2xx 和 3xx 视为可达。直连成功且代理失败，或代理耗时至少为直连两倍且多出至少 300 毫秒时，生成建议。单次波动不能证明存在拦截，请重复测量。
- 将 Mihomo 片段放入 rules 列表，排在宽泛匹配规则前。Windows 片段用分号追加到代理例外，环境变量代理需用逗号追加到 NO_PROXY。工具不会修改设置。若代理由组织管理，请遵守其网络策略。
- 本机复测中，注入仅对测试进程生效的 HTTPS_PROXY=http://127.0.0.1:1 并清空 NO_PROXY 后，五个代理请求均失败。单次总耗时 4751 毫秒，oshwhub.com、szlcsc.com、passport.jlc.com 直连成功，另两个域名直连超时。仅前三者生成规则。此记录不代表所有网络环境下均能在 5 秒内完成或定位全部域名。

## 工程快照和本地回滚

在工程外的固定工作目录运行。路径相对于当前工作目录解析。请先保存工程、停止其他写入，使用可信的本地副本。

```powershell
node src/cli.js snapshot "D:/eda/demo.eprj3" --json
node src/cli.js rollback <snapshotId> --json
```

- 支持单文件和以 .eprj3 结尾的目录。默认保存到 `.turbo/snapshots/<snapshotId>/`。data 为副本，manifest.json 包含绝对路径、形态、时间、目录列表和各文件相对路径及 SHA-256。ID 为清单的 SHA-256。请保存返回的 ID，保护快照目录，勿接收不可信快照。
- 回滚会覆盖原路径并移除快照之后新增的内容。**先关闭工程并确认没有在途写入。** 工具检查目标形态、相邻 .lock、目录内 .lock、Turbo 锁与待核实标记，无法识别所有外部占用。目标须存在，不支持符号链接或特殊文件。
- 在同一文件系统暂存并校验副本，再替换并逐文件核对。恢复范围为文件内容与目录结构，不含权限、时间戳、未保存编辑和云端状态。进程意外中断时检查工程旁的 .turbo-restore-*，previous 可能保留替换前的工程。

## 原理图模块批处理

每份清单对应一个功能模块和一个活动原理图页。例如将下列内容保存为 module.json，替换示例路径、图页 UUID、库与器件 UUID、已有图元 ID。坐标使用原理图 API 单位（10 mil）。modify 目前仅修改已有器件位号，wire 每次创建一段导线。

```json
{
  "projectPath": "D:/eda/demo.eprj3",
  "module": "电源",
  "pageUuid": "page-uuid",
  "operations": [
    { "type": "place", "libraryUuid": "lib-uuid", "uuid": "device-uuid", "x": 100, "y": 200 },
    { "type": "modify", "primitiveId": "existing-id", "designator": "C1" },
    { "type": "wire", "line": [100, 200, 120, 200], "net": "GND" }
  ]
}
```

```powershell
node src/cli.js batch module.json --dry-run --json
node src/cli.js batch module.json --json
```

1. 先预演。预演跳过客户端连接，仍校验清单、创建并核验快照、写入 module.js。请按 manualChecks 人工确认动态铺铜实时重建与实时 DRC。当前原理图接口无法可靠判定两项状态，工具不会修改设置。预演无法判断库器件、图元是否存在或走线是否正确。
2. 第二条命令会实际写入。先在专业版打开已保存的工作副本并激活目标图页。通过 PATH 中的 lceda-pro 或 LCEDA_CLI 指定的可执行文件核对 doctor 和 session list。要求版本匹配且只有一个活动会话的绝对路径匹配目标。执行期间不要切换窗口或修改工程。
3. 每个模块单次调用 `invoke --code-file <file> --session <id>`，顺序执行并统一保存一次。saved 表示编辑器返回保存成功，本地持久化、网络连通性与云同步仍需核实。
4. 执行失败可能留下部分变更。超时后代码仍可能运行，禁止重放。按下文处理熔断。进程意外退出仅遗留 .turbo.pending 或 .turbo.lock 时，需要人工核对快照、确认无在途任务并关闭工程后再清理孤立标记。

## 局部索引与 Diff

```powershell
$p = "D:/eda/demo.eprj3"
node src/cli.js query-designators $p "U1,C1" --live --json
node src/cli.js query-region $p "0,0,200,300" --page page-uuid --json
node src/cli.js diff <snapshotId> --json
```

- `--live` 通过官方 CLI 核对唯一会话并用只读 invoke 提取**活动原理图页**。nets 仅含器件直接声明的网络，可能为空，不能据此判定引脚未连接。切页或未保存编辑后需重新指定 --live。连接失败时显式报错，去掉 --live 可离线查询。
- 默认按工程真实路径缓存到工作目录的 `.turbo/index/`。按文件列表、大小、ctime 和 mtime 判断失效。离线优先读取本地结构化数据或匹配索引，无法解析时尝试最近一次匹配的活动页缓存。检查 source 和 updatedAt，以免把旧页当作当前状态。文件已变化时需重新提取。
- 离线解析单文件或目录中的 UTF-8 JSON，示例如下。也可使用 `pages: [{ uuid, components, wires }]` 分页，或用 JS 的 `getIndex(projectPath, { data })` 导入同结构数据。不解码专有二进制格式。位号精确匹配，矩形含边界，按器件原点和导线折线相交判定。省略 pageUuid 查询索引中的所有页。

```json
{
  "pageUuid": "page-uuid",
  "components": [
    { "primitiveId": "p1", "designator": "C1", "x": 10, "y": 20, "footprint": "0603", "value": "10μF", "nets": ["GND"] }
  ],
  "wires": [{ "primitiveId": "w1", "net": "GND", "line": [10, 20, 30, 20] }]
}
```

Diff 校验快照后按相对路径比较 SHA-256。两端本地文件均可解析时，structured 按 pageUuid 和 primitiveId 返回器件和导线的 added、removed、modified，否则为 null。Diff 不含编辑器未落盘内容。

rawBytes 为离线文件总字节、传入或实时摘要的紧凑 JSON 字节，Diff 取两端文件字节之和。prunedBytes 按紧凑结果 JSON 的 UTF-8 字节计，含统计字段，不含换行和协议封装。reductionRatio 为缩减比例，小样本可能为负。60 器件模拟样本中，查询两个位号和一个局部区域分别缩减约 95% 和 93%。真实工程端到端字节和 Token 指标仍待验。

## 熔断与人工恢复

连接预检、实时只读提取失败后依次等待 2、3、5 秒，最多重试三次。写入 invoke 只发一次，结果未知时按相同节奏核验连接和会话。仅连接恢复不能确认保存。JS 调用方可注入只读 verifyFn，回执须匹配 snapshotId、saved 和 count。默认无独立回执，三次仍未知或确认异常即进入 OPEN。

OPEN 在工程旁写入 `.turbo.circuit.json`，自动运行一次网络 doctor，CLI 标准错误和 MCP 错误包含 attempts、doctor、snapshotId、recovery。后续批处理和回滚均被拦截，仍可查询、比对。**先停止操作并核实工程，确认没有在途写入、关闭工程后才可人工解除。** 用报告中相同的快照 ID 解除熔断与匹配的 pending 标记。如需恢复，立即执行回滚并核实云端版本。重置不会自动回滚，MCP 未开放重置。

```powershell
node src/cli.js circuit-status $p --json
node src/cli.js circuit-reset $p --confirm <snapshotId> --json
node src/cli.js rollback <snapshotId> --json
```

## stdio MCP 服务

将客户端命令设为 node，参数为 src/cli.js 的绝对路径和 mcp，工作目录固定在工程外且可写。也可运行 `node src/cli.js mcp`。标准输入输出每行一个 JSON-RPC 2.0 消息，支持 initialize、notifications/initialized、ping、tools/list 和 tools/call。仅向可信客户端开放，回滚和真实批处理会修改本地工程。

| 工具 | arguments |
| --- | --- |
| lceda_doctor | 可选 timeoutMs |
| lceda_snapshot | projectPath |
| lceda_rollback | snapshotId |
| lceda_batch_apply_module | manifest 为上面的清单对象，dryRun 默认 true，明确传 false 才写入 |
| lceda_query_designators | projectPath、designators 非空字符串数组、可选 live |
| lceda_query_region | projectPath、region 含 minX、minY、maxX、maxY 和可选 pageUuid，另可传 live |
| lceda_diff_since_snapshot | snapshotId，比较本地文件和可解析图元 |

工具结果以 content 中的 JSON 文本返回。业务错误带 isError，协议和参数错误返回 JSON-RPC error。CLI 的 --json 可省略，运行错误写入标准错误。
