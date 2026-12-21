# 官方 Clone 合约：约束资金在新输出中延续

学习日期：2026-12-18。来源：[官方 Clone 示例](https://docs.utxocompiler.com/boilerplate-contracts/clone)及[官方 Bitcoin Basics](https://docs.utxocompiler.com/bitcoin-basics)的 Output / Input / Contract State / pretx 部分。

**当前状态：18 Dec 完成编译、SDK 与原版 debugger 对照，保留身份边界和运行时差异。19 Dec 仅用原脚本正例追踪，定位到非空中间状态的 PartialHash 结果不同，以及 debugger 在 OP_RETURN 后继续处理末尾数据。定位不等于修复，仍无节点 / 网络验收。**最新结果见第 10–12 节；较早阶段记录保留，不把历史等待状态当成当前状态。

## 1. 先用一句话理解

以下概念图描述官方目标，不是完整安全保证。后续第 10 节的实际反例表明：相同 Value / Size / PartialHash 并不足以在所有测试描述下保证完整脚本相同。

**Clone 合约的官方目标是：花费旧输出时，要求本次交易中存在金额相同、脚本标识匹配的延续输出。**它不是让钱变多，而是限制旧资金花费后要以什么条件继续存在。

先看一个只说明“同值延续”的概念图。10 TBC 是便于理解的显示金额，不是实际运行数据；图没有定义完整输入、找零、手续费或资金协议。

```text
旧 UTXO
金额：10 TBC
锁定条件：Clone 合约
          ↓ 本次交易引用并花费旧输出
交易包含一个候选新输出
金额：仍为 10 TBC
脚本标识：须符合旧合约的延续检查
          ↓ 相关脚本及整笔交易规则均满足并被接受后
旧输出已花费，新输出是另一个独立输出
不是“保留旧 10 TBC，再额外复制出 10 TBC”
```

新旧输出有不同的交易引用位置，不是在旧输出里直接修改金额或状态。官方 Basics 说明输出的金额和锁定脚本固定，后续输入引用旧输出；新的状态通过新输出表达。

**谁创建新输出？钱包 / SDK 构造交易。**合约脚本只检查是否符合条件，不会自己额外生成交易或给钱包加余额。“花费”也不一定等于给 Bob 付款；这里讨论的是把旧输出消耗并按约束延续。

## 2. 它与 `.Clone()` 方法不是一回事

```text
.Clone() 方法
一份临时数据 → 得到副本 → 原值还可用于后续计算

Clone 合约
旧受约束输出 → 花费交易 → 检查新输出是否按条件延续
```

方法复制临时数据，不复制币；合约约束交易输出，也不增发币。名字相似，不表示它们具有同一个用途。

## 3. 官方源码分成两段检查

### 第一段：核对旧输出的来源

`getCountFromPreTX(pretx)` 从当前 input 的引用取得旧输出索引，读取父交易描述里对应的金额、脚本 PartialHash 和 Size；然后重建父交易 TXID，与 `BVM.unlockingInput` 中的父交易引用比较。

```text
调用方提交父交易描述 PreTX（还不能直接相信）
                  ↓ 重建父交易 TXID
是否等于当前 input 实际引用的父 TXID？
    ├─ 不同 → 源码要求拒绝
    └─ 相同 → 核对来源后使用旧输出的相关字段
```

本例虽然沿用函数名 `getCountFromPreTX`，这里读取的不是一个付款 count，也没有 `self.count + 1` 规则。不能只看函数名字就把 Counter 语义带过来。

### 第二段：核对本次交易的新输出

`verifyCurrentTX(ctx)` 遍历本例描述的新输出槽位。源码用 Size 筛选候选；遇到 Size 与旧值相同的非空候选时，立即要求 PartialHash 与金额相等；命中后调整一个从 3 开始的临时计数值。

随后它把描述的新输出重建成哈希，与 `BVM.outputsHash` 比较，最后通过临时计数的条件表达“至少命中一个延续输出”的意图。

```text
候选新输出描述 CurrentTX
          ↓ 本例按 Size 筛选
对同 Size 候选：比较 PartialHash、金额
          ↓ 同时重建输出哈希
是否匹配当前交易的 BVM.outputsHash？
          ↓ 并要求存在匹配延续的意图
相关条件满足才允许继续；实际编译与 VM 结果待验证
```

这里不是信任调用方说“我创建了新输出”，而是尝试把描述绑定到执行上下文中的实际输出承诺。取数与构造数据由调用工具承担；这段源码没有自行调用 API 的逻辑，也没有指定唯一的数据获取接口。

## 4. 按源码目标看，哪些情况不满足？

以下是规则解读，不是已经执行通过或拒绝的 VM 案例。每行只讨论对应条件，不代表整笔交易其余规则已通过。

| 候选情况 | 源码解读 |
| --- | --- |
| 金额等于旧值、Size 与 PartialHash 符合检查，且描述绑定到真实输出 | 符合同值延续的目标，仍须验证完整执行 |
| 同 Size 候选的金额由 10 改为 9 TBC | 不符合该处金额相等的条件 |
| 同 Size 候选的 PartialHash 不同 | 该处 EqualVerify 会要求拒绝，而不是自动跳过继续找别的候选 |
| 传入一个看似合格的新输出描述，但实际交易输出不同 | 不符合末尾 outputsHash 绑定条件 |
| 没有任何匹配的延续候选 | 不符合末尾要求存在命中的源码意图 |

普通“10 TBC 拆成 2 + 8 TBC”不能只凭总数相等就说满足同值延续；**合约比较的是候选输出金额与旧输出金额，不是只比较合计**。本节没有设计新的支付、找零或手续费布局，也不声称 Clone 自动包含普通收款权限。

## 5. 必须保留的边界

- 官方页面把目标称为相同 value / script identity；代码实际比较的是 **Size、PartialHash、Value**，再绑定输出哈希。较早研究时尚未测试；第 10 节已发现两个非预期接受，不能宣称保证完整脚本逐字节相等。
- 不能把目标概括成“只要有一个合格输出，其他输出随意”：当前代码遇到同 Size 但 PartialHash / 金额不匹配的候选会立即 EqualVerify 拒绝；具体边界仍要本地运行验证。
- 本例结构数组使用 3 个输入 / 输出槽位；这是示例编码，不是全网交易只能有 3 个输入 / 输出。
- 临时变量 `time` 从 3 开始并在匹配时减 1，不是时钟、锁定期限、支付次数或链上 Counter 状态。
- 这份示例没有 Coin Toss 的秘密分支或显式 CheckSig 检查，不能自动继承 P2PKH / MultiSig 的授权规则；其他输入仍受其自身脚本与整笔交易规则约束。本节不据此宣称任何人可在网络上成功花费。
- 后续已完成原版编译、有限 SDK VM 场景及原版 debugger 对照，存在身份边界与运行时差异；签名 / 身份策略、等价验证、节点与网络可用性仍未验收。没有修改官方原文或开发自定义扩展。

## 6. 本次研究证据与下一步

- 18 Dec 读取官方 Clone 页面返回的代码，按网页可读文本行 99–225 解读；同时核对官方 Basics 的输出不可变、引用旧输出、状态通过新输出延续及父交易核对机制。
- 尝试通过命令行直接取得官方 HTML，但环境 DNS 无法解析该域名，退出 1；没有取得可做逐字节身份核对的本地 `.ct` 快照，也没有编译产物。本次使用的是网页工具返回的官方页面文本，不把它标成直接原站字节快照。
- [证据摘要](evidence/2026-12-18-clone-research.json) 明确标为 research；没有运行 Compiler、SDK VM、debugger、Docker、Compose、migration、链 API、真实钱包或广播交易。
- 下一步若用户同意实作，再先取得并核对原文快照，然后以原版编译器编译、检查实际 ABI，最后建立本地合成正反例。遇到失败先报告原版结果，不擅自修补官方规则。

## 7. 追问图解：安全机制、具体条件与脚本标识

18 Dec 补记本次对话。以下均为对[官方 Clone 源码](https://docs.utxocompiler.com/boilerplate-contracts/clone)的白话解读，不是新增测试或实际交易。

### 是一种交易安全机制吗？

可以把它理解为一种输出约束，重点是“花费后必须怎样延续”，不是通用交易安全保证。P2PKH 示例重点检查谁有权花费；Clone 示例重点约束产生的新输出。本例并未因此自动获得签名授权、私钥保护或无漏洞保证。

```text
旧 Clone UTXO → 钱包构造花费交易 → 检查延续输出
                                 ├─ 条件不符 → 拒绝
                                 └─ 条件符合 → 仍须满足其他交易规则
```

### 什么条件？10 TBC 是固定要求吗？

不是所有交易都必须花费 10 TBC；要求的是候选新输出金额等于被花费的旧输出金额。下面的 10 TBC 只是概念金额；没有定义完整输入、手续费或资金协议。源码目标还包括旧来源可信、新输出描述与实际输出绑定，以及匹配延续的要求。

```text
旧 UTXO：10 TBC + Clone 规则
               ↓ 本次交易引用并花费旧输出
候选新输出（逐项示意，不是已运行的案例）
  ├─ 10 TBC + 匹配的脚本标识 → 符合这部分延续检查
  ├─  9 TBC + 同 Size / 同 PartialHash → 金额不同，要求拒绝
  └─ 10 TBC + 同 Size / 不同 PartialHash → 哈希字段不同，要求拒绝

仅有 2 TBC + 8 TBC → 合计虽为 10，但没有同值 10 TBC 候选
```

这里的拒绝说明以对应候选条件为前提；完整执行尚未验证。不同 Size 会走筛选分支，不能把任何不匹配都描述成同一个立即拒绝点。

### 脚本标识看起来是什么？

不是写着 Clone 的标签，也不是钱包地址、公钥或 TXID。官方例子的脚本描述结构包含以下字段；这不是声称链上 UTXO 以这种 JSON / 树形格式储存。

```text
LockingScript（官方示例用于描述脚本的结构）
├─ SuffixData：脚本后缀数据
├─ PartialHash：用于脚本哈希续算的部分哈希 / 中间状态数据
└─ Size：脚本大小字段

旧输出                          候选新输出
Value：10 TBC     ──金额比较──→   Value：10 TBC
Size：L           ──候选筛选──→   Size：L
PartialHash：H    ──相等检查──→   PartialHash：H
                                  ↓
                        符合这部分延续检查
```

L、H 是说明用占位符，没有生成或取得真实 Clone 样本；哈希相关数据可用十六进制展示，H 不是实测哈希。SuffixData 还参与脚本哈希重建和交易绑定，不能因为它没有出现在这张相等比较图里就说它完全不用检查。Size / PartialHash 相同不等于本轮已证明完整脚本逐字节相同。

**复习结论：**先核对父交易来源，再检查候选的同值与脚本标识条件，并绑定本次实际输出；不是仅贴同名标签就能花费，也不是整个网络默认启用 Clone。所有图均为概念示意，编译 / VM / 网络验证仍未执行。

## 8. 官方原文已核对，编译等待 Docker（18 Dec）

本轮直接下载官方 HTML 成功，保存 [clone.ct](contracts/official/clone.ct)。去掉网页显示用的 HTML 标签、解码实体、统一 LF 和最终换行后，与唯一的 Clone 代码块逐字一致；保留注释和代码，没有修补规则。源码 5318 字节、128 行，SHA-256 为 `d209c57bd3ec942808d7938333fc572ba498bec611636a603075ac7c44df5233`。此前 DNS 失败是较早研究记录，不再代表当前没有源码快照。

先读清楚它要检查什么，再区分“取得规则”和“已经执行规则”：

```text
旧输出的 Value / 脚本字段
         ↓ getCountFromPreTX：核对父交易来源
保存旧值，供下一段核对
         ↓ verifyCurrentTX：同 Size 候选检查 Value / PartialHash
新输出描述 → 重建哈希 → 与 BVM.outputsHash 比较
         ↓
这些是源码检查路径；尚无本轮编译产物或 VM 执行结果
```

已准备 [独立编译脚本](scripts/compile-official-clone.mjs)，固定原文与原版 v1.0.0 二进制哈希。脚本语法检查、帮助命令、两个本地身份断言均退出 0；它们不执行 Compiler，也不是合约测试。

```bash
# 无需 Docker：只校验本地原文与原版二进制身份
node utxo-compiler/scripts/compile-official-clone.mjs --check

# Docker Desktop 运行后才执行；本轮尚未执行
node utxo-compiler/scripts/compile-official-clone.mjs
```

本次两次只读 Docker 镜像检查均无法连接 daemon（其中一次已排除 socket 权限限制）。没有替用户启动 Docker、拉取 / 重建镜像或启动项目。后续脚本只使用已有镜像、锁定镜像 ID，顺序运行两个无网络、1 CPU / 128 MiB 的临时容器，完成后删除容器；不启动 Compose 或 migration。

**未验证：**Compiler 退出码、警告、实际 ABI / unlock / lock、SDK VM 正反例。若原版编译失败先保存失败证据，不擅自改官方源码。完整证据见 [2026-12-18-clone-source.json](evidence/2026-12-18-clone-source.json)。

## 9. 原版编译成功：先读实际 ABI，再做花费验证（18 Dec）

用户启动 Docker Desktop 后，以固定镜像 ID、原版二进制及未改规则的官方 `clone.ct` 执行 `--asa` 编译。原始记录在 `output/official-clone/2026-12-18T09-39-38-659Z/`，编译退出 **0**，生成 `clone.json`，**30 条警告**：9 条 Keep 返回值未使用、4 条变量未使用、10 条 rebinding、7 条生成元素赋值提示。这不是无警告编译；本轮没有以修改官方源码来消除警告。

实际锁定脚本为 **256 字节**，无 `<self...>` 待填占位符；其中 6 处 OP_PARTIAL_HASH、3 处 OP_PUSH_META、8 处 OP_EQUALVERIFY，结尾计算小于 3、与 1 比较。它们只是实际产物中的指令，不是已执行的检查轨迹。JSON 的 `script_verification` 能力字段为 false，不能把编译成功说成脚本已验通。

### 实际接口与调用顺序

ABI 有两个公开函数：`getCountFromPreTX(pretx: PreTX)`、`verifyCurrentTX(ctx: CurrentTX)`。依据[官方多函数执行顺序](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#public-function-execution-order)，两段按源码顺序执行，不是花费者二选一。本轮仅核对接口和指令，没有重放这一执行流程。

```text
以后构造花费交易时（计划流程，非本轮执行）

先压 CurrentTX：12 项新输出描述
再压 PreTX：17 项父交易描述          ← 后放入的组更靠近栈顶
               ↓ 锁定脚本开始执行
getCountFromPreTX：先取父交易组，核对旧来源
               ↓ 保留旧 Value / PartialHash / Size
verifyCurrentTX：再取新输出组，检查延续和实际输出绑定
               ↓
完整接受 / 拒绝结果，仍须本地 VM 正反例来验证
```

| 实际模板分组 | 字段数量 / 顺序 |
| --- | --- |
| PreTX | 17 项：VLIO；3 个 Inputs.Data；UnlockingScriptHash；3 个输出 × 4 字段 |
| CurrentTX | 12 项：3 个输出 × 4 字段 |
| 每个输出 | Value → SuffixData → PartialHash → Size |

当前产物把数组下标显示为 `[0x00] / [0x51] / [0x52]`，检查工具限定映射为位置 0 / 1 / 2；不能当成 JavaScript 数字 0 / 81 / 82。不存在的固定槽位仍须按官方调用说明补齐，实际序列化与花费测试留待下一步。

运行 [inspect-clone-abi.mjs](scripts/inspect-clone-abi.mjs) 的 **5/5 静态检查组**：身份与编译证据、公开接口、结构体、17+12 字段模板、256 字节脚本解析 / 序列化一致。该脚本没有调用 Interpreter 或执行合约，所以不是 5 笔成功花费或 5 个 VM 场景。

```bash
node utxo-compiler/scripts/compile-official-clone.mjs
node utxo-compiler/scripts/inspect-clone-abi.mjs
```

ABI 检查输出在 `output/clone-abi/2026-12-18T09-41-26-000Z/`；汇总见 [2026-12-18-clone-compile.json](evidence/2026-12-18-clone-compile.json)。首轮本地编译日志摘要字段为 null，是记录工具只识别另一种格式；原始日志完整保存 30 条警告，检查工具已准确核对，后续记录器已兼容该摘要格式，没有因此重编译或改官方工具。

**下一步：**按实际 ABI 构造纯本地合成父交易 / 当前交易，再验证同值延续、金额不符、同 Size 哈希不符、父数据伪造、新输出描述伪造及压栈顺序反例。此处是计划，不是已完成结果。本轮两个容器均无网络、1 CPU / 128 MiB、完成自动移除；未启动整个项目、Compose、migration，未调用链 API、真实钱包、签名、广播或部署。

## 10. 本地 SDK 验证：常规符合，但完整脚本身份有反例（18 Dec）

运行未改动的官方产物，SDK 为 `tbc-lib-js 1.0.31`，默认 flags `870366`。最终 **14 个不同场景**：常规 10/10 符合预期（3 接受、7 拒绝）；分段对照 2/2 符合预期；按官方完整脚本身份目标设计的两个边界探针都被非预期接受。验证脚本因此退出 **1**，不是全部通过。没有重编译或修改官方源码 / 字节码。

### 常规花费的实际路径

本轮旧金额为 10000 **raw units**，错误金额为 9000 raw units；不是前文的 10 TBC 概念金额。父交易和花费交易都是合成、未签名、无手续费的 version 10 对象，仅验证旧输出脚本，不是整笔节点交易验收。

```text
旧输出：10000 raw units + 原版 Clone 脚本
                 ↓ ctx 12 项先压，pretx 17 项后压
PC 95：父 TXID 来源检查
                 ↓
PC 206：匹配候选 PartialHash 检查
                 ↓
PC 212：候选金额检查
                 ↓
PC 239：新输出描述与实际 outputsHash 绑定
                 ↓ PC 245 结束
正例实际接受，主栈只剩 01；辅助栈留 3 项（本 SDK 所见）
```

PC 是该固定产物从 0 开始的指令索引，不是源码行号。上图是旧输出索引 0、1、2 三个常规正例共同到达的检查；不能推广为所有多输出布局。

| 最终常规场景 | 实际结果 |
| --- | --- |
| 同值 / 同脚本，旧 vout 0 / 1 / 2 | 3 个接受；主栈 01、辅助栈 3 项 |
| 候选金额不同 | PC 212，EQUALVERIFY 拒绝 |
| 同 Size、PartialHash 不同 | PC 206，EQUALVERIFY 拒绝 |
| 父交易描述伪造 | PC 95，EQUALVERIFY 拒绝 |
| 传入合格新描述，但实际输出金额不同 | PC 239，EQUALVERIFY 拒绝 |
| 无匹配延续候选 | PC 245 后 EVAL_FALSE_IN_STACK 拒绝 |
| 两组参数次序颠倒 | PC 95，EQUALVERIFY 拒绝 |
| 删除空数组槽位 | PC 18，INVALID_STACK_OPERATION 拒绝 |

### 为什么不能把 PartialHash 当完整脚本身份？

以下是本地**实际观察到的输入边界**，不是官方推荐序列化方案、SHA-256 碰撞或新合约功能。常规基线把固定 256 字节程序全部作为已哈希前缀；额外探针让描述改用 192 字节前缀 + 64 字节后缀，或未分段的完整后缀。

```text
旧完整脚本 = 前缀 P + 后缀 S
新完整脚本 = 前缀 P + 后缀 S′  （可执行字节不同）
                 ↓
金额相同、总 Size 相同、描述中的 PartialHash(P) 相同
                 ↓
父交易核对：确认旧脚本确实是 P + S
新输出绑定：确认新脚本确实是 P + S′
                 ↓
两段来源各自真实 ≠ 新旧完整脚本相同
本地旧脚本仍接受；源码没有在此比较 S 与 S′ 相同
```

两个探针只改**候选新输出**脚本中一个可执行字节，旧输出的官方脚本不动：同为 256 字节，位置 245 从 `OP_1` 改为 `OP_0`。Node crypto 确认两个完整脚本哈希不同；父描述和新描述分别与实际合成交易绑定，所有脚本续算哈希也与完整哈希一致。它们依然经过 PC 95 / 206 / 212 / 239 并被接受。

对照例：192 字节分段但新旧脚本完全相同，会接受；把全程序 256 字节纳入 PartialHash 时，同一后缀字节修改会改变 PartialHash，在 PC 206 拒绝。未分段探针则用空前缀状态和完整脚本后缀，不能误读成 `00` 字节哈希；本 SDK 接受空状态，编码与重建均独立核对。

**结论边界：**这证实在本 SDK / 固定字节码 / 所测输入下，相同 Value / Size / PartialHash 不保证完整脚本相同，不能因此宣称生产安全。源码缺少新旧后缀相等或固定分段约束，是与本现象相符的源码解释；仍需官方确认期望布局并在官方节点 / debugger 重现，不能宣称全网可利用或根因已全面审计。未执行修改后新脚本的下一次花费，也未部署真实合约。

### 测试工具与证据完整性

- [验证脚本](scripts/verify-official-clone.mjs) 保存最终 `output/clone-vm/2026-12-18T10-02-29-110Z/` 的 14 份合成夹具、逐指令轨迹与 `results.json`。
- [独立核对脚本](scripts/audit-clone-vm-evidence.mjs) 退出 0，用 Node crypto 核对完整脚本、父 TXID 和实际输出承诺，并检查全部 14 组轨迹；这是夹具复核，不是再跑 14 次 VM。
- 首轮 `10-01-27-492Z` 保存 11 场景：追踪格式器错误使用 Opcode.toString，漏记 push-data 检查点；两个负例错误名预期也需改成 SDK 的准确名称。只修本地记录 / 预期后另存最终重跑；没有改 SDK、官方源码、flags 或产物。初轮的非预期接受仍复现，不把两轮相加成 25 个不同测试。
- 汇总见 [2026-12-18-clone-vm.json](evidence/2026-12-18-clone-vm.json)。本轮无 Docker / Compiler / debugger / API / 钱包 / 签名 / 广播 / Compose / migration。

```bash
node utxo-compiler/scripts/verify-official-clone.mjs  # 当前因两个非预期接受退出 1
node utxo-compiler/scripts/audit-clone-vm-evidence.mjs  # 复核已保存证据，退出 0
```

**下一步：**保留原版反例，向官方核对完整脚本身份 / 分段策略并验证官方运行环境；不擅自改后缀规则或把兼容修改当官方原文。

**口述版：**“Clone 的常规同值延续测试符合预期，但边界测试发现：部分哈希相同，不代表完整脚本相同。两个新脚本改变了可执行后缀，旧脚本仍在本地 SDK 中接受，所以还不能把这个示例当成已通过完整安全验证。官方原文没有改，证据已保存，待官方复核。”

## 11. 原版官方 debugger 对照：执行完不等于验收通过（18 Dec）

### 先理解这次在比较什么

[官方 debugger 指南](https://docs.utxocompiler.com/how-to-debug-a-contract)说明它是**本地 BVM simulator**，不是节点；`--debug` 会先重新编译，`settxfile` 注入交易上下文。本轮使用原版 v1.0.0 二进制，没有挂载此前的实验补丁，也没有改官方 Clone 原文。每次 debugger 编译出的 256 字节程序都与前轮完全相同。

**“进程退出 0”“程序执行结束”“SDK verify 接受”“节点接受交易”是不同层次，不能画等号。**

```text
同一份旧官方 Clone 程序 + 合成父交易 / 新输出描述
          ↓ 在两个本地运行时比较，不是网络交易
          ├─ 使用已哈希前缀（256 / 192 字节）
          │    SDK：可走完旧来源与新输出检查
          │    原版 debugger：PC 95 父来源比较失败 → 尚未检查目标后缀
          │    不能解读成“原版正确拦下后缀修改”
          │
          └─ 完整脚本放 SuffixData，前缀为空（诊断输入）
               相同金额：原脚本 / 修改后缀，两例均执行到结尾
               SDK：最终主栈 [01]，verify 接受
               debugger：最终主栈 [01, ffffffffffffff]
                       ↑ 最右项是栈顶，多了一项
               不能把 execution finished 当成同一套验证策略通过

金额反例：10000 改 9000 raw units → 两运行时均在 PC 212 拒绝
节点的真实交易验收：未执行，不能由上图推定
```

### 五组实际结果

| 对照案例 | SDK 1.0.31 / 默认 flags | 原版官方 debugger |
| --- | --- | --- |
| 256 字节前缀、原脚本正例 | 接受，主栈 `01` | PC 95 父来源检查失败，未到后续目标 |
| 192 字节前缀、改候选后缀 | 非预期接受 | 同样 PC 95 提前失败，不能归为后缀被拦下 |
| 未分段、原脚本正例 | 接受，主栈 `01` | 无执行错误，cursor PC 247；主栈多一项 |
| 未分段、改候选后缀 | 非预期接受 | 无执行错误，cursor PC 247；主栈多一项 |
| 未分段、候选金额错误 | PC 212 拒绝 | PC 212 拒绝 |

五个 debugger 进程均退出 0，但其中三个有脚本执行错误；所以进程退出码不是合约判定。比较命令本身退出 **1**，保留两个 SDK 非预期接受和运行时差异；不是 5/5 合约通过，也不新增成前轮之外的 5 个独立场景。

### 运行与解释边界

- **调用传输适配：**原版 CLI 的全函数提问分组按输入原样追加。本地工具向它输入原始 ABI 的 `ctx12 → pre17` 共 29 项，并逐字节核对初始栈；不把 prompt 标签当最终 ABI 顺序，也没有修复 CLI。函数顺序依据[官方调用指南](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#public-function-execution-order)。
- **结束语义差异：**SDK 在 chunk PC 245 的 `OP_RETURN` 结束，主栈只剩 `01`；原版 debugger 的最终 cursor 为 247，并多出末尾七个 `ff` 字节的栈项。产物在 `OP_RETURN` 后确有这个 padding push；这是观察到的结果差异，尚未逐步确认其内部根因。不能把源码字节位置 245 的变更，混同于 chunk PC 245。
- **验证策略未对齐：**SDK flags 870366 包含 CLEANSTACK（最终主栈要求）；未确认 debugger 使用等价的终止 / 最终栈规则。未分段案例执行完成，并不证明官方节点也接受。分段案例的 PC 95 差异也未在本轮定位完整根因。
- **历史结果解释校正：**原始 `results.json` 的 `runtimesAgree` 只是“SDK 判定是否等于 debugger 单一真值栈谓词”；false 不能解读为 debugger 明确拒绝目标修改。新增审计摘要分别记录提前失败、执行完成和栈形差异；原始日志未覆盖，后续记录器字段也已改成分开呈现。
- **资源 / 范围：**5 次 SDK 重放 + 5 次原版 debugger，另一次容器核对二进制身份，共 6 个顺序、自动移除的无网络容器，各限 1 CPU / 128 MiB。未启动项目、Compose、migration，未使用节点、链 API、钱包、签名、部署或广播。

```bash
node utxo-compiler/scripts/compare-clone-debugger.mjs  # 本轮退出 1
node utxo-compiler/scripts/audit-clone-debugger-evidence.mjs
# 保存证据核对 5/5，退出 0；不重跑 VM，也不代表合约通过
```

原始日志与合成夹具：`output/clone-debugger/2026-12-18T10-36-53-559Z/`。[分层判定摘要与哈希](evidence/2026-12-18-clone-debugger.json)。

**下一步：**原版对照已做，但尚无等价验证结论。保留本地复现材料，待官方确认分段与运行时语义，或在取得可验证的官方节点环境后做独立离线验证；这些都不是本轮已完成项。当前不擅自改合约、补丁或广播。

## 12. 正例追踪：定位 PartialHash 与 OP_RETURN 差异（19 Dec）

本轮只重复**两个新旧脚本完全相同的正例**，不增加改脚本、权限绕过或其他对抗案例。依据[官方单步 / 栈检查指南](https://docs.utxocompiler.com/references/debugger_user_manual)，同时记录 SDK 与原版 debugger 的 PC（指令位置）、主栈与辅助栈，比较同一位置的值。官方 `.ct`、二进制和编译出的 256 字节程序身份均未变。

### A. 父交易检查失败：错误值更早已出现

```text
原脚本正例：256 字节全程序前缀，后缀为空
       ↓ cursor PC 68：两边参数、主栈、辅助栈完全相同
执行 PC 68：OP_PARTIAL_HASH（从中间状态续算脚本哈希）
       ↓ cursor PC 69：首次观察到不同值
SDK：结果等于完整旧脚本 SHA-256
原版 debugger：得到另一个值
       ↓ 此不同值继续参与重建父交易
PC 95：重建父 TXID 与当前 input 引用不一致 → debugger 拒绝
       ↑ 这里是发现不一致的位置，不是最早产生不一致的位置
```

SDK 结果 `edefd1d4…883c8a2c` 等于原脚本完整 SHA-256；debugger 为 `154c7b3e…1152a1fd`。两者均保存完整值于证据，不是哈希碰撞研究。debugger 的结果精确匹配 16 Dec 已记录的发布版行为模型；因此这次正例轨迹把此前内建函数诊断与 Clone 的 PC 95 失败联系起来。模型不是拿到的官方 C++ 源码，不能称为恢复完整源码或已修复。

### B. 末尾多一项：OP_RETURN 后仍处理 padding

未分段正例将完整脚本放在后缀，使用空前缀状态，仅作为相同脚本的诊断控制，不宣称这是官方推荐部署布局。

```text
同一正例，经过父来源 / 新输出检查
       ↓ cursor PC 246：两边主栈均为 [01]
       │ 已经过 chunk PC 245 的 OP_RETURN
       ├─ SDK：结束脚本执行，主栈保留 [01]
       └─ 原版 debugger：仍可执行 PC 246 的末尾数据 push
                         ↓ cursor PC 247
                    [01, ffffffffffffff]
                         ↑ 多出一项不是金额，不是新增 UTXO
```

未分段正例有 **172 个可对齐的不同 cursor 位置**，主栈与辅助栈全部一致；debugger 的额外 cursor 247 才多出尾部数据。SDK 本地 `interpreter.js` 的 `OP_RETURN` 分支与执行循环也支持上述观察；这是该版本 / flags 下的结果，不是已确认全网节点规则。19 Dec 的逐步观察补足了前节“尚未逐步确认”的证据，未改写 18 Dec 原始日志。

### 计数、工具和范围

| 项目 | 实际结果与含义 |
| --- | --- |
| 新执行 | 两次 SDK 正例重放、两次原版 debugger 会话；不是两种新合约，也不把它们加到前轮 14 个不同场景里 |
| 带前缀正例 | 97 份原始快照，60 个不同 cursor 可对齐，39 处一致；首个不同 cursor 为 69，对应刚执行 PC 68 |
| 未分段正例 | 248 份原始快照，173 个不同 debugger cursor；172 个可对齐位置一致，额外位置 247 有尾部数据 |
| 采集命令 | 退出 0 表示轨迹采集完成，不表示两个运行时兼容通过 |
| 保存证据审计 | 2/2 控制轨迹核对一致，退出 0；不再运行 VM，不是合约验收通过 |

CLI 在结束 / 错误后会保留重复 cursor，不能把原始快照或 step 请求数当作独立指令 / 测试数量。首次审计工具语法检查发现异步回调缺少 async；只修记录工具后检查与审计通过，没有为此重跑容器或归因于 Compiler。后续采集工具把 bytecode 显示窗口缩为 1，减少日志；本轮原始日志未覆盖。

```bash
node utxo-compiler/scripts/trace-clone-runtime-controls.mjs
node utxo-compiler/scripts/audit-clone-runtime-controls.mjs
```

轨迹在 `output/clone-runtime-controls/2026-12-19T08-28-22-451Z/`；[19 Dec 诊断证据与身份哈希](evidence/2026-12-19-clone-runtime-controls.json)。两个容器顺序运行、无网络、只读根文件系统、各限 1 CPU / 128 MiB，均已确认自动移除。没有使用实验补丁、全项目、Compose、migration、节点、API、真实钱包、签名、部署或广播。

**可供官方复核的具体问题（尚未发送）：**同一原版 v1.0.0 / commit `c77cbc151677cb16ddf96ae71457ff8e1ad49210`，非空中间状态的 OP_PARTIAL_HASH 在 PC 68 与 SDK / 完整脚本哈希不同；未分段正例在 OP_RETURN 后仍处理 padding。请确认这两处模拟器行为、对应源码或修正版，以及应使用的终止 / 最终栈策略。此请求不把本地结果宣称为网络漏洞。

**学习结论：**最先报错的检查，不一定是问题最早出现的位置；先比较相同输入下的中间结果，再谈修复。当前是“差异已定位”，不是“工具已修好”；需官方确认或可验证的对应源码 / 修正版才能继续等价验收。

## 13. 官方复核说明与最小附件已准备（19 Dec，未发送）

已整理[可直接发给技术人员的说明](CLONE-OFFICIAL-REVIEW.md)，保留版本 / commit 未确认所属 repo 的边界、两个正常输入的差异图、具体问题，以及 Linux 原版 CLI 的复现步骤。说明是复核草稿，不是官方回复或修复结论。

本地附件为 `output/clone-official-review/2026-12-19T08-38-19-615Z/clone-original-debugger-review.zip`，**10 个白名单文件、10786 字节**：原文、说明、诊断摘要，两个正例各自的 context / stdin / observed，以及 SHA256SUMS。ZIP 不含整个仓库、原版二进制、实验补丁、真实钱包或修改脚本的对抗案例；接收方需自行取得并核对原版 Linux 发布包。

```text
相同的原脚本正例 + 已保存的执行上下文
             ↓ 原版 debugger 的两个功能差异，见第 12 节图
非空前缀：哈希结果不同 → 后续父 TXID 核对失败
空前缀：检查值相同 → OP_RETURN 后继续压入尾部项
             ↓ 将对应输入与观察值交给官方核对
需要官方解释 / 源码或修正版；准备附件本身不会修好工具
```

运行 `node utxo-compiler/scripts/prepare-clone-official-review.mjs`：5/5 **打包内容检查组**通过，退出 0。检查源码 / 二进制 / 历史轨迹身份、两个原程序同金额正例、29 字段与上下文、文件校验与白名单、ZIP 解压字节一致。不是 5 次 VM 验证，打包后的 stdin 本轮未独立重跑。

ZIP SHA-256：`ba01a9cb5142017f9bbea94d6894b402611806ddb56b46c648be52c695695000`。[准备与内容检查证据](evidence/2026-12-19-clone-official-review.json)。本轮没有运行 Docker / Compiler / VM、访问网络、启动项目、migration、操作钱包或发送技术消息；需用户自行确认是否转交附件。
