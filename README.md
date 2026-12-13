# LCEDA Turbo

#嘉立创EDA AI生态热身赛

工具生态赛道参赛项目。计划为 AI Agent 提供嘉立创 EDA 专业版批量操作、局部查询、故障恢复和代理诊断能力。

当前处于 Phase 0，已建立 Node.js 24 开发骨架，尚未发布 CLI 或 MCP 服务。使用 JavaScript ES 模块，复用 Node.js 内置测试运行器，无需安装第三方依赖。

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
