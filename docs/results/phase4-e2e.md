# Phase 4B 真机记录

**正常写入与整目录回滚已验证。交替对照只完成 2/5 轮，G1 未达，G2 样本不足，G3 缺 Token，G4 已验证回滚和代理故障注入，真机重试与熔断恢复待测。** [脱敏数据](live-e2e.json)与 [立项目标](../proposal.md)配套阅读。以下均为历史记录，仓库脚本的修改未在本轮真机复测。

## 1. 首次端到端操作

Windows 11、Node 24.15.0、lceda-pro 4.1.105.0339a6cd。在系统临时目录使用 `16P1D_EDA_complete` 隔离副本，原工程未改。使用 `open --path` 打开副本入口的可见窗口，无头模式曾超时。按 `getAll('part')` 统计 ESP32、DC、RELAY 三页分别有 35、39、40 个器件，导线分别为 89、27、0 段，合计 114 个器件、116 段导线。最大坐标为 (860,705)。

| 步骤 | 日志证据 |
| --- | --- |
| 整目录快照 | 893 ms，7 文件，含入口、说明、sch 和 pcb 数据，verified=true |
| DC 页 C7/C8 实时查询 | 12043 ms，命中两项，7820 → 425 B，缩减率 0.9456 |
| DC 缓存区域 (0,0,500,500) | 423 ms，8 器件、10 段导线，缩减率 0.6482，单项低于 80% |
| Source 批量保存 | 按实际引脚坐标放 C901/C902，添加 VCC_TURBO、GND_TURBO 两段线。15696 ms，count=4，saved=true。回查坐标 (1060,300)、(1060,200) |
| 改位号 | C902 → C903，8936 ms，saved=true，回查命中 C901/C903 |
| 相对初始快照的 diff | 修改了 `16P1D_EDA_complete.eprj3` 和 `sch/ESP_MCB_SCH/dc.esch2`。structured=null，8104935 → 693 B、0.9999 描述文件与报告的大小差异，排除在 G3 降幅计算之外 |
| 关闭测试进程后回滚 | 7 文件，verified=true，逐文件 SHA-256 一致，diff 的 added、removed、modified 均为空 |

首次 `session abort` 后窗口仍持有目录句柄，顶层 rename 报 EPERM。**回滚前先确认没有在途写入，关闭对应编辑器窗口并等待进程退出**。对已核实的测试会话可用 `lceda-pro session close --session <id> --destroy`。只执行 abort 不够。遇 EPERM、EBUSY 或 EACCES，目录回滚会先复制并验证 previous，再清空目录内容、原地复制和复核。失败时尝试从 previous 恢复。过程非原子，断电或再次失败可能留下部分文件，保留恢复目录供人工核查。真机成功记录来自关进程后的重试，原地分支仅有离线故障注入证据。

[操作与回滚记录](raw/e2e-step12-sanitized.json)保留了实测摘要和快照清单中的逐文件哈希。另一次基线尝试的 op failed 未计入成功轮次。含本机绝对路径的原始终端日志不入库，临时目录统一写为 `<TEMP>/lceda_turbo_live_e2e/`。

## 2. 交替对照（live-eda，N=2）

[两轮实测记录](raw/bench-2rounds-sanitized.json)从已有真机摘要提取。每组独立副本，DC 页改 6 个位号、加 3 段测试线。R1 基线先行，R2 Turbo 先行。两侧每轮 verifiedCount=6，仅证明位号计数，属性、网络连通性与非目标模块一致性待复核。

| 轮次 | G1 子进程 | G2 耗时 ms | G3 JSON 字节 |
| --- | --- | --- | --- |
| R1 | 14 → 6，57.14% | 74462 → 22352，约 70.0% | 119893 → 3210，97.32% |
| R2 | 14 → 6，57.14% | 63556 → 28989，约 54.4% | 119894 → 3210，97.32% |

- **G1 未达 ≥70%**。基线 doctor、session list、三页全读、9 次逐项 invoke（各含保存）、2 次全量核验。Turbo 的 batch 与 live query 各含 doctor、session list、invoke，缓存区域和 diff 不启动 EDA。旧脚本按成功路径累加 Turbo 次数。基线由一个脚本驱动，原 agentToolCalls 标签误用子进程数，整理为 null。Turbo 的 4 仅表示上层 CLI 命令数，不计算 Agent 降幅。
- **G2 仅供参考**。从 openReady 后计时，双方均排除打开和加载，Turbo 包括快照、实时建索引、查询和 diff。R3 基线在写入前报 Project load timeout。交接诊断为连续打开 Electron 窗口耗尽资源，原日志直接记录的是超时。会话已清理，R4/R5 未执行，未满足各至少 5 次的要求。
- **G3 字节已测，Token 待验**。累加模型可见工具结果 UTF-8 字节。基线含预检、三页全读、逐条回执、两次全量核验，Turbo 含 batch、live 位号、cached 区域、diff 四份输出。原脚本基线重新序列化 JSON，Turbo 计 stdout 字节。需同模型、同分词器另测 Token。
- **首轮 live 建索引成本**约 12.7 s，参考 task-360 写后查询 12733 ms，含桥接与提取。首次 C7/C8 为 12043 ms。task-390 未拆出 R1 单项计时，纯索引时间与缓存大小待复核。

## 3. G4 故障恢复与代理诊断

整目录快照与回滚 7/7 SHA-256 一致；真实代理故障注入端到端 4.235 s（< 5 s，识别 3 个受影响域名并输出规则）；真机超时重试/熔断/错误 ID 重置待测（由离线 C2 验证）。

R3 中止后，另行使用 `curl.exe` 做[真机代理故障注入](raw/proxy-fault-sanitized.json)。测试进程设置 `HTTPS_PROXY=http://127.0.0.1:1` 并清空 `NO_PROXY`。配置超时 3600 ms，诊断内部耗时 3838 ms，按端到端墙钟 4235 ms 判定。

五个域名经代理均连接失败。直连 lceda.cn、szlcsc.com、passport.jlc.com 分别返回 200、302、200。pro.lceda.cn 和 oshwhub.com 直连也超时，归为双路径异常。Mihomo、Windows 和 `NO_PROXY` 三套规则仅列出前三个直连可达的域名，与 `affected` 逐项一致，记录不含凭据。

## 可选复跑

仅适用于同版三页样本，需自行准备授权、可丢弃且与生产云端隔离的副本。工程不随库发布。确认无其他写入，核对 DC 页 UUID、原理图名、前六个目标和测试线区域。脚本会在新临时副本内实写，测试线用于负载对照，不能证明电气连通。

```powershell
node benchmarks/live.js --copy "D:/lab/isolated/16P1D_EDA_complete" --rounds 2 --load-ms 120000
```

默认两轮，资源充足时可指定 `--rounds 5`。加载轮询默认 120 秒。新版按实际子进程尝试计数，额外记录 liveQueryMs。只跑交替性能对照，不执行首轮放置、回滚或公网代理注入。每组在 finally 中对新建且匹配副本的会话请求 close --destroy 并等待退出会话列表。失败时 stdout 保留完整轮次，按 stderr 提示检查临时目录，核对路径后仅关闭对应测试窗口和残留测试进程，确认退出再清理临时副本。不得按进程名批量终止。
