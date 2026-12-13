# Phase 0 本机环境记录

2026-12-13，Windows 11 家庭中文版 x64，26H2，内部版本 26300.10248。Git 2.55.0.windows.5，Node.js 24.15.0，npm 11.12.1。当前 PATH 中的 Python 指向 WindowsApps，执行版本查询失败。选择 Node.js 24 与 JavaScript ES 模块，免编译，以内置子进程、文件系统和测试工具为主。

## 复测

在已打开专业版的用户终端中，进入仓库运行 `node src/probe.js`。默认使用 PATH 中的 lceda-pro，也可通过 LCEDA_CLI 指定完整可执行文件路径。探针不打开工程、不执行设计代码。仅在唯一活动会话下查询扩展索引。多窗口时跳过该步。搜索结果数仅表示文档匹配数。

## 本机实测

- 国内专业版位于 `F:\lceda-pro\lceda-pro.exe`，已在 PATH 中。沙箱内技能探测脚本超时，用户环境中直接执行 --help 成功，版本 4.1.105.0339a6cd。
- 原生 doctor 返回 connected=true、versionMatch=true，桥版本与客户端一致。session list 有一个活动用户窗口，路径字段为空，另有一个已关闭的 CLI 会话。已关闭会话对应的本地 .eprj3 是文件。未读取设计内容，未核实器件数。不能据此认定活动窗口绑定了该文件。
- 本机具备 easyeda-cli 与 easyeda-api 技能及 API 参考资料。独立扩展桥在本机 49620 至 49629 的健康检查均拒绝连接，无法据此确定扩展安装状态。首选 CLI 自带桥。
- mode query 返回 UNKNOWN_COMMAND，运行模式未确认。doc api 搜索 SCH_Source 命中 61 项，PCB_Source 为 0，getCurrentProjectInfo 命中 DMT_Project。PCB 能力需另查当前版本的图元接口并在副本上验证。
- invoke 帮助注明超时后编辑器代码可能继续执行。后续写入需核对执行状态及结果，禁止盲目重放。只有在写入停止、工程解除占用后才能恢复快照。保存落盘与云同步状态分开报告。
- 仓库探针实测退出码 0，唯一活动会话的 functions 返回 2 条扩展索引记录。
