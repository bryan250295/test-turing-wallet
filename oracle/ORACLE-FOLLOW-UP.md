# Oracle 与 Recorder 后续追踪

更新日期：2026-12-13（Asia/Kuala_Lumpur）。

本文件用于记录可选开发、长期观察与后续验证。当前下一步学习方向是 UTXO Compiler；此处条目不会自动成为新周报的任务，也不会重新打开已经完成的 Oracle 或 UTXO 页面工作。

## 已完成基线

| 项目 | 状态 | 依据与范围 |
| --- | --- | --- |
| Oracle 参考价格与可信度展示 | 当前约定范围已完成 | Market 显示聚合参考价格、来源质量与 High / Limited / Unavailable。既有成果见 [7–13 Dec 周报](../docs/weekly-progress-report-2026-12-13-standalone.pdf)。 |
| Recorder 实现 | 已完成；用户反馈正在运行 | 后端启动时开始采集，每个对齐 UTC 分钟最多保存一条；历史分析与持续运行验收分开。此次整理未重新检查实时进程或 API。 |
| UTXO 页面改动 | 已完成 | 资产汇总、展开明细、TUSD 与 standard / raw units 切换属于上一周期的已完成改动；不在此重新列为开发任务。 |

Recorder 的实现与接口见 [backend README：Append-only learning rounds](../backend/README.md#append-only-learning-rounds)，源码见 [market-round-recorder.service.ts](../backend/src/market/market-round-recorder.service.ts)。

## 后续追踪

| ID | 类型 | 事项 | 当前状态 | 何时处理 |
| --- | --- | --- | --- | --- |
| REC-01 | 长期观察 | 检查一个实际连续运行至少 24 小时的新观察窗口 | 待登记观察结果；不表示 Recorder 未实现或未启动 | 需要验收长期记录连续性时，读取现有记录并比较起止状态 |
| ORA-01 | 可选研究 | 用历史证据评估质量阈值是否需要调整 | 待开展；不是当前展示阶段的完成条件 | 明确需要校准时，先定义样本范围与评价标准，再做离线分析 |

新增开发需求按具体目标另行登记。签名、链上验证或其他消费端属于独立扩展，不因本追踪表而变成必做任务。

## REC-01 的验证方法

1. 在观察开始和结束时记录实际日期、时间与时区；窗口至少覆盖 24 小时。已有 Recorder 继续采集，无需为观察重复启动一个实例。
2. 打开 **Market → Historical Quality Evidence**（`/market/historical-quality-evidence`），记录返回的 evidence window、最新 bucket、gap 数量、最长/最近 gap、末尾连续记录段。必要时查看 **Backend Snapshot History**。
3. 可按需读取现有只读接口：`GET /api/market/tbc-usd/calibration-evidence`、`GET /api/market/tbc-usd/rounds?limit=10`。不另外增加定时轮询。
4. 比较新观察窗口内的记录；较早的 gap 应与本轮新增 gap 分开。最多 1,440 条 retained rows 不自动等于连续 24 小时，必须检查时间范围及缺失 bucket。
5. 如有新缺口，记录时间范围，并对照同一时段的运行日志；原因未得到证据支持时填写“未确定”。

验收关注新窗口的记录是否持续产生、最新 bucket 是否及时，以及是否出现新缺口。Quality Gate 拒绝仍可能正常留下记录；记录连续也不表示所有报价通过质量检查。历史记录只描述采集连续性，不能单独证明缺口原因或服务 uptime SLA。

### 相关代码改动后的本地检查

以下为可复用命令，需已安装项目依赖；本次文档整理没有执行这些测试。

在 `backend/` 目录运行聚焦测试：

```bash
node --import tsx --test src/market/market-round-recorder.service.test.ts src/market/market-calibration-evidence.service.test.ts
```

需要完整 Market 回归或类型检查时：

```bash
npm run market:test
npm run typecheck
```

自动化测试验证实现行为；24 小时观察需要独立的运行证据。

## ORA-01 的验证方法

先选定有日期范围的历史样本，检查缺失、replay 不可用和异常来源，再比较候选阈值对接受率与 strict / indicative 结果的影响。离线比较结果、候选建议与实际启用应分别记录；进行研究不会自动修改运行中的 policy。

Market 现有学习参考报价的使用边界仍适用；这些边界说明保留在技术文档中，不作为新周报的未完成任务。

## 验证记录

| 日期 | 事项 | 验证方式 | 结果 | 下一步 |
| --- | --- | --- | --- | --- |
| 2026-12-13 | 追踪文件建立 | 文档与源码检查 | 核对 Recorder 启动生命周期、现有历史接口与本地检查命令；未执行测试或实时运行检查 | 有实际观察或开发时补充结果 |

后续每次验证记录：观察起止时间、代码版本、执行命令或页面/API、结果、证据位置和仍未知的部分。只保存必要摘要；不记录密钥、密码、会话凭据或完整敏感钱包资料。
