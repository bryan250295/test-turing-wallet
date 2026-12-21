# 官方 Counter 教程解读

资料核对：2026-12-15。正式来源：[Tutorial 2: Counter](https://docs.utxocompiler.com/tutorials/tutorial-2-counter)、[Overview](https://docs.utxocompiler.com/overview)、[Write a Contract](https://docs.utxocompiler.com/how-to-write-a-contract)。官方机制与实际执行结果分开记录：15 Dec 后续实测中，Tutorial 2 原文编译失败，另一份官方 boilerplate 原文编译成功且离线 JS VM 4/4 符合预期；内置 debugger 未验通。完整证据与限制见下方“15 Dec 本地执行记录”，没有链上部署。

**16 Dec 更新：**经用户授权，另建最小兼容版，仅补固定长度构造参数声明。编译成功，6/6 离线 JS VM 场景符合预期；官方原文保留且仍复现失败。后续已定位 debugger 错把 midstate 当普通数据重新哈希的路径，但仍未修复，需对应官方源码 / 修正版；暂不推进下一课。详见下方两个 16 Dec 独立记录。

## 官方 Counter 在教什么？

Counter 是官方用来说明“交易级状态约束”的示例。重点不是替普通转账计数，而是先证明旧 count 来自真正被花费的输出，再检查匹配模板的新输出 count 必须等于旧值 +1，并把这些描述绑定到交易实际输出。

```text
正在花费的旧输出
        ↓ getCountFromPreTX(pretx)
读取该输出状态，重建父交易 TXID
必须匹配当前 input 引用的父交易
        ↓ 旧状态来源通过验证
verifyCurrentTX(ctx)
检查匹配模板的新输出：新 count = 旧 count + 1
        ↓
重建输出数据的哈希
必须匹配 BVM.outputsHash（实际交易输出的承诺）
        ↓
确认存在有效的状态推进分支
脚本条件通过；完整交易仍须满足网络其他规则
```

以上是官方两个函数及其检查的白话对应图，不是新增业务模型或执行证据。官方示例的 `PreTX` 使用 `Input[3]` / `Output[3]` 描述，`CurrentTX` 使用 `Output[3]`，并遍历这些槽位；不能用本地单输入 / 单输出的简化实验替代它。

## 16 Dec ABI 实读：PreTX / CurrentTX 到底交了什么？

**调用工具提交的是“需要被核对的数据描述”；BVM 提供的是“当前执行所绑定的交易依据”。**本例先把父交易描述重建成 TXID，与当前 input 引用的父交易比较；再把新输出描述重建成哈希，与实际交易输出承诺比较。不是 Compiler 自己去 API 取数据，也不是相信调用者写下的 count。

资料核对日期 2026-12-16：[官方 Tutorial 2 的 Contract Structure / Key Function Analysis](https://docs.utxocompiler.com/tutorials/tutorial-2-counter)、[官方 Counter boilerplate 原文](https://docs.utxocompiler.com/boilerplate-contracts/counter)、[Deploy / Call 的 Stateful Calls / Public Function Execution Order](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract)、[BVM 对象与上下文](https://docs.utxocompiler.com/references/builtin-objects)。下面的字段实例来自本地已有的 **boilerplate 原文编译产物**，不是编译失败的 Tutorial 2 产物，也不是自定义 Counter。

### 1. 两条数据来源怎样会合？

```text
调用工具先持有父交易，并构造当前交易的新输出
       │ 将资料按官方结构整理、编码为解锁参数
       ├─ PreTX：父交易头部资料、输入记录、解锁脚本摘要、输出描述
       └─ CurrentTX：本次交易的输出描述
                         │ 这些数据仍需被验证，不能仅凭调用者声明相信
                         ▼
getCountFromPreTX(pretx)                 BVM.unlockingInput
读取所花费输出的旧 count                当前执行 input 的 txid / vout / sequence
重建父交易 TXID ─────── 必须相同 ─────── 引用的父 TXID
          │ 已核对的旧 count / 脚本信息经 alt stack 交给下一阶段
          ▼
verifyCurrentTX(ctx)
对匹配模板的输出检查：新 count = 旧 count + 1
重建全部描述输出的哈希 ── 必须相同 ───── BVM.outputsHash
                                        当前交易实际输出的承诺
          ▼
相关脚本条件满足；不等于本地样本已获网络接受
```

这张图是官方机制说明；**本课运行时，右侧上下文由 SDK 的 Transaction 对象计算**。读取的 `.context.txt` 只是历史 debugger 用的模拟输入，本次不拿它当验证权威，也没有运行 debugger。真实网络执行时的上下文由执行环境提供，不能让调用者通过另写一份 context 就替换实际交易。

调用工具必须先持有父交易资料；官方上述流程没有规定唯一的取数 API。本次直接读已有本地合成样本，没有 API 请求。不能由此推导出真实应用永远不需要取父交易资料，或 Compiler 会自动下载它。

### 2. PreTX：17 个参数项，不是整笔 raw transaction 原样压栈

这里的“项”指解锁脚本压入的一个数据值；序号是 **PreTX 组内顺序**，不是交易 output index。结构体名称及字段名保持官方拼写。

| 组内项 | 字段 | 本例载荷 / 含义 |
| --- | --- | --- |
| 1 | `pretx.VLIO` | 16 字节：version、locktime、输入数、输出数各 4 字节；本地 SDK 交易头的前 16 字节 |
| 2 | `pretx.Inputs[0].Data` | 40 字节：该父交易的 input 0 的 txid 32 + vout 4 + sequence 4；不是当前交易的 input |
| 3 | `pretx.Inputs[1].Data` | 第二个父输入槽位；本样本不存在，仍压入空值 |
| 4 | `pretx.Inputs[2].Data` | 第三个父输入槽位；本样本不存在，仍压入空值 |
| 5 | `pretx.UnlockingScriptHash` | 32 字节：父交易输入解锁脚本的聚合承诺；不是本次解锁脚本本身 |
| 6 / 10 / 14 | `pretx.Outputs[i].Value` | i = 0 / 1 / 2；输出金额，本样本非空项为 8 字节小端 raw units |
| 7 / 11 / 15 | `pretx.Outputs[i].LockingScript.SuffixData` | 对应脚本的后缀；本样本 output 0 为 9 字节状态 push |
| 8 / 12 / 16 | `pretx.Outputs[i].LockingScript.PartialHash` | 对应前缀的 SHA256 中间状态；本样本 output 0 为 32 字节，不是 TXID |
| 9 / 13 / 17 | `pretx.Outputs[i].LockingScript.Size` | 对应完整脚本的字节长度；本样本非空值 329，用 ScriptNum 编为 `49 01` |

每个输出是 **Value → SuffixData → PartialHash → Size** 四项，三个输出槽位共 12 项。父交易未使用的输出槽位每个仍保留四个空 push。`PartialHash` 的作用是续算完整脚本哈希，不是用中间状态代替任意新脚本。

**本地 SDK 观察，不推广为所有链 / 版本的 raw transaction 格式：**`tbc-lib-js 1.0.31` 对本样本 version 10 的 `newTxHeader()` 形成 112 字节：16 字节 VLIO + 32 字节输入承诺 + 32 字节解锁脚本承诺 + 32 字节输出承诺；对它做双 SHA256，与当前 input 引用的父 TXID 内部字节相同。普通 raw transaction 的全部字节没有直接作为这 17 项传进去；部分信息已经用摘要表示。

### 3. CurrentTX：12 项，描述本次交易输出，不是“只有新 count”

| 组内项 | 字段（i = 0 / 1 / 2） | 本次正确推进样本 |
| --- | --- | --- |
| 1 / 5 / 9 | `ctx.Outputs[i].Value` | output 0 为 10000 raw units；8 字节小端，不是 TBC 显示金额 |
| 2 / 6 / 10 | `ctx.Outputs[i].LockingScript.SuffixData` | output 0 为 `08 + uint64LE(2)`，包含新状态；不是单独一个数字 2 |
| 3 / 7 / 11 | `ctx.Outputs[i].LockingScript.PartialHash` | output 0 保持经检查的代码前缀中间状态 |
| 4 / 8 / 12 | `ctx.Outputs[i].LockingScript.Size` | output 0 的完整脚本长 329；其余输出槽位四项均为空 |

**样本旧状态 1 → 新状态 2 是官方固定初值 boilerplate 的离线实例。**不是地址付款次数，也没有 Alice / Bob 收款归零或拆分找零语义。这里金额不变、单个实际输出、无手续费，只是既有测试样本布局，不能当作官方所有交易的限制。

### 4. 为什么要 CurrentTX 在前、PreTX 在后？

官方本例两个公开函数按源码顺序执行，不是任选一个入口。因此第一次要消费的 PreTX 组最后压入，先放到栈顶附近；**组内字段顺序不反转**。

```text
解锁脚本写入顺序：
  CurrentTX 的 12 项 → PreTX 的 17 项
          ↓ 执行锁定脚本前（示意，省略组内栈操作）
  栈顶附近：PreTX 组       ← 第一阶段先处理
  栈底附近：CurrentTX 组   ← 第二阶段再处理
          ↓
  getCountFromPreTX → alt stack 保存核对后的状态 → verifyCurrentTX

不是：把 PreTX 组内部 17 个字段倒过来。
不是：只给一个函数的数据就能完成整个 Counter 验证。
```

编译产物中的数组下标呈现为 `[0x00] / [0x51] / [0x52]`；本课只对照已核实的三个槽位 0 / 1 / 2（小整数脚本 token），不能把 0x51 当成第 81 个输出。检查脚本对这三个值做限定映射，不是通用 ABI 解析器。`Input.Data` 在 JSON 标为 `__compound__`，其内部 32 + 4 + 4 的布局还需结合官方 `.ct`，不能只凭这个类型名猜出全部编码。

### 5. bytes、push 和类型：不要统一当成普通整数

```text
本样本 Value = 10000 raw units：
  载荷 10 27 00 00 00 00 00 00（8 字节）→ 数据 push 编码后写入解锁脚本

本样本 Size = 329：
  载荷 49 01（2 字节 ScriptNum）          → push 长度 02 + 49 01

本样本 count = 2：
  状态脚本后缀 08 + 02 00 00 00 00 00 00 00

不存在的槽位：空载荷 → OP_0 空 push，不能直接删掉这一项。
```

载荷长度不包含外层 push 指令。ABI 中 `Value` 与 `Size` 都标为 `number`，但本例前者参与交易金额序列化，后者是脚本长度参数，实际字节不能机械统一；以官方代码及固定版本 SDK 验证为准。状态后缀中的 `08` 是内嵌脚本的 push 长度，不是 count 的值。

### 6. 本次已执行的验证与边界

复现：`node utxo-compiler/scripts/inspect-counter-abi.mjs`。

- **5/5 结构 / 承诺检查：**公开 ABI 与结构字段；17 + 12 项模板映射；载荷长度 / 小端状态 / 空槽位；父交易 TXID 重建；当前输出承诺和上下文与实际 SDK Transaction 一致。
- **6/6 新 SDK VM 重放：**旧样本正确 1→2 接受；跳号在 chunk 245、伪造父状态在 104、虚报新输出在 272 拒绝；交换参数组在 104 拒绝；删掉 18 个空项、只剩 11 push 时，在 25 以 `SCRIPT_ERR_INVALID_SPLIT_RANGE` 拒绝。位置仅适用于该固定字节码，不是稳定 ABI。
- VM 为 `tbc-lib-js 1.0.31`，flags `870366`。两个新增 ABI 负例没有修改合约，只改变本地提供参数的方式。旧样本文件逐项核对 SHA256，前后未变；结果写入新目录，不覆盖历史日志。
- 这是本地教学检查器，不是官方提供的编码 SDK；没有新编译、Docker、debugger、实验补丁、API、钱包、签名、广播或 migration。只重放合成、未签名、无手续费交易，不证明网络接受，也不是完整安全审计。

输出：`output/counter-abi/2026-12-16T08-07-44-692Z/results.json` 与逐项 `field-map.md`；可追踪摘要：[2026-12-16-counter-abi.json](evidence/2026-12-16-counter-abi.json)。SDK 实现参考：[newTxHeader / TXID](https://github.com/TuringBitChain/tbc-lib-js/blob/main/lib/transaction/transaction.js)、[BVM 上下文计算](https://github.com/TuringBitChain/tbc-lib-js/blob/main/lib/script/interpreter.js)。这些网页链接是源码参考，本课实际运行并记录的是本地安装的 1.0.31，不宣称它与 main 的所有内容逐字相同。

**口述版：**“我交上去的旧交易和新输出资料都要有依据。旧资料算出的 TXID 要对上当前 input 引用；新资料算出的输出哈希要对上实际交易。ABI 只负责说明资料怎么排，Counter 脚本才负责核对。”

**后续计划（未执行）：**在用户选择后，按官方另一个合约继续学习；或将本课字段图用于逐指令阅读已有 Counter。官方源码取得后再复核实验 debugger 修复。本课没有开始自定义业务或链上部署。

## 逐项对应官方代码

### 规则到底在什么时候写入？（15 Dec 问答与代码核对）

按官方 [Deploy / Call](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract)，**钱包 / SDK 在构造新交易输出、设置 locking script 时，把已编译的规则和实例状态放进去；不是节点发现 count 后再追加 Counter。** Compiler 预先生成脚本模板，不要求每次创建输出都重新编译。该输出以后被花费时，节点才执行它已有的脚本。

```text
开发者选用 Counter，Compiler 已生成模板
        ↓ 钱包 / SDK 构造部署交易的输出
设置 locking script = Counter 代码 + 初始状态 ← 规则在这里写入
        ↓ 该输出以后被花费
节点执行旧脚本，检查父交易、新 count 与实际输出
        ↓ 要延续此 Counter 状态
钱包 / SDK 仍须构造符合旧规则的新输出，不能只检查却省略所需输出

普通 P2PKH 输出 → 花费时执行 P2PKH；不会自动插入 Counter
```

**本项目静态代码观察，不是官方产品部署结论：** `wallet/src/pages/WalletPage.tsx` 的 FT 转账入口调用 Turing Wallet 的 `FT_TRANSFER`，此入口没有装载 Counter 编译产物。`utxo-compiler/scripts/verify-counter.mjs` 则读取历史自定义 `output/counter.json`，通过 `stateScript(count)` 和 `addOutput` 在合成交易里写入脚本，再用本地 VM 验证；它不广播。对 `wallet/src`、`backend/src`、`shared`、Compose 及相关 package 入口的查找未发现接入这些实验文件。由此只能判断本仓库已检查的应用入口未接入本实验，不能证明外部钱包、某个链上输出或全网没有使用 Counter。本次未运行测试或发起交易。

因此，“当前普通流程没有选用 Counter，就不用额外写入 Counter”是对的；但“所有流程只需检查执行，不需构造新脚本”不对。创建任何新输出都需要设置它的脚本；调用已有 Counter 还必须满足其对新输出的约束。

| 官方函数 / 表达式 | 检查内容 |
| --- | --- |
| `getCountFromPreTX(pretx)` | 用当前 input 的 vout 定位旧输出、提取旧 count，并验证所提供父交易的 TXID |
| `EqualVerify(txid, preTXID)` | 重建结果必须匹配当前 input 引用的父交易，不能任意编造旧状态 |
| `verifyCurrentTX(ctx)` | 遍历新输出；对匹配脚本模板的输出检查代码相关信息及 count 递增 |
| `EqualVerify(pre_count_copy + 1, ctx_count)` | 强制新 count 为旧 count +1 |
| `EqualVerify(outputs_data, BVM.outputsHash)` | 输出描述计算所得哈希必须与实际交易输出承诺相同 |
| `Return (time < 3 == 1)` | 按教程解释，确认至少存在一个有效的推进分支；不是在这里证明唯一延续输出 |

来源：官方教程的 Contract Structure、Key Function Analysis 与 Beginner Pitfalls。对底层实现或版本差异若没有官方依据，不推断其行为。

## 官方说明的正反路径

- 正确推进：父交易验证通过，新 count 为旧值 +1，输出哈希匹配，相关脚本条件通过。
- 跳号：例如旧值直接 +3，在递增比较处失败。
- 伪造父交易：提供的数据不能重建正确 TXID，在父交易一致性检查处失败。

这些是官方文档描述的场景，不是本次新执行的测试。

## 不得从教程推导的业务含义

官方 Counter 教程没有把 count 定义为 Alice 的付款次数，也没有规定 Bob / John 收款后自动从 0 开始。不得把 count 解释为地址全局交易次数、UTXO 身份编号，或 TBC 普通转账自动附带的字段。它是本合约示例要验证的状态。

教程将权限签名、时间窗口等列为可继续扩展的方向，不代表原示例已经实现。只有用户明确要求时才另行研究扩展，不能用自拟业务替代官方教学。

## 编译与验证边界

### 官方源码副本准备（15 Dec 早前；后续执行见下一节）

[contracts/official/tutorial-counter.ct](contracts/official/tutorial-counter.ct) 保存官方 [Tutorial 2: Counter](https://docs.utxocompiler.com/tutorials/tutorial-2-counter) 的完整代码块，129 行；已自动逐字核对与当日网页一致，只统一末尾换行。以一个末尾 LF 规范化后的 SHA-256 为 `0f1ad6a6ec29dfe42aa9632223a8ac71df359b5f669f33d5ea335980ee7fe459`。没有更改逻辑、添加付款含义或覆盖历史自定义源码。

注意官方 [Counter boilerplate](https://docs.utxocompiler.com/boilerplate-contracts/counter) 是另一份示例：结尾为 `Push(0x0100000000000000)`，示例固定状态为 1；本课 Tutorial 2 结尾为 `Push(self.count)`，保留实例参数。二者不能混称同一个逐字原本，更不能推导出所有 UTXO 初始 count 都是 0 或 1。

早前准备时，两个 Docker context 均无法连接 daemon，因此当时只完成原文逐字校验。后续用户授权本地实验后，Docker 已可连接；实际结果如下，不能把早前的“待执行”或历史实验结果当作本轮结论。

### 15 Dec 本地执行记录：两个官方版本必须分开

**结果先行：Tutorial 2 原文未编译通过；官方 boilerplate 原文编译成功，生成 329 字节脚本，完整脚本在 tbc-lib-js 1.0.31 默认 flags 下 4/4 离线场景符合预期。内置 debugger 的父交易检查未通过，不能说官方 debugger 或测试网验收完成。**

两份源码均从对应官方网页提取并逐字核对，只规范末尾 LF，没有添加构造参数声明或修改合约逻辑。编译器为官方 [Downloads](https://docs.utxocompiler.com/downloads) 的 v1.0.0，包 SHA-256 为 `09fe5ed89e8334413464395a4f1eb872f51ee87b0ea0d8cb9be187e1ce8d6490`，实际报告 commit `c77cbc151677cb16ddf96ae71457ff8e1ad49210` / target `TBC_3.1.1`。使用既有隔离镜像，禁用网络、只读根目录、1 CPU / 128 MiB；未重建镜像、启动 Compose / migration 或连接钱包。

| 官方来源 | 实测结果，15 Dec 2026 |
| --- | --- |
| `contracts/official/tutorial-counter.ct`，Tutorial 2，129 行 | `--asa` 退出 1：2 errors、31 warnings；第 129 行 `Push(self.count)` 缺少 fixed byte length declaration。没有生成 JSON，也就没有运行这一版本的脚本测试。 |
| `contracts/official/boilerplate-counter.ct`，官方 Counter boilerplate，131 行 | `--asa` 退出 0，31 warnings；状态后缀固定为 `080100000000000000`，两个 ABI 函数符合原文。不是悄悄修正 Tutorial 2。 |

boilerplate 源码 SHA-256：`cbb4ea81732128ede3e19542b8e54d6fe5a6d9de39b2fa8cff44d7b35e33cfc9`。编译后完整脚本 SHA-256：`e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9`。测试中的新实例仅按官方 [Deploy / Call](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract) 的状态布局替换后缀，保持代码前缀不变；没有编辑 .ct 或增加业务规则。

```text
本地合成父交易：Counter 状态 1（本例固定值，不是所有 UTXO 默认值）
        ↓ 调用者提供 PreTX；脚本核对实际 input 引用
伪造旧状态为 3 → 父 TXID 核对失败 → 拒绝（实测）
真实旧状态 1
        ↓ 检查新输出状态与实际输出哈希
        ├─ 新状态 2、输出描述真实 → 通过（实测）
        ├─ 新状态 4（跳 +3）     → 递增检查失败（实测）
        └─ 声称新状态 2，实际为 4 → 输出哈希核对失败（实测）

以上仅是已安装 JS VM 的结果，不是内置 debugger 或链上接受证明。
```

| 离线场景 | 预期 / 实际 | 实际拒绝点（该产物的 chunk index） |
| --- | --- | --- |
| 真实 1 → 2 | 接受 / 接受 | 四个相等检查均通过 |
| 真实 1 → 4 | 拒绝 / 拒绝 | 245：count 递增比较 |
| 实际旧值 1，声称旧值 3、新值 4 | 拒绝 / 拒绝 | 104：父 TXID 核对 |
| 声称新值 2，实际输出为 4 | 拒绝 / 拒绝 | 272：实际 outputsHash 核对 |

测试使用合成 version-10 交易、每笔各一个实际输入 / 输出，其余官方数组槽位用空 push 补齐；这只是所选测试布局，不是合约新增的单输入 / 单输出规则。父 header、TXID、脚本 partial hash 另有确定性核对。默认 flags 为 `870366`，保留 minimal-data 检查；负例同时核对 `SCRIPT_ERR_EQUALVERIFY` 与具体拒绝位置，不能把早期编码错误导致的全部拒绝当作负例通过。

**测试编码修正记录：**首轮把 `Size: number` 按 4 字节编码，正例被 JS VM 的非最小数字编码检查拒绝。后续只修正测试序列化器：Size 用 SDK 的 canonical ScriptNum（329 为 `4901`），交易金额和 input 记录仍用原始定长字节；没有关闭默认 flags。官方源码不变。这个经验属于本次 SDK 实测，不宣称所有运行环境的默认策略都一样。

**内置 debugger 观察 / 未通过：**按官方 [Debugger Manual](https://docs.utxocompiler.com/references/debugger_user_manual) 启动 `--debug --asa`，选择 `getCountFromPreTX`，输入 17 个字段并加载相同 fixture 的 BVM context。实际在源码第 77 行 / PC 104 的父 TXID `EqualVerify` 报 `OP_VERIFY failed`；CLI 进程虽退出 0，诊断脚本明确退出 1。后续差分已定位：源码第 49 行 / chunk 77 的 `OP_PARTIAL_HASH` 对相同输入产生不一致的哈希，具体见下一节。不能把 CLI 退出 0 或 JS VM 通过当作 debugger 通过；不据此断言网络错误。

可复现命令（先让 Docker 可连接，复用既有编译镜像，不运行 Compose）：

```bash
node utxo-compiler/scripts/compile-official-counter.mjs
# 此次会因 Tutorial 2 编译失败而退出 1；另一份结果仍独立保存。
node utxo-compiler/scripts/verify-official-counter.mjs <本次输出目录>/boilerplate-counter/boilerplate-counter.json
node utxo-compiler/scripts/debug-official-counter.mjs <本次输出目录>/boilerplate-counter/boilerplate-counter.json
# debugger 当前未通过，诊断脚本退出 1；不计为成功测试。
```

本轮编译证据目录：`output/official/2026-12-15T09-45-51-042Z/`；包含各版本 `compile.log`、`results.json`、boilerplate 的 fixtures、`vm-results.json` 与 `debug-parent.log`。脱敏摘要：[evidence/2026-12-15-official-counter.json](evidence/2026-12-15-official-counter.json)。15 Dec 未修改 Tutorial 2；16 Dec 经授权另建兼容版，见下方独立记录。原文、日期及失败证据保留，不部署、不签名、不广播。

### 15 Dec 后续差分：不是修改 Counter 规则来让 debugger 通过

**已定位的运行差异：**在未修改的官方 boilerplate 中，`getCountFromPreTX` 第 49 行 / chunk 77 调用 `PartialHash`，其输入为旧脚本后缀、前缀部分哈希状态和完整脚本长度。调试器与 JS VM 在这条指令执行前的**整个主堆栈逐字节相同**；执行后，除了新产生的哈希，其他主堆栈元素仍相同。Node 自带 crypto 对完整 329 字节脚本的 SHA-256 另行核对，与 JS VM 一致，但与内置 debugger 不同。

```text
相同输入：代码前缀的部分哈希状态 + 状态后缀 + 总长度 329
                  │
                  ├─ JS VM PartialHash → e90c6d81…33bd4de9
                  │                      ↑ 相同
完整 329 字节脚本 ─┴─ Node SHA-256     → e90c6d81…33bd4de9

相同 PartialHash 输入
                  └─ 内置 debugger    → f2bc9ddb…6de2b40
                                           ↓
                         后续父交易重建使用不同的输出哈希
                                           ↓
                         父 TXID 比较失败（不是旧 count 被篡改）
```

这是 **v1.0.0 发布二进制的局部差分实测**，不是官方文档声称存在的通用行为，也尚未定位到 C++ 内部的具体错误行。没有修改官方源码、编译产物或 debugger 二进制。

| 对比项 | 实测 |
| --- | --- |
| `SuffixData` | `080100000000000000`，本例旧状态为 1 |
| `PartialHash` 输入状态 | `804865a92bc0643e2ce0edcda33cb4da7a88b36afba0f3065efb82ba1ca657a0` |
| `Size` | canonical ScriptNum `4901`，整数值为 329 |
| JS VM 与 Node 完整脚本 SHA-256 | `e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9` |
| debugger PartialHash | `f2bc9ddb8970f6a0a381928f11937449633ce3208722fa87e8ddffb976de2b40` |
| 十进制输入对照 | Size 输入 `329`（空槽输入 `0`）与原 hex 输入都得到相同的差异；这项输入表示并未解决问题 |

**排查范围：**初始字段字节已核对；`PartialHash` 前的整个主堆栈相同。旧 count 经 BinToNum 后的显示形式不同（debugger 显示八字节，JS VM 为最小数字编码），但数值都是 1；它不参与本次 PartialHash 的三个输入。父交易 input-record 的 SHA-256 在两边一致。首次观察到的哈希结果差异是 PartialHash，后续 outputs hash / 父 TXID 差异是其传播结果；没有把最终 TXID 失败误认成来源数据错误。

**当前处理 / 可继续学习：**保留官方合约，明确调用 `verify-official-counter.mjs` 在已安装 SDK VM 中进行本地验证；本轮重跑原来的 4 组仍为 4/4，不累加成新的 8/8。内置 debugger 保持“未通过”，不隐藏错误、不替换期望 TXID、不删除 EqualVerify、不修改余额或运行时 flags。官方工具的修复需要其源码 / 修正发布或官方确认；这次只准备复现资料，没有向外部提交 issue 或消息。

最小复现（全部使用合成交易，不需要真实 API、钱包或私钥）：

```bash
# 先按上一节生成官方 boilerplate 产物与 fixtures，再使用同一个产物路径。
node utxo-compiler/scripts/trace-official-counter.mjs <boilerplate-counter.json>
node utxo-compiler/scripts/trace-official-counter.mjs <boilerplate-counter.json> --typed-size
```

脚本验证官方源码及编译后代码 SHA-256、在官方支持的断点处检查主堆栈，并保存 `debug-parent-trace*.log`、`js-parent-trace.json`、`runtime-comparison*.json`。脚本退出 0 只表示**成功复现并核对差异**，绝不表示 debugger 接受了花费。可提交摘要：[evidence/2026-12-15-counter-debugger-comparison.json](evidence/2026-12-15-counter-debugger-comparison.json)。参考：[官方 Counter 原文](https://docs.utxocompiler.com/boilerplate-contracts/counter)、[Debugger Manual](https://docs.utxocompiler.com/references/debugger_user_manual)、[Deploy / Call 的状态布局](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract)。

### 16 Dec Tutorial 2 最小兼容版：已编译与离线回归

**本地兼容修改，不是官方原文或官方修复发布。**保留 [Tutorial 2 原文](contracts/official/tutorial-counter.ct)，另建 [contracts/compat/tutorial-counter-hex8.ct](contracts/compat/tutorial-counter-hex8.ct)。除了两行身份注释，仅在第一个验证函数前增加：

```python
    def __init__(count: hex8):
        self.count = count
```

依据是官方 [v1.0.0 发布包](https://docs.utxocompiler.com/downloads) 随附的 `doc/GRAMMAR_SPECIFICATION.md` 第 1 节和第 3.2 节：明确允许 `__init__`、带类型的参数和 `self` 赋值；同时原编译器诊断要求 `self.count` 有固定字节长度。**网页 Tutorial 2 本身没有这段声明**，当前网页语言规范也未明确列出 constructor；这段兼容代码由本地添加，是否被官方采纳尚未确认。`hex8` 的实际接受与产物形态由下述编译结果验证，不能说成官方教程逐字内容。

`hex8` 表示这里的实例状态使用 8 字节编码，不是“count 必须为 8”，也没有增加初值必须为 0 或 1 的规则。两个验证函数、结构体、父交易证明、递增比较和实际输出哈希规则均未修改。构造参数用于实例化脚本，不是第三个花费入口。

```text
官方 Tutorial 2 原文：Push(self.count)，未声明固定长度
        ├─ 保留原文 → v1.0.0 仍报 2 errors / 31 warnings
        └─ 单独兼容副本：只补 count: hex8 的构造声明
                         ↓ 编译成功，仍 31 warnings
             脚本代码前缀 + <self.count8> 占位符
                         ↓ 本地测试填实例状态（例如 5）
             08 + 0500000000000000（8 字节小端值）
                         ↓ 合成父交易保存旧状态 5
             调用原有两个验证函数检查真实父交易和新输出
                         ├─ 新值 6 + 描述真实 → SDK VM 接受
                         └─ 跳号 / 伪造来源 / 虚报输出 → 拒绝

这是兼容副本的本地编译 / VM 观察，不是网络部署或 debugger 通过。
```

**自动回归，16 Dec 2026：**`compile-tutorial2-compat.mjs` 锁定原文 SHA-256，并要求兼容源码必须等于“原文 + 上述声明 + 身份注释”；其他改动会直接失败。原文和兼容版分别编译，日志不混用。仍使用官方 v1.0.0、`--asa`、既有镜像、1 CPU / 128 MiB、无网络；没有启动 Compose / migration。

| 检查项 | 实际结果 |
| --- | --- |
| 原文重新编译 | 退出 1，2 errors / 31 warnings；仍是缺少 fixed byte length declaration |
| 兼容版编译 | 退出 0，0 errors / 31 warnings；不是无警告构建 |
| 花费 ABI | 仍是 `getCountFromPreTX(pretx)`、`verifyCurrentTX(ctx)`；构造参数另列为 `count: hex8` |
| 初值 1 的产物 | 329 字节；完整脚本逐字节等于此前官方 boilerplate；SHA-256 `e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9` |
| 三个正例 | `0 → 1`、`1 → 2`、`5 → 6` 均被 SDK VM 接受 |
| 三个负例 | `1 → 4` 在 chunk 245 拒绝；伪造旧状态在 104 拒绝；虚报新输出在 272 拒绝，均为 `SCRIPT_ERR_EQUALVERIFY` |

共 **6/6** 场景符合预期，保留 tbc-lib-js 1.0.31 默认 flags `870366`。另重跑原官方 boilerplate 的既有 4/4 仅作兼容性回归，不累加成新的 10 个独立场景。交易为本地合成、未签名、无手续费，没有 API 查询、钱包调用或广播。未重跑内置 debugger，也未修复已记录的 PartialHash 差异；初值 1 相同字节码尤其不能据此声称工具差异已解决。

**实例化编码注意：**此编译产物的 `<self.count8>` 占位符需替换成完整 push 编码：`08` + 八字节值。只填八字节而漏掉 `08` 会构造错误脚本。这是当前产物的实测格式，不自行推广到所有占位符类型。

```bash
node utxo-compiler/scripts/compile-tutorial2-compat.mjs
# 使用上一步实际打印的新目录，不与官方原文的产物混用：
node utxo-compiler/scripts/verify-official-counter.mjs \
  <新目录>/compat/tutorial-counter-hex8.json --tutorial2-compat
```

本轮最终证据目录：`output/tutorial2-compat/2026-12-16T03-09-06-645Z/`，含两份 `compile.log`、`compile-results.json`、`compat-artifact-checks.json` 及兼容版 `vm-results.json` / fixtures。兼容源码 SHA-256：`f5a29ccfac04157740715e55f6d1bc005d1225ed746dc2521e803bc650b2027e`。摘要：[evidence/2026-12-16-tutorial2-compat.json](evidence/2026-12-16-tutorial2-compat.json)。随后用户要求先处理 debugger，ABI 学习暂不推进，见下一节；不自动开展部署或业务扩展。

### 16 Dec debugger 续算路径定位与修复阻塞

**进一步诊断完成，工具尚未修复。**15 Dec 只能定位到 PartialHash 的结果分歧；16 Dec 只读检查发布二进制的 `apc_debug::BVMSimulator::op_partial_hash()`（地址 `0x20ecb0`），再用单指令探针验证。非空 midstate 分支实际计算 `SHA256(midstate 字节 || LE64(总长度 − 后缀长度) || 后缀)`；该公式完整复现两个错误结果，不只是观察“两个哈希不同”。尚未取得对应 C++ 源码，不能给出其原始源码行号，也未获官方维护者确认。

**官方依据：**[TBCNODE 的 OP_PARTIAL_HASH 实现](https://github.com/TuringBitChain/TBCNODE/blob/6ddea88c57e9bc9390c1730657ac766b56c4a670/src/script/interpreter.cpp#L911) 在非空 32 字节 midstate 分支，用 `CSHA256(midstate, processedLength).Write(suffix).Finalize()` 恢复并继续计算，不是把状态当消息重新哈希。[同版本的官方节点测试](https://github.com/TuringBitChain/TBCNODE/blob/6ddea88c57e9bc9390c1730657ac766b56c4a670/src/test/partial_hash_tests.cpp) 给出了 64 字节前缀 + 32 字节后缀的已知答案。这里仅阅读节点源码并复用向量，未编译或运行完整节点测试，不推断用户电脑 / 网络运行的节点版本。

```text
同一组数据：已处理前缀的状态 + 已处理长度 + 剩余数据
                     │
       ┌─────────────┴────────────────┐
       ↓ 官方节点源码                 ↓ 发布版 debugger 实测
恢复 SHA-256 内部状态              把“状态 + 长度 + 后缀”当普通消息
继续处理后缀，再结束运算            从头做一次新的 SHA-256
       ↓                              ↓
等于完整原消息的 SHA-256           得到另一个哈希
Node crypto / SDK 对照相同         Counter 父 TXID 随后不匹配

“恢复计算进度” ≠ “把进度记录当作新消息内容”。
这是对已观察实现路径的解释，不是网络交易测试。
```

自动探针 [contracts/diagnostics/partial-hash-probe.ct](contracts/diagnostics/partial-hash-probe.ct) 是**本地工具诊断，不是官方合约示例或业务扩展**。其编译字节码自动断言为 `bb`，只有一条 `OP_PARTIAL_HASH`；不含 Counter 验证、交易上下文或其他函数，排除父交易布局的干扰。三组均在官方 v1.0.0 debugger 中实际运行，并用 Node crypto 的完整消息哈希及已安装 SDK 做独立对照。

| 向量 | 期望 / debugger 实际 | 符合官方节点向量或完整哈希？ |
| --- | --- | --- |
| 官方 D0：`00..3f`，64 字节，空 midstate | `fdeab9ac…d9151108` / 相同 | 是 |
| 官方 D0 + D1：64 字节前缀 + 32 个 `aa` | `3ecabae1…5b849c90` / `0acea1ab…72476bed` | 否 |
| 官方 Counter：320 字节前缀 + 9 字节状态后缀 | `e90c6d81…33bd4de9` / `f2bc9ddb…6de2b40` | 否 |

**结果为 1/3 符合，不是 3/3 测试通过。**三个实际结果均符合从二进制读出的分支模型，仅表示原因定位得到支持。诊断 runner 退出 1，避免把 debugger 进程退出 0 或探针正常结束当成功。最终日志与反汇编在 `output/debugger-partial-hash/2026-12-16T03-34-01-669Z/`；脱敏摘要：[evidence/2026-12-16-debugger-partial-hash-rootcause.json](evidence/2026-12-16-debugger-partial-hash-rootcause.json)。

```bash
node utxo-compiler/scripts/diagnose-debugger-partial-hash.mjs
# 对当前锁定的官方二进制，预期退出 1：1/3 符合，两个续算场景不符合。
```

**为什么本轮仍不能交付修复：**16 Dec [官方下载页](https://docs.utxocompiler.com/downloads) 仍列 v1.0.0；发布包提供可执行文件和文档，没有 debugger C++ 源码。在官网链接的 TuringBitChain 组织中读取了 35 个公开仓库名称，并检查官方 LearningMaterials 完整文件树，未找到这版编译器源码入口；这不证明源码在任何地方都不存在。文档里有 `src/debugger/vm/bvm_simulator.*` 的路径说明，但文档不是可以重新编译的实现。

**修复需要的输入：**官方 compiler/debugger commit `c77cbc151677cb16ddf96ae71457ff8e1ad49210` 的源码包 / 仓库，或有依据的修正版发布包。取得源码后，才能在保留原版的副本中修正 midstate 恢复逻辑和相应输入校验，先重跑官方向量，再重跑完整 Counter 正反场景。该修复与验证尚未执行；不能用 TBCNODE 的源码冒充 compiler 源码，也不直接改写官方二进制。

当前暂不推进 ABI 下一课；保留 SDK 的既有离线结果，不将其称为 debugger 替代验收。没有更改官方合约、关闭条件、替换期望哈希、读取钱包、签名或广播，也未向外部提交 issue。隔离探针限制为 1 CPU / 128 MiB、无网络；不启动 Compose / migration。

### 16 Dec 官方 GitHub 组织扩大查找：所需源码与相关仓库不同

按用户提供的 [TuringBitChain 组织链接](https://github.com/TuringBitChain) 再次扩大只读查找，列出 35 个公开仓库，读取 43 个成功、未截断的递归文件树，含默认分支和相关项目的部分其他分支。未找到 `bvm_simulator`、`utxo_compiler` / `utxo-compiler`、AtomicProof / APC 或 `src/debugger/` 等目标路径，也未在已读树中找到 `.ct` 源文件。**这只是已检查范围内未找到，不是证明组织内绝对没有所需源码。**

```text
官方节点 TBCNODE ────────→ 核对 OP_PARTIAL_HASH 应如何计算
官方 SDK tbc-lib-js ────→ 对照本地 VM 的实际结果
合约 SDK tbc-contract ──→ 交易 / 合约调用工具，不是编译器本体

真正的修复目标：UTXO Compiler 的 C++ compiler/debugger 工程
        ↓ 需包含 src/debugger/vm/bvm_simulator.* 及构建文件
修改 BVMSimulator::op_partial_hash() → 重建 → 向量及完整合约回归
        ↑ 尚未找到可重建的对应官方源码，修复仍未执行
```

仓库依据：[TBCNODE 节点实现](https://github.com/TuringBitChain/TBCNODE/blob/6ddea88c57e9bc9390c1730657ac766b56c4a670/src/script/interpreter.cpp#L911)、[tbc-lib-js README](https://github.com/TuringBitChain/tbc-lib-js)、[tbc-contract README](https://github.com/TuringBitChain/tbc-contract)。[bitml-compiler](https://github.com/TuringBitChain/bitml-compiler) 的 README 明确说明它编译 BitML 合约到 Bitcoin 交易，不能因为名称有 compiler 就当作当前 `.ct` / BVM 编译器。Ivy / CashScript 等其他编译器也未作为本工具的替代源码。

**范围缺口必须保留：**7 个文件树请求被公开 API 限流（TBCNODE 的 4 个其他分支、tbc-contract 的 2 个分支、Wallet 的默认分支）；不能计为已检查或空树。Document 的默认 master 返回 404，但 backup / main 成功读取；general-tools 明确返回空仓库 409。未遍历全部 fork 分支、完整历史或私有仓库；网页另读 tbc-contract feature/tbc20 的 README，仅确认它是 SDK，不等于读完整文件树。没有为提高配额索取或使用用户 token。

查找脚本：[scripts/find-official-compiler-source.mjs](scripts/find-official-compiler-source.mjs)；输出保存已读树 SHA、路径、HTTP 状态与未读项，限流后停止新请求。原始清单：`output/source-search/2026-12-16T04-15-23-461Z/inventory.json`；脱敏摘要：[evidence/2026-12-16-official-source-search.json](evidence/2026-12-16-official-source-search.json)。本次没有 clone、大型构建、Docker、编译 / VM 测试、迁移或远程写入。

可向官方索取的准确内容：**UTXO Compiler v1.0.0、compiler commit `c77cbc151677cb16ddf96ae71457ff8e1ad49210` 的 C++ 工程，至少包含 `src/debugger/vm/bvm_simulator.cpp` / `.h`、相关头文件与构建配置**；或修正此 PartialHash 路径的新发布包。不要只索取 TBCNODE 或 tbc-contract；前者已有可核对的正确算法，却不能直接替换 compiler 二进制的内部模拟器。本轮未对外发送请求或提交 issue。

### 16 Dec TBCNODE 定向补查：目前公开分支未包含目标模拟器

用户进一步询问源码是否可能放在 TBCNODE 内。本次通过无凭据 `git ls-remote --heads` 重新核对 **13 个公开分支头**，与前次清单逐一相同。已有 9 个未截断 API 树；将先前受限的 4 个分支改用公开 commit archive 读取目录，补齐这 13 个当前分支头的路径检查。没有发现 `bvm_simulator`、`utxo_compiler` / `utxo-compiler`、`src/debugger/`、AtomicProof / APC 目标路径或 `.ct` 文件。

进一步在 **main + 先前受限 4 个分支**的完整 archive 内容中搜索 `BVMSimulator`、`apc_debug`、`utxo_compiler`、`AtomicProof`，均未命中；每份 archive 确实包含节点的 `OP_PARTIAL_HASH`，不是空下载。源码仅在内存中读取，没有解压到工作树、执行代码或构建项目。

```text
本次检查的 TBCNODE 公开分支
   ├─ src/script/interpreter.cpp → 节点 OP_PARTIAL_HASH 验证
   ├─ src/crypto/sha256.cpp      → SHA-256 实现
   └─ 构建 bitcoind / bitcoin-cli 等节点工具

当前发布的 utxo_compiler 二进制
   └─ apc_debug::BVMSimulator::op_partial_hash()
        → 独立 debugger 模拟器；本次未在上述节点源码中定位

同一条指令的节点实现 ≠ 编译器内置模拟器的实现。
```

主分支 [CMakeLists.txt](https://github.com/TuringBitChain/TBCNODE/blob/6ddea88c57e9bc9390c1730657ac766b56c4a670/CMakeLists.txt) 与 `src/CMakeLists.txt` 构建 `bitcoind`、`bitcoin-cli`、`bitcoin-tx`、`bitcoin-miner` 等，未发现 `utxo_compiler` 目标；`enable_debug` 注明为 lockorder 调试选项，不能当作 Compiler 的交互模拟器。主分支 [.gitmodules](https://github.com/TuringBitChain/TBCNODE/blob/6ddea88c57e9bc9390c1730657ac766b56c4a670/.gitmodules) 只指向 `bitcoin-core/secp256k1`，未指向 Compiler 工程。仍可用 [节点 PartialHash 实现](https://github.com/TuringBitChain/TBCNODE/blob/6ddea88c57e9bc9390c1730657ac766b56c4a670/src/script/interpreter.cpp#L911) 作为修复的算法依据，但不能据此说已取得 debugger 源码。

**边界：**13/13 是当前公开分支头的目录覆盖；只对其中 5 个 archive 做了完整内容 / 符号搜索，不是 13 份源码全文审计。未穷尽历史提交、私有 / 未公开 refs、子模块仓库内容或其他工具仓库。结论是“目前检查到的 TBCNODE 公开内容未包含目标”，不是“任何历史版本绝对没有”。此前另外两个 SDK 分支与 Wallet 的 API 限流缺口也不能随此结果消失。

复现脚本：[scripts/inspect-tbcnode-source.mjs](scripts/inspect-tbcnode-source.mjs)，固定 commit archive 并保存 SHA-256、目录和构建配置；[脱敏检查摘要](evidence/2026-12-16-tbcnode-source-search.json)。原始证据：`output/tbcnode-source-search/2026-12-16T04-45-10-137Z/`。这是只读研究，没有新的 Compiler / VM 场景、节点测试或修复结果；所需输入仍是对应 compiler/debugger 工程或修正版发布。

### 16 Dec 二进制局部还原：可读伪代码，不是官方源码或修复

**经用户授权，对已下载的官方 v1.0.0 可执行文件完成局部、只读分析。**未安装大型反编译器；用现有 Apple LLVM `objdump` 人工逐段还原 `apc_debug::BVMSimulator::op_partial_hash()`。本轮交付是这个函数的可读控制流程与一个本地行为模型，不是整个 Compiler 的 C++ 源码，也不是修复版。

源码身份必须澄清：`c77cbc151677cb16ddf96ae71457ff8e1ad49210` 来自编译产物的 `metadata.git_commit_hash`，是**程序自报的构建标识**。尚未确认所属公开仓库或取得对应 Git 对象；此前“compiler commit”的简称不代表已查证其 GitHub 仓库。发行二进制 SHA-256 始终锁定为 `30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c`，分析前后未变。

```text
栈底 … [后缀] [midstate] [总长度] ← 栈顶
                              ↓ 依次取出：长度、状态、后缀
                 检查栈数量，解读长度字节
                              ↓ 状态是否为空？
            ┌─────────────────┴──────────────────┐
            ↓ 空                                 ↓ 非空
  总长度必须等于后缀长度                状态必须 32 字节，长度 ≥ 后缀
            ↓                                    ↓
  SHA256(后缀)                         拼接 状态 || LE64(长度−后缀长) || 后缀
            │                                    ↓ 普通 SHA256
            └─────────────────┬──────────────────┘
                              ↓ 结果放回栈

上图是发布二进制的已观察 / 人工还原路径，不是正确实现建议。
官方节点参照：恢复 midstate 和已处理长度，再处理后缀；不把状态当新消息。
```

**为什么现在能读出逻辑，却仍没有官方源码？**该 ELF 保留 `.symtab` 和函数名，但没有 `.debug_*` / `.zdebug_*` 或 `.gnu_debug*` 段。函数起点与长度可核对：热路径 `0x20ecb0`、`0x650` 字节，异常 / 冷路径 `0x429de`、`0x212` 字节，SHA256 helper `0x209170`。没有原始源码行号；局部变量名、辅助函数名和 if / for 写法由分析者赋予。堆分配、C++ 异常清理、完整 StackElement ABI 和完整 SHA256 helper 均未还原，不能声称可重新构建整个工具。

| 核对点 | 地址 / 本轮实际证据 |
| --- | --- |
| 参数顺序 | `0x20ecfc` / `0x20ed07` / `0x20ed1c` 三次 pop，分别对应长度、midstate、后缀。 |
| 四种检查 | 栈不足 3 个；空状态长度不符；状态长度非 0 / 32；非空状态总长度小于后缀。分支及原始错误字符串逐项对应。 |
| 长度解读 | 静态指令显示读取前最多 8 字节并按无符号 little-endian 累积；模型测试覆盖。不把它称为节点 ScriptNum 的官方正确规则，尚未新增 debugger 边界实跑。 |
| 异常计算 | `0x20ee42` 相减得到前缀长度；`0x20ee80` 插入状态，`0x20eead` 写入 8 字节 LE 长度，`0x20eec9` 插入后缀，`0x20eeec` 调用普通 SHA256。 |
| 普通分支 | `0x20f0d8` 检查长度，`0x20f0fe` 计算后缀普通 SHA256；`0x20ef60` 将结果压栈。 |

**验证分开计数：**16 个机器指令锚点、4 条错误字符串与 SHA256 初始状态常量经自动核对；还原模型与此前 16 Dec 的 **3/3 真实执行日志**逐个吻合（日志未重新产生），这些日志的哈希正确性仍是 **1/3**。新增 **12/12 本地模型检查**覆盖参数长度解读、栈不足、空 / 单字节消息、状态长度错误等，只说明模型代码按还原逻辑运行，不证明官方二进制这些边界已实跑或已修好。模型还原了现有异常行为，没有偷偷换成正确哈希算法。

本轮 Docker daemon 无法连接，因此**新增 debugger 执行 0 次**；没有启动 Docker Desktop、Compose、迁移或大型构建。没有安装 Ghidra，也没有把人工还原冒称自动反编译。模型与 3 个历史向量吻合不是对全部输入的等价性证明；未签名、广播或部署。官方正在由用户联系，本轮未对外发送消息。

- [人工还原伪代码（不可直接构建）](analysis/op-partial-hash.pseudo.cpp)
- [可运行的本地行为模型（非官方、非修复）](analysis/partial-hash-reconstruction.mjs)
- [静态提取及历史日志对照脚本](scripts/reconstruct-debugger-partial-hash.mjs)
- [脱敏证据摘要](evidence/2026-12-16-binary-reconstruction.json)；完整指令、ELF 段、日志哈希和地址映射：`output/binary-reconstruction/2026-12-16T06-05-25-475Z/`。

```bash
node utxo-compiler/scripts/reconstruct-debugger-partial-hash.mjs
# 无 Docker / 网络：16 个指令锚点、4 条错误字符串、3 个历史重放、12 个模型检查。
# 退出 0 = 分析产物核对完成；不代表 debugger 哈希正确或已修复。
```

**下一步：**将局部伪代码、指令地址与最小复现交由官方核对；取得源码或修正版后再做构建和真实 debugger 回归。本任务没有授权或实施二进制补丁，也不把独立重写的模拟器称为官方工具。

### 16 Dec 后续授权修复：独立实验副本通过所测场景，官方原版保留

**结果：**在未取得官方 Compiler C++ 工程的情况下，经用户进一步授权，在独立 ELF 副本修正两个已观察到的 debugger 运算路径。实际 Linux debugger 的哈希向量从原版 **1/3 → 副本 3/3**，数字转换从 **1/9 → 9/9**；官方 Counter boilerplate 两个公开函数的 **4/4 正反场景符合预期**。这是本地实验补丁，不是官方发布、完整源码重建或生产可用认证。所有教学仍以官方原文为准，不用自定义合约替代原例。

```text
官方 Counter 原文（未改）→ 相同的 329 字节脚本（未改）
                                    ↓ 在独立 debugger 副本执行
   旧状态字节 01 00 … 00 → BIN2NUM：小端有符号 → 最简编码 01（数值 1）
                                    ↓
   midstate + 已处理长度 + 后缀 → 恢复 SHA256 状态并续算 → 正确脚本哈希
                                    ↓
       验证真实父交易 → 检查新 count = 旧值 + 1 → 检查实际输出哈希
                                    ↓
         1→2：完成且主栈为 01；跳值 / 伪造父状态 / 虚假输出：拒绝

副本修的是本地工具运算，不是删除合约检查或把期望哈希改成错误结果。
原始官方二进制仍有原缺陷；此副本不是新的官方学习基线。
```

**两个修复点及官方依据：**

1. `OP_PARTIAL_HASH`：仅将 `0x20eeec` 的一次调用转向新增只读可执行代码段里的状态续算函数。保持原来的参数检查、空状态路径与其他 SHA256 调用不变。恢复八个 big-endian 状态字，按已处理的整块字节数续算，再正确补位。依据是固定版本 [CSHA256 中间状态构造约束](https://github.com/TuringBitChain/TBCNODE/blob/6ddea88c57e9bc9390c1730657ac766b56c4a670/src/crypto/sha256.h)、`sha256.cpp` 及 `interpreter.cpp`，不是猜测 Counter 业务含义。
2. `OP_BIN2NUM`：哈希单点修复通过后，完整 Counter 在 PC 245 的递增检查仍失败。只读反汇编显示 `0x20b8c0..0x20b8d1` 用大端无符号方式累计字节。单指令探针证实，原版将 `0100000000000000` 变成 `0000000000000001`，而官方 SDK 最简数值编码是 `01`。独立副本在 `0x20b8ac..0x20b8d3` 替换此解码段，保留原来的 pop、pushInt、最简序列化与释放逻辑。对最多 8 字节按 little-endian signed-magnitude 解码；参考官方节点 `OP_BIN2NUM` 的最简编码 / 范围检查语义，不把它宣称为整个节点任意精度数值实现。

**完整回归实测（16 Dec）：**

| 验证层次 | 原版 / 副本 | 实际含义 |
| --- | --- | --- |
| Native SHA256 核心 | 副本实现 68/68 | 完整消息 SHA256 独立对照；覆盖补位边界、多个块及官方 / Counter 两个续算向量，不是 debugger 的 68 次测试。 |
| Native 数字解码 | 副本实现 18/18 | 与 SDK ScriptNum 对照，含负零、符号位与 8 字节值；不是 debugger 执行。 |
| 真正 debugger 单指令哈希 | 原版 1/3，副本 3/3 | 空状态、官方 96 字节续算、Counter 329 字节续算均实际在 Linux 容器执行。 |
| 真正 debugger BIN2NUM | 原版 1/9，副本 9/9 | 九组输入逐项检查输出字节；诊断产物仅 `81` 一条指令。 |
| 完整官方 Counter | 副本 4/4 | 正确 1→2 执行完成，最终主栈恰为 `01`。跳到 4 拒于 PC 245；伪造旧状态拒于 104；虚假新输出描述拒于 272。 |
| 新的 SDK VM 对照 | 4/4，flags 870366 | 对副本编译出的相同官方脚本重跑 SDK；结果与 debugger 四个场景一致。 |

最终完整 runner 有 **28 个实际 debugger 进程**（原版 / 副本哈希各 3 + 数字各 9 + 副本 Counter 4），但不是 28 个独立合约业务场景。容器逐个运行，1 CPU / 128 MiB、无网络、只读根文件系统、`--rm`；用户自行启动 Docker Desktop，本任务没有启动 Compose、迁移或整个项目。

**CLI 参数组顺序另有未修复问题：**[官方 Debugger 文档](https://docs.utxocompiler.com/how-to-debug-a-contract) 说明空选项执行全部公开函数。实测该版 CLI 依次提示 PreTX / CurrentTX，却直接按提示顺序压栈，第一函数会消费错误参数组。测试工具明确按官方 ABI 提供 `CurrentTX + PreTX` 的原始初始栈，并在 `run` 前检查全部 29 个栈值与官方 ABI / SDK 解锁脚本逐字节相同。这只是透明的输入传输绕行，不是修复 CLI；没有修改任何交易描述或关闭校验。错误组顺序导致的失败日志保留，不当作 Counter 原文问题。

**可追溯与安全边界：**

- 原版 SHA256：`30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c`，执行前后不变。
- 本轮验证副本 SHA256：`c3ece83a5227de8c4dba7e1a820610bb87233c630a4ad5da42fa1acd332861e2`。
- 原文 SHA256 `cbb4ea81…` 与生成脚本 SHA256 `e90c6d81…` 不变；没有让 Compiler 生成另一种业务规则。
- 副本仍自报原有版本 / commit metadata，**不能靠 `--version` 当成官方发布身份**；必须按独立文件名、路径、SHA256 与旁置 manifest 区分。尚未核实该 commit 的源码仓库。
- 增加的代码段只读可执行，不可写；没有 RWX 段。初次候选因 PHDR 布局启动退出 139；调整布局后才进入回归。仅哈希的中间候选通过 3/3 向量却仍未通过 Counter；均保留失败记录，不计为最终成功。
- 不是完整共识解释器：不修复原版其他 opcode 或 size 解码；BIN2NUM 超过 8 字节仍保留原行为；非整块续算输入仍保留原行为。原版输入检查之外的非法输入一致性没有得到保证。
- 新增适配函数没有完整 C++ 异常展开元数据，OOM / 异常路径未验收。**仅限隔离、合成输入的学习诊断；不用于真实资金、签名、广播或生产。没有安装或替换默认程序。**

交付：[C 修复模块](repairs/partial-hash-v1/resume-sha256.c)、[构建独立副本](scripts/build-partial-hash-repair.mjs)、[真实 debugger 回归](scripts/test-partial-hash-repair.mjs)、[已保存证据核对器](scripts/check-partial-hash-repair-evidence.mjs)、[脱敏摘要](evidence/2026-12-16-local-debugger-repair.json)。最终目录：`output/partial-hash-repair/2026-12-16T06-55-37-137Z/`；真实执行与 SDK 日志：其下 `runtime-2026-12-16T06-56-27-031Z/`，`verified-repair-results.json` 汇总精确边界。

```bash
# 只生成独立副本及 Native 检查，不安装、不启动 Docker。
node utxo-compiler/scripts/build-partial-hash-repair.mjs

# 对本轮已验证副本重跑真实容器回归：每次新建日志目录。
node utxo-compiler/scripts/test-partial-hash-repair.mjs \
  utxo-compiler/output/partial-hash-repair/2026-12-16T06-55-37-137Z/repair-manifest.json

# 无需 Docker，核对本轮已保存的真实日志、字节码、SDK 及文件校验值。
node utxo-compiler/scripts/check-partial-hash-repair-evidence.mjs \
  utxo-compiler/output/partial-hash-repair/2026-12-16T06-55-37-137Z/runtime-2026-12-16T06-56-27-031Z/runtime-results.json
```

**下一步：**把两个指令的最小复现、带地址伪代码及副本回归结果交给官方技术人员核对。等待官方源码 / 修正版，届时恢复官方工具为默认并重跑同一批正反测试。本轮没有对外发送消息、提交 issue 或把本地二进制冒称官方修复。

### 与历史本地简化版本的具体差异（15 Dec 源码复核）

| 项目 | 官方 Tutorial 2 | 本地历史实验，不能视为官方要求 |
| --- | --- | --- |
| 交易描述与入口 | `PreTX` / `CurrentTX`，Input[3] / Output[3] 槽位，两个验证函数 | 改写为 `Parent` / `Next` 与一个 `advance`，强制单输入 / 单输出 |
| 旧输出定位 | 从当前 input 解析 vout 来定位旧输出 | 额外强制父输出索引为 0 |
| 金额 | 各输出 Value 参与输出数据哈希 | 额外直接比较父输出和新输出金额相等；不能把“金额不变”说成官方统一规则 |
| 版本 | 教程使用提供的父交易数据构造验证，没有本地同样的 version-10 等式 | 额外限定父交易 version 10；本次不据此推断官方原例在其他版本的兼容性 |
| count 范围 | 教程表达递增约束，没有列出本地相同的 0–1000000 业务上限 | 额外要求规范的 8 字节状态编码，并限制数值范围 |
| 付款含义 | 没有“付款一次 count +1、收款从 0 开始”的业务规则 | 先前自拟付款例子已撤下，连本地历史 Counter 也没有实现它 |

核心的旧状态证明、递增与实际输出约束可以保留为官方思路，但这些本地实现差异不能被省略。既有 16/16 只覆盖本地版本，不验证官方原版。

官方教程的命令是 `./utxo_compiler counter.ct --asa`；调试命令为 `./utxo_compiler counter.ct --debug --asa`，教程解释 `--asa` 与分支作用域中的栈操作有关。早前准备阶段只记录用法；本轮实际尝试及失败 / 成功边界已在上方单独记录。

本地 [contracts/counter.ct](contracts/counter.ct) 是此前独立编写的受限实验，不是官方原版源码。其 13 Dec 的 16/16 离线结果保存在 [历史本地实验记录](COUNTER.md)，不能当成官方代码、debugger 或测试网节点接受性的验证结果。本轮已另行记录官方版本、命令与实际结果，没有重跑历史自定义合约。

## 现有钱包输出的只读检查（15 Dec 2026）

**Live API 观察 + 本地静态脚本识别：**按用户截图的 Testnet 地址 `1BwTB…ZBqa5` 查询，最终完整检查窗口为 2026-12-15 15:36:28–15:36:29 MYT（07:36:28–07:36:29 UTC）。所查询的 9 个输出均不是本课的 Counter 合约；原生 TBC 的 3 个输出可明确确认为标准 P2PKH，没有 Counter 检查代码。此结论来自实际脚本，不是因为它们来自 faucet、是新输出或没有可读的 count 字段。

```text
API 返回的现有输出（本次查询范围）
        ↓ 8 笔原始交易，核对 TXID、输出索引与附着 TBC 金额
        ├─ TBC ×3：完整脚本与该地址 P2PKH 字节相同（25 字节）
        │            → 花费规则为公钥哈希 + 签名，不是 Counter
        ├─ TT ×4：FT legacy v3 模板（1884 字节）
        │           → 代币规则，不是 Counter 教程合约
        └─ TUSD ×2：TBC20Stablecoin 模板（2981 字节）
                    → 稳定币规则，不是 Counter 教程合约
        ↓ 检查结束重新查询同一组列表
输出集合未变化；不代表全网或其他地址都没有 Counter
```

方法：只读 GET `/utxo/address/{address}`、`/ft/tokenlist/address/{address}`、`/ft/utxo/address/{address}/contract/{id}`、`/stablecoin/utxo/address/{address}/stablecoinid/{id}`，使用 cursor 耗尽列表；GET `/txraw/txid/{txid}` 后用已安装 `tbc-lib-js` 1.0.31 解析 8 笔原始交易，验证每笔 TXID 与被查询输出的位置、TBC 金额。原生脚本逐字节对照该地址的标准 P2PKH；`tbc-contract` 1.7.3 的 `detectFTVersion` / `detectStableCoinVersion` 识别代币 Code，TT 再由 `decodePublishedFTCode` 确认固定代码模板匹配。TUSD 使用 SDK 的标准 Code 解析校验，不强套 legacy 模板。最后重新查询 3 类输出集合，确认期间未变化。

依据： [官方 P2PKH](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh)、[官方 API 说明](https://docs.turingbitchain.io/en/Introduction)，以及本机 SDK 的 `lib/script/script.js`、`lib/util/common/contractVersion.js`、`lib/validator/ft-artifacts.js` 和 `lib/util/tbc20-stablecoin/tbc20-stablecoin-codec.js`。后者是本次安装版本的识别实现，不等于已经执行链上验证或完成合约安全审计。

范围限制：只覆盖这个地址由上述 API 发现的原生 TBC、清单中的 FT 和固定身份 TUSD Code 输出；不包括其他钱包、NFT、任意脚本控制且没有被地址索引关联的合约输出。未判定某笔必定来自 faucet，未追溯 faucet 来源，未验证全部代币状态转换 / 可花费性。未读取私钥、连接钱包签名、构造或广播交易；没有新增 Compiler、debugger 或 VM 测试。报告只记录脱敏地址与分类数量，不保存完整敏感钱包清单。
