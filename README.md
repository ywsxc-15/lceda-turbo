# LCEDA Turbo

#嘉立创EDA AI生态热身赛

工具生态赛道参赛项目。计划为 AI Agent 提供嘉立创 EDA 专业版批量操作、局部查询、故障恢复和代理诊断能力。

当前处于 Phase 1，已提供 doctor、snapshot 和 batch-plan；批处理内核已通过模拟适配器验证，真实写入适配器和 MCP 服务尚未接通。使用 JavaScript ES 模块，复用 Node.js 内置测试运行器，无需安装第三方依赖。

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
node src/cli.js doctor --json
node --test
```

如需命令行短名，可在仓库根目录运行 `npm link`，然后使用 `lceda-turbo doctor`。退出码 0 表示正常，1 表示发现异常或无法判断，2 表示参数错误。JSON 中 results 包含域名、路径来源、两次探测的 HTTP 状态、CONNECT 状态、毫秒数及错误。affected 仅列出建议绕过的域名。

- 按 NO_PROXY、HTTPS_PROXY、ALL_PROXY、HTTP_PROXY、Windows 当前用户手动代理及例外解析路径。支持常见域名和 *.域名 例外。未执行 PAC 或自动发现脚本，显式 PAC 在没有环境代理覆盖时报告未知。直连仅绕过应用层代理，不能排除透明代理或 TUN 影响。
- 同时对五个域名发出 HTTPS HEAD 请求，保留证书校验，不跟随重定向。2xx 和 3xx 视为可达。直连成功且代理失败，或代理耗时至少为直连两倍且多出至少 300 毫秒时，生成建议。单次波动不能证明存在拦截，请重复测量。
- 将 Mihomo 片段放入 rules 列表，排在宽泛匹配规则前。Windows 片段用分号追加到代理例外，环境变量代理需用逗号追加到 NO_PROXY。工具不会修改设置。若代理由组织管理，请遵守其网络策略。
- 本机复测中，注入仅对测试进程生效的 HTTPS_PROXY=http://127.0.0.1:1 并清空 NO_PROXY 后，五个代理请求均失败。单次总耗时 4751 毫秒，oshwhub.com、szlcsc.com、passport.jlc.com 直连成功，另两个域名直连超时。仅前三者生成规则。此记录不代表所有网络环境下均能在 5 秒内完成或定位全部域名。

## 工程快照（只读准备）

先保存并关闭工程，暂停同步并确认没有其他进程正在写入。使用脱敏工程副本；如果会话的路径为空，不要猜测。先在专业版环境使用原生 `lceda-pro doctor` 和 `lceda-pro session list` 核对连接、版本、会话与项目路径；无法读取动态铺铜或实时 DRC 状态时请手动核对。

```powershell
New-Item -ItemType Directory -Force .turbo
node src/cli.js snapshot 'C:\EDA\demo-copy.eprj3' '.turbo\before-demo' --closed
```

`--closed` 是操作者的确认，不是会话锁或自动检测。快照目标必须不存在，且父目录必须存在。快照包含工程原样副本和 `manifest.json`；对普通文件计算 SHA-256，对目录还核对相对路径和空目录。工具会比较复制前后源工程与副本的内容，不跟随符号链接或目录联接，也不会打开、写入或回滚工程。并发写入仍须由操作者预先排除。快照含工程数据，不要提交到 Git。

## 批量修改清单（离线校验）

```powershell
node src/cli.js batch-plan benchmarks/batch-plan.json
npm test
```

`batch-plan` 不调用编辑器、不写工程。它校验放置器件、关联网络、修改属性的声明式清单，返回稳定的清单编号与受影响的位号、网络。样例元件标识仅用于演示数据结构。

`src/batch.js` 的 `executeBatch` 是供 CLI / MCP 共用的事务内核。适配器先确认目标工作副本已准备并建立快照，内核才下发一次批量写入；只有只读核验确认实际变更后才保存一次。写入或保存结果不明时，只按 2、3、5 秒间隔追加只读核验，不能自动重发。事务日志以独占方式创建，每个工作副本应绑定固定日志；保留日志及快照，先核对未决状态，再决定人工恢复或开启新事务。当前测试使用模拟适配器，真实 `lceda-pro` 写入与回滚仍未接通。
