# Timed Commit：按实际分支读规则，不凭名称补上期限

学习 / 执行日期：2026-12-18。选作 MultiSig 后的本地分支练习，这是本项目学习顺序，不是官方规定的课程顺序。仅 Compiler 与 SDK VM；不开发 Bridge，不使用钱包资金或广播。

**18 Dec 后续最新状态：**经用户要求继续，独立 LOCAL 兼容副本仅在分支结束后添加 `Push(1)`；原版 Compiler 编译成功（1 warning），SDK 回归 **100/100：17 接受、83 按具体检查拒绝**。原文、Compiler 未改；本轮重放原版仍接受 0/8。下方原版诊断保留为历史，后续修复见第 7 节，不是官方补丁或链上认证。

## 1. 官方这份源码究竟检查什么？

**它给同一个输出定义两条不同的花费条件：揭示匹配的秘密并由 Alice 签名，或者由 Alice 和 Bob 都签名。**这里的“秘密”是 `aliceNonce` 字节串，创建实例时只把它的 SHA-256 哈希固定在锁定脚本里；将来走揭示分支才提供原始字节。不是 Counter，不累计次数，也不自动转给某个收款人。

依据：[官方 Timed Commit 完整示例](https://docs.utxocompiler.com/boilerplate-contracts/timedCommit)，2026-12-18 核对；[本地未改原文](contracts/official/timedCommit.ct)，仅去除网页代码块展示缩进并统一末尾换行。

以下是**源码规则图，不是脚本实际通过或链上部署的证明**：

```text
创建输出前：把 aliceHash、Alice 公钥、Bob 公钥填入锁定模板
                              ↓ 将来花费：提交 4 项 ABI 参数
             aliceNonce → aliceSig → bobSig → path（最后压栈）
                              ↓ path 是否等于 1？
              ┌───────────────┴────────────────┐
              │ 是：揭示分支                   │ 否：双方签名分支
              ▼                                ▼
       删除 bobSig（不检查）              删除 aliceNonce（不检查）
              ↓                                ↓
       SHA256(nonce) = aliceHash？         Alice 的本次交易签名有效？
              ↓                                ↓
       Alice 的本次交易签名有效？          Bob 的本次交易签名有效？
              └───────────────┬────────────────┘
                              ▼
           任一必要检查失败 → 拒绝；全部满足 → 源码检查完成
                              ↓ 本地还须检查 VM 最终结果
           本次原版产物最终空栈 → 8 个预期正例均被拒绝（见第 3 节）
```

这里 `path != 1` 都进入 `else`，不是只接受 path=0；本地另测 2、16、-1。Alice / Bob 是官方源码的命名，不是钱包地址查询或网络上两位真实用户。实例固定的是完整公钥；与 P2PKH 的“花费时提供公钥再核对公钥哈希”不同。

### 为什么叫 Timed，图里却没有到期判断？

**当前核对的这份示例没有 deadline 字段、没有读取时间 / locktime / sequence，也没有超时比较。**这是对完整源码及本次生成脚本的观察。官方描述虽然提到 open / forfeit，但这段代码只证明上述两种签署条件；不能据此说“到期 Bob 可单独退款”“未揭示就自动罚没”或“全网强制时间规则”。未确认官方是否另有实现，不从名称推测。

```text
合约名称含 Timed ──不能推出──→ 已有时间锁
实际源码没有时间谓词 ──所以──→ 本示例不执行期限检查
测试改变 nLockTime ──只观察──→ 这些合成交易的脚本轨迹；不是网络终局验证
```

例子（直接代入官方条件，不添加付款业务）：Alice 提供匹配 nonce 与有效签名，走 path=1 时 Bob 签名被丢弃；反之 path=0 时即使不知道 nonce，仍必须 Alice 和 Bob 都签。Bob 一个人不能走这条双方签名分支。

## 2. 创建实例与花费时参数分工

| 时机 | 数据 | 本次产物 / 用途 |
| --- | --- | --- |
| 创建实例 | `self.aliceHash` | 固定 32 字节 SHA-256；不是把私钥写入脚本 |
| 创建实例 | `self.alice` / `self.bob` | 固定两份完整公钥；本地夹具使用临时 33 字节压缩公钥 |
| 花费时 | `aliceNonce` | path=1 时进行哈希检查；else 删除 |
| 花费时 | `aliceSig` / `bobSig` | 本次交易签名；path=1 仅检查 Alice，else 两个都检查 |
| 花费时 | `path: number` | 1 走揭示分支，其他值走 else |

实际 `unlock.main` 为 `<aliceNonce><aliceSig><bobSig><path>`。即使某分支不检查一项，本地调用仍按 ABI 提供槽位；删除的是栈项，不是把 ABI 参数省略。实例替换采用整个 Script 数据 push，不是裸字节直接拼接。

## 3. 18 Dec 实际编译与离线诊断

**原文 + 原版 v1.0.0：编译退出 0，生成 JSON，本次输出日志为空，未报告 warning。**没有使用任何之前的实验 debugger 补丁，没有增加 Push / Return 或修改原文。Compiler SHA-256 `30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c`。

**SDK 1.0.31 / 默认 flags 870366：19 场景，8 个源码预期正例实际接受 0/8，诊断退出 1。**8 个样本均已完成所需哈希 / 签名检查，主栈与辅助栈最终都空，报 `SCRIPT_ERR_EVAL_FALSE_NO_RESULT`。不是通过 19/19，也不能因为反例拒绝就说合约可用。

```text
path=1 正例：哈希通过 → Alice CHECKSIGVERIFY 成功 → 消耗签名和公钥
else 正例：  Alice CHECKSIGVERIFY 成功 → Bob CHECKSIGVERIFY 成功
                                     ↓
                两边最后都没有留下成功真值；主栈 []
                                     ↓
           SDK verify 的最终结果检查 → EVAL_FALSE_NO_RESULT → 拒绝
```

[官方内置函数说明](https://docs.utxocompiler.com/references/builtin-functions#_2-checksigverify)说明 `CheckSigVerify` 成功时无返回值；本地 SDK 的 `lib/script/interpreter.js` 中 verify 的空栈判断，以及 OP_CHECKSIGVERIFY 成功后弹出真值，与轨迹一致。[官方 SDK 源码仓库](https://github.com/TuringBitChain/tbc-lib-js/blob/main/lib/script/interpreter.js)是相关公开实现入口，本次实际执行的是本地安装的 **1.0.31**，不假设 main 与安装版逐字节相同。

| 覆盖组 | 本次实际结果 |
| --- | --- |
| 3 个揭示正例：locktime 0 / 500 / 0xffffffff，Bob 参数分别为有效 / 空 / 无效字节 | 均完成哈希和 Alice 验签；最终空栈拒绝。Bob 参数确实未被验证 |
| 5 个双方签名正例：path=0 / 2 / 16 / -1，加错误 nonce 被忽略 | 均完成两次验签；最终空栈拒绝。没有“过期后才进 else”规则 |
| 错 nonce | 1 个 EQUALVERIFY 拒绝，确实到达哈希检查 |
| 错签名方、交换两份签名、签名后改输出 | 共 7 个 SIG_NULLFAIL 拒绝 |
| 需要的签名为空 | 共 3 个 CHECKSIGVERIFY 拒绝；含 Bob 为空前 Alice 已通过的样本 |

因此 **11 个负例的具体错误均符合预期**，但正例 0/8 使整体诊断失败。不同 locktime 的正例只说明在这些样本中所列脚本条件都走完，没有验证区块时间、mempool 接受或交易 finality。

首轮本地 harness 因 `Opcode.smallInt(-1)` 不被 SDK 接受而中断，同时 data push opcode 没有字符串名称使轨迹 callback 报错；随后仅修正工具为 OP_1NEGATE 与数字 opcode 安全映射，另跑完整 19 场景并保存结果。首轮未形成完整结果，不计入上述数量；这两项是本地测试工具问题，不是官方 Compiler 缺陷。

## 4. 复现与证据

```bash
node utxo-compiler/scripts/compile-timed-commit.mjs
# 使用上一步打印的新输出路径：
node utxo-compiler/scripts/diagnose-timed-commit.mjs \
  utxo-compiler/output/timed-commit/2026-12-18T03-14-53-335Z/timedCommit.json
# 诊断当前应退出 1：不要忽略失败正例或用负例拒绝数包装成通过。
```

- 本次编译目录：`output/timed-commit/2026-12-18T03-14-53-335Z/`。
- 最终结果：其下 `diagnosis-2026-12-18T03-17-04-848Z/results.json`。
- 原文 SHA-256：`6e1a3725c22b867c7f764e528f5578cfbbf424a6af851cc26da68ba21764a9c2`。
- 产物 SHA-256：`0e1e5e54230300a882ac405260b8d7101106a7160d07543903c4b30410a40500`。
- [可追踪证据摘要](evidence/2026-12-18-timed-commit.json)。脚本固定来源、ABI、原版 binary 与产物哈希；compile.log 与 source snapshot 保留。
- 只用现有镜像的两个顺序临时容器：无网络、只读根、1 CPU / 128 MiB、自动移除。不 build / pull / 启动 Compose / migration。VM 仅合成 version 10 的单输入 10000 / 输出 9000 raw units，最终 input sequence 为 0xffffffff；这是夹具，不是官方规定的金额和布局。
- 测试密钥、nonce 与签名仅在内存；不保存私钥、秘密值或完整签名交易。不访问钱包 / API，不广播。

## 5. 原版诊断时的限制与下一步（后续状态见第 7 节）

本轮完成官方规则阅读、原文编译和失败定位，**没有修复 Timed Commit**。下一步可在用户授权后另建明确标注的本地兼容副本，验证仅补最终真值能否保留原分支条件；这仍非官方补丁，更不会凭名称添加 deadline、罚没、收款人或 Counter。另等待官方源码 / 修正版复核。

**口述版：**“这份官方示例有两条路线：Alice 揭示匹配的秘密并签名，或者 Alice 和 Bob 都签名。它虽然叫 Timed Commit，当前代码没有时间判断。本地编译可以完成，但正确条件走完后没有留下最终真值，因此 SDK 仍拒绝；我保存了原文和失败证据，还没有把它当作能上链使用的合约。”

## 6. 18 Dec 对话复习：用途、路线选择与秘密从哪里来

### 是 P2PKH / MultiSig 的复制版，或在 MultiSig 里面执行吗？

这三个官方示例是独立规则，不是自动依次运行。Timed Commit 组合了两条可替代的授权条件；它没有调用 Accumulator MultiSig 的 total / threshold 计数。用途能从源码确认到这里，但官方材料没有说明完整业务产品；不补写期限或罚没规则。

```text
官方示例的条件对照（不是原版运行成功证明）
P2PKH             → 公钥哈希匹配 AND 交易签名有效
AccumulatorMultiSig → 所选有效位置累计达到 threshold
TimedCommit       → (秘密哈希匹配 AND Alice 签名)
                    OR (Alice 签名 AND Bob 签名)
```

只需要普通个人签名授权时，不必添加这份双分支规则。只需要固定两人同意时，也不必额外加入秘密。依据：[官方 P2PKH](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh)、[官方 MultiSig](https://docs.utxocompiler.com/boilerplate-contracts/accumulatorMultiSig)、[官方 Timed Commit](https://docs.utxocompiler.com/boilerplate-contracts/timedCommit)。这是规则适用范围比较，不是额外产品实现。

### 谁选路线？

构造花费交易的调用方提供 `path`；旧输出脚本固定要求，执行环境只检查有没有满足，不能靠选路线获得权限。

```text
调用方填 path → =1：秘密匹配 + Alice 签名
             → ≠1：Alice 签名 + Bob 签名

Bob 即使选 =1 → 没有 Alice 的有效签名 → 仍不能完成该路线
```

### 创建输出会自动生成秘密 S 吗？

官方源码没有生成秘密的步骤。S 在源码里对应 `aliceNonce: hex`，是一段字节，可以用十六进制显示；示例没有规定固定长度或生成算法。S 不是 Alice 的私钥，H 是 S 的 SHA-256，二者不能互换提交。下图是希望以后能走揭示分支时的资料准备示意，不是官方创建工具的已验证实现。

```text
调用方先准备 / 取得 S（保管原始字节）
               ↓ SHA256
得到 H → 创建输出时固定 H + Alice 公钥 + Bob 公钥
               ↓ 以后走揭示分支
提交 S + Alice 签名 → SHA256(S) 是否等于旧 H？签名有效？
```

技术上仅取得 H 也能构造输出，所以“创建者”不必然知道 S。若 Alice 自己先生成 S，她知道 S 的原因是生成过程，不是 UTXO 自动赋予。她可把 S 分享给 Bob，但 Bob 知道 S 仍不能替代 Alice 的交易签名；这也不等于分享私钥。没有真实秘密或钱包私钥写入学习报告。

### Alice / Bob 三种情境：完整保留对话中的理解图

以下只把明确假设代入官方源码条件，不是新业务规则、真实交易或新增测试；原版与兼容版执行证据仍分别在第 3、7 节。

```text
共同前提：旧输出固定 H、Alice 公钥、Bob 公钥；H = SHA256(S)

A. Alice 有 S，并愿意为本次交易签名
Alice 选择 path=1 → 提交 S + Alice 签名（Bob 签名槽被删除）
              ↓
SHA256(S) = 旧 H？ → Alice 签名有效？
              ↓ 两项满足
这条路线的源码条件完成，不需要 Bob 同意

B. Alice 不提供匹配的 S，但 Alice / Bob 都同意签署
选择 path≠1 → 提交 Alice 签名 + Bob 签名（nonce 槽被删除）
              ↓
Alice 签名有效？ → Bob 签名有效？
              ↓ 两项满足
这条路线的源码条件完成，不检查秘密

C. Bob 得到 S，但没有 Alice 对本次交易的有效签名
              ├─ 选 path=1 → 秘密可匹配，但 Alice 验签失败
              └─ 选 path≠1 → 只有 Bob 签名，也缺 Alice 签名
                                       ↓
不能只靠 Bob 的秘密 / 签名完成任何一条路线
```

### Alice 创建、只收到 H、或分享 S：三件事不能混淆

```text
希望以后自己揭示的准备流程（概念示意）
Alice 先生成 / 取得 S，并保管原始字节
                    ↓
H = SHA256(S) → 创建输出时固定 H + Alice 公钥 + Bob 公钥
                    ↓ 以后走 path=1
提交原来的 S + Alice 对本次交易的签名 → 核对哈希和签名

创建者是否一定知道 S？
├─ Alice 自己先生成 S → 因生成过程而知道 S，不是 UTXO 自动赋予
└─ 别人仅给 Alice 一个 H → 能填入输出，但不证明 Alice 知道 S

分享秘密的效果
Alice 把 S 告诉 Bob → Bob 能提交 S 满足哈希条件
                    ↓
仍缺 Alice 的本次交易签名 → 不能靠 S 独自完成揭示路线
```

官方合约没有生成 S 的步骤；“工具同时生成 S 并创建输出”的流程未由此示例确认。S 不是私钥。下面仅保留前面对话中**公开教学字节**的缩写，不是真实秘密，不可用于保护资产：

```text
S 的十六进制显示：4a7c…fd35（该公开教学示例为 16 字节）
                 ↓ SHA256
H 的十六进制显示：b078…5879（32 字节）
省略号只是文档缩写，不能用作实际参数。
16 字节是示意，不是官方规定的秘密长度。
```

### 图解在周报哪里？

| 对话主题 | 周报页 |
| --- | --- |
| Alice / Bob 的 P2PKH 创建与花费全景 | 04（保留横向图） |
| Alice / Bob / John 多签门槛、转给 Max 的新输出 | 23–25（保留假设及边界） |
| Timed Commit 两条路线、path 与秘密准备总图 | 30、32 |
| Alice 揭示、双方签名、Bob 仅有 S 三种情境 | 34（本次补全） |
| S → H → 输出、创建者不必然知道 S、分享与外观 | 35（本次补全） |
| 原版 0/8 与兼容版 100/100 的执行区别 | 31、33（既有执行证据，不新增计数） |

本次为 18 Dec 文档补全及导出检查，没有新编译、SDK / debugger 执行、Docker / migration、钱包或广播。仅按官方规则解释；不恢复已撤下的“付款找零 count+1 / 收款人归零”等自拟 Counter 教学。

## 7. 18 Dec 后续授权：独立兼容版 100/100

### 改了什么，为什么没有绕过验证？

[timed-commit-minimal.ct](contracts/compat/timed-commit-minimal.ct) 逐字保留官方原文，只增加 LOCAL 标签与函数末尾 `Push(1)`。两个分支内部检查全部保留；最终真值只在所选分支正常结束后执行。依据：[官方内置函数：Push](https://docs.utxocompiler.com/references/builtin-functions)、[官方 CheckSigVerify](https://docs.utxocompiler.com/references/builtin-functions#_2-checksigverify)。这份组合是本地兼容修改，不是官方发布。

```text
秘密 + Alice 签名，或 Alice / Bob 双签
                   ↓ 原条件全部保留
             选中分支的必要检查
             ├─ 失败 → VM 中止，执行不到末尾 Push
             └─ 成功 → 继续
                         ↓ 本地副本新增 Push(1)
                  主栈 [01]，辅助栈 [] → 本地 VM 接受
```

编译脚本自动断言“原文 + 标签 + 唯一新语句”，并校验容器内原版 binary 身份。生成产物也逐字节断言：`lock.hex` 恰好是原版再加 `51`（OP_1），ABI 与 unlock 完全相同；不是重新定义两条授权路线。

### 实际结果（不是计划）

- **编译退出 0，仍有 1 warning：**Push 返回值未赋给变量。不是无警告构建；没有改原版二进制。
- **SDK 1.0.31 / flags 870366，100/100，命令退出 0。**17 接受、83 在预期具体错误拒绝。每个样本同时检查预期验签 / 哈希成功次数；17 个成功样本均严格仅一项 `01`、辅助栈空。
- **90 矩阵：**path 为 -1 / 0 / 1 / 2 / 16 × 秘密匹配 / 不匹配 × Alice 有效 / 空 / 错签名 × Bob 有效 / 空 / 错签名；11 接受、79 拒绝。
- **10 定向场景：**揭示分支忽略无效 Bob 数据、双方分支忽略空 nonce，两条路线签名交换 / 签名后改输出，以及两条路线各在 locktime 500 / 0xffffffff；6 接受、4 SIG_NULLFAIL 拒绝。locktime 变化不是时间锁或网络 finality 验证。
- 83 拒绝分布：9 EQUALVERIFY、35 CHECKSIGVERIFY、39 SIG_NULLFAIL。不存在把所有错误都归到同一个提前失败点来充通过数量。
- **原版重新诊断仍 0/8：**本轮另跑原来的 19 场景，8 个正例仍最终空栈，11 个负例在原检查拒绝，命令退出 1。不混成兼容版通过，也不把两个测试集相加为 119/119。

首轮兼容 harness 因把 SDK 的 Stack 对象当数组使用 `stack[0]` 而中断；改为 SDK 的 `stacktop(-1)` 后再完整运行并保存结果。首轮没有完整回归结果，不计入 100 场景，也不是 Compiler 错误。尝试降低 Node 优先级被本机 sandbox 拒绝，后续普通 Node 离线运行；Docker 的资源限制实际保留。首次 Docker 自动权限审核超时后仅重试一次，编译随后实际成功。

### 复现与证据

```bash
node utxo-compiler/scripts/compile-timed-commit-compat.mjs
# 使用编译命令打印的对应路径：
node utxo-compiler/scripts/verify-timed-commit-compat.mjs \
  utxo-compiler/output/timed-commit-compat/2026-12-18T04-49-53-379Z/timed-commit-minimal.json
```

- 编译：`output/timed-commit-compat/2026-12-18T04-49-53-379Z/compile-results.json`。
- 回归：该目录下 `runtime-2026-12-18T04-51-50-397Z/results.json`。
- 兼容源码 SHA-256：`2dc04066c69ffa9a4e57fb88c47ff6ff74530259ff15cdb8e5ecaeb7f82baba2`。
- 兼容产物 SHA-256：`110f892d30b3b4e23a1fa09f1305ea10b013750d8bc57a071ea7d6ca792036a5`。
- 原版本轮结果：`output/timed-commit/2026-12-18T03-14-53-335Z/diagnosis-2026-12-18T04-52-11-950Z/results.json`。
- [独立证据摘要](evidence/2026-12-18-timed-commit-compat.json)；旧原版证据不覆盖。

**边界 / 下一步：**所测本地兼容行为通过，不是官方补丁、通用 Compiler 修复、安全审计或链上接受认证。仍没有时间机制、真实钱包 / API / 广播 / Compose / migration；测试密钥、秘密、签名值与完整交易不落盘。先保留此副本等待官方源码复核，后续仍在 UTXO Compiler 学习范围内，不推进 Bridge 或新增业务规则。
