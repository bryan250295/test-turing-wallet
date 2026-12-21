# 官方 Accumulator MultiSig：门槛、临时计数与新输出权限

整理及官方资料核对日期：**2026-12-17**。本笔记补存前续对话的学习解释，不把整理日期当作每段对话或实验的发生日期。

**最新状态 · 17 Dec 授权兼容修复：**另建明确标注的本地 `.ct` 副本，原版 Compiler 编译成功（仍有 **10 条警告**），最终 **208/208 SDK VM 回归符合预期：52 接受、156 按具体原因拒绝**。官方原文 / Compiler 未改，原版 0/12 失败历史保留。这不是官方发布或链上验收。前六节为源码解读，第七节为原版诊断，第八节为独立修复与验证。

## 1. 它是什么，不是什么？

**Accumulator MultiSig 是累计符合条件的签名数量，再与预设门槛比较的合约示例。**Compiler 是编译工具，MultiSig 与 Atomic Swap 是交给工具编译的 `.ct` 规则，不是另一种 Compiler。

来源：[官方 MultiSig 原文](https://docs.utxocompiler.com/boilerplate-contracts/accumulatorMultiSig)、[官方部署与调用说明](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract)。原文有 3 个公钥位置，参数为 `main(sigs: hex[3], pubKeys: hex[3], masks: bool[3])`；实例数据包括 `self.addr[i]` 与 `self.threshold`。

```text
创建方选定参与者的公钥哈希 + threshold
                      ↓ 钱包 / SDK 实例化已编译模板
             金额 + locking script 放入新 output
                      ↓ output 尚未花费时，即 UTXO
以后花费：提交本次交易的签名、公钥及 masks
                      ↓ 对被选择的位置
          公钥的 Hash160 是否等于该位置的 self.addr[i]？
          对应公钥能否验证本次交易签名？
                      ↓ 两项条件成立才计入
                 total = total + 1
                      ↓ 循环结束
       total ≥ self.threshold → 多签门槛检查通过
       total < self.threshold → 门槛检查拒绝
```

这是源码条件图，不是本地运行证据。`masks` 选择这次参与的位置，不是修改 threshold，也不会让一个位置自动获得一票。原文从位置 2、1、0 依次处理；上图省略栈操作，不改变条件。

Accumulator 指本次执行的累加器 `total`。**threshold 不是算出来的：它是预先设定的门槛。**签名数量也不是人数证明；为了用 Alice / Bob / John 作类比，下方明确假设三个位置配置不同的公钥。原文没有额外验证三个配置哈希彼此唯一，不能把它描述为链上身份认证或保证三个人独立持钥。

## 2. threshold 由谁决定，什么时候生效？

按官方实例化机制，创建输出的一方通过钱包 / SDK 填入实例门槛与公钥哈希。如果应用允许用户配置，用户可选择；官方示例没有规定一个供终端用户操作的 UI，也不能保证所有应用都开放此设置。

```text
创建时：选择三个不同公钥，threshold = 2
                    ↓ 写入新输出的 locking script
花费时：执行这个输出已有的门槛
                    ↓
不能在解锁参数里把此旧输出的 threshold 临时改成 1
```

依据：[Locking Script and Instance Data / Deployment Flow](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#locking-script-and-instance-data)。修改新输出的门槛，是构造另一个新输出的脚本，不能追溯修改已经锁定的旧输出。

## 3. 与 P2PKH、联名户口的类比

[官方 P2PKH](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh)中，创建输出时固定目标公钥哈希；Bob 以后花费时，提供公钥，以及用自己的私钥对本次花费交易生成的签名。私钥不交给脚本或 Compiler。

```text
P2PKH：Bob 公钥 + Bob 的本次交易签名
             ↓ 公钥哈希匹配、签名有效
         满足这一签名锁的条件

MultiSig：不同位置配置 Alice / Bob / John，threshold = 2
             ↓ 选择参与位置并分别检查
      Alice + Bob 合格 → 2，达到门槛
      Bob + John 合格  → 2，达到门槛
      仅 Bob 合格      → 1，不足门槛
```

以上是假设配置下的门槛推导，不是已执行的正反测试。完整脚本还须正常结束，并满足执行环境和交易其他规则；本课未验证错误签名在具体 VM flags 下的报错行为。

“联名户口的签署权限”是帮助理解的类比，不是银行产品、法律规则或 FD 定期存款机制：

| 假设三个位置使用不同公钥 | 门槛含义 |
| --- | --- |
| threshold = 1 | 三个配置位置中任意一个通过检查即可满足门槛，即 1-of-3 |
| threshold = 2 | 任意两个位置通过，即 2-of-3 |
| threshold = 3 | 三个位置均通过，即 3-of-3 |

**“任意一人”不等于“一定要 Alice”。**如果三个位置均配置不同参与者，threshold = 1 时其他位置也能满足门槛；官方示例没有“无论如何 Alice 必须签名”的附加谓词。签名授权的是花费，不表示签名者必须是收款人。

## 4. Accumulator 和官方 Counter 是不是一样？

不是。同样出现 `+1`，但一个是本次执行的统计，一个是跨输出的状态约束。

```text
Accumulator MultiSig：本次执行的临时 total
  Push(0) → 符合条件的位置 +1 → 与 threshold 比较 → 执行结束
  没有把这个 total 写入新输出，也没有要求下一次继承它

官方 Counter：旧输出状态 → 新输出状态
  核对父交易及旧 count 来源
                 ↓
  匹配模板的新输出 count 必须 = 旧 count + 1
                 ↓
  核对描述的输出哈希与 BVM.outputsHash 相同
                 ↓
  新 count 随符合条件的新输出延续
```

依据：[官方 Tutorial 2 Counter](https://docs.utxocompiler.com/tutorials/tutorial-2-counter#key-function-analysis)、[本仓库官方 Counter 解读](OFFICIAL-COUNTER.md)。Counter 不是默认付款次数，不是每个地址的交易编号，也不是普通转账自动附带的规则。MultiSig 虽用 alt stack 保存临时 total，却不因此成为跨 UTXO 保存的计数状态。

## 5. 三人多签全部转给 Max，新 UTXO 还是多签吗？

**由新输出设置的锁定脚本决定，不自动继承。**官方 MultiSig 原文没有要求新输出继续使用同一多签模板，也没有核对新输出布局或 `BVM.outputsHash`。这是对原文的静态推导，不是已验证的网络交易。

以下是对用户假设的示意：金额全部转出、无找零，暂忽略手续费；若要保持 Max 收到全额，实际手续费需要另行处理。本例不新增或修改合约。

```text
旧 UTXO：10 TBC
locking script：Alice / Bob / John，threshold = 3
                        ↓
三人对本次花费交易签名，满足旧输出的权限条件
                        ↓
旧 UTXO 完整花费；交易创建给 Max 的新输出
                        ↓ 新脚本由交易构造工具设置
           ┌────────────┴────────────┐
           ▼                         ▼
新脚本 = Max 的 P2PKH          新脚本 = 另一个多签实例
Max 以后提供自己的             以后按那个新实例的
公钥 + 交易签名                 公钥配置与 threshold 花费
```

**旧脚本决定这次谁能花；新脚本决定以后谁能花。**原先三人的签名用于授权花费旧输出，不会自动变成 Max 新输出的多签条件。交易构造职责依据：[官方部署 / 调用的 recipientScript 输出示例](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#call-example)。

## 6. 问答归档时的边界（后续实验见第七节）

- **研究发现：**重新核对上述官方原文，并保存可复习的条件图、生命周期对比和 Max 例子；图中参与者名称、threshold=2/3、10 TBC 是明确假设，不是官方测试向量。
- **未执行：**本课没有 MultiSig 编译、SDK VM / debugger 测试、API 调用、真实钱包、广播或部署；没有改动官方合约、启动 Docker / Compose 或 migration。历史 Atomic Swap 20/20 不是本课验证数量。
- **计划 / 尚未验证：**下次推进时先保存并编译官方原文，官方说明要求 `--asa` 或 `--allow-subscope-altstack`；再核对产物和正反路径，不能因源码门槛逻辑看起来合理就声称脚本已经验通。若遇到不兼容，先记录，不擅自修订官方示例。
- **范围决定：**当前先学习 UTXO Compiler。Bridge、双链协调或实际多签产品开发留待后续独立阶段；示例学习不代表产品完成。

口述版：“先把哪些公钥能参与、至少需要几份有效签名写进输出。以后花费时，合约检查被选择位置的公钥和签名，累计合格数量，再对比门槛。这个累计值只属于本次执行；收款方的新输出使用什么权限，要看新输出自己的锁定脚本。”

## 7. 17 Dec 官方原文本地编译与 SDK VM 诊断

### 编译结果：成功，有警告，不代表脚本可用

保存的 [accumulatorMultiSig.ct](contracts/official/accumulatorMultiSig.ct) 与本次核对的[官方原文](https://docs.utxocompiler.com/boilerplate-contracts/accumulatorMultiSig)代码一致，仅作文件落盘。SHA256 `52b288913433091a467432e5605e415e4c99f8207c684d4719cbbf5cce2fa31a`。编译器仍为官方原版 v1.0.0，SHA256 `30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c`，未使用先前独立实验补丁。

按官方说明加 `--asa` 后，编译退出 0、生成 JSON，**有 6 条警告，不是无警告编译**：三条找不到 `total` 栈位置的 scope cleanup 警告、两条循环生成元素赋值提示、一条 `i` rebinding 警告。它们是实际诊断信息，不直接等同于所有问题的完整根因。

### ABI：不是压入三个数组对象，而是按模板展开为 9 项

```text
main(sigs: hex[3], pubKeys: hex[3], masks: bool[3])
                          ↓ 本次产物 unlock.main
先压：sig0 → sig1 → sig2 → pub0 → pub1 → pub2 → mask0 → mask1 → mask2
栈底 ──────────────────────────────────────────────────────── 栈顶
                          ↓ 原文从 i=2 开始
先消费 mask2，再走位置 2；之后应继续位置 1、0
```

产物占位符下标为 `[0x00] / [0x51] / [0x52]`，本地适配器明确映射到数组 0 / 1 / 2；不能把 0x51 当数组下标 81。实例占位符实际为 `<self.addr0>`、`<self.addr1>`、`<self.addr2>`、`<self.threshold>`，不能凭源码外观假定 JSON 保留 `addr[i]`。门槛 1…3 使用 `OP_1`…`OP_3` 最小编码；三个哈希使用完整数据 push。

本地工具的 1…3 参数范围只是测试夹具保护，不是给官方原文增加的链上限制。测试密钥、签名、公钥只在内存生成，不保存完整签名交易；每份签名在进入合约 VM 前，均用 SDK sighash.verify 对其签名公钥独立验证。交易版本 10，合成输入 10000、输出 9000 **raw units**，不是实际钱包资金或官方金额规则。

### 实际失败图：三人全选，第一轮成功后栈布局偏移

下图是最终诊断中 `threshold-3-masks-111` 的实际标签跟踪；只保存参数名和小数值标签，不保存密钥、签名值或完整交易。chunk 从 0 开始，只对应这个固定产物。

```text
按 ABI 提供三份有效签名 + 三个不同公钥 + masks [1,1,1]
                           ↓ 先处理位置 2
chunk 15：CheckSig 返回真，公钥哈希也匹配
                           ↓ total 0→1，放入辅助栈
chunk 19 后主栈（底→顶）：sig0 sig1 pub0 pub1 mask0 mask1
                           ↓ chunk 20：OP_DROP
实际删去 mask1，主栈变成：sig0 sig1 pub0 pub1 mask0
                           ↓ 下一轮错位
本应使用 pub1 的位置读到了 pub0
chunk 41 OP_2ROT 后，CHECKSIG 的两项变成 sig0、sig1
                           ↓ chunk 42
把 sig1 当公钥 → SCRIPT_ERR_PUBKEYTYPE
没有执行到最终 threshold 比较
```

这是“当前原版产物 + 本地 SDK 1.0.31 + 已核对的 ABI 适配器”下的行为证据。分支清理与栈位置不一致可在所测轨迹中定位；不能据此宣称已还原 Compiler 完整根因、所有版本有缺陷或链上运行也相同。

### 29 场景的最终结果，不是“17/29 测试通过”

运行环境 `tbc-lib-js 1.0.31`，默认 flags `870366`。遍历 threshold=1/2/3 与全部 8 个 masks 组合，共 24 个配置；再加错误签名方、错误公钥哈希但有效签名、空签名、签名后改输出、公钥位置交换 5 个负例。

| 场景组 | 最终实际结果 | 可证明什么 / 不能证明什么 |
| --- | --- | --- |
| 12 个按源码门槛应接受的配置 | 接受 **0/12** | 正例未验通；诊断命令退出 1 |
| masks 000，门槛 1 / 2 / 3 | chunk 86，NUMEQUALVERIFY 拒绝 | 三个全未选样本实际到达并未通过门槛检查 |
| masks 100 | chunk 74，INVALID_STACK_OPERATION | 提前栈错误，不能当作门槛防线有效 |
| masks 010 / 110 | chunk 42，SIG_NULLFAIL | 当前栈布局与签名验证不匹配，不是正确数据已被认可 |
| masks 001 / 011 | chunk 80，INVALID_STACK_OPERATION | 尚未到达最终门槛比较 |
| masks 101 / 111 | chunk 42，PUBKEYTYPE | 含上述三人全选轨迹，签名被当公钥 |
| 签名后修改输出 | chunk 15，SIG_NULLFAIL | 第一轮签名检查实际拒绝了被改交易 |
| 其余 4 个输入破坏负例 | chunk 42，PUBKEYTYPE | 被栈错位提前拦截，不能算各自目标防线验通 |

全部 29 个样本实际都拒绝。17 个“应拒绝且确实拒绝”仅是接受布尔值相同，**不是 17 个目标检查通过**；错误种类与到达位置必须一起看。这不是成功回归套件。

### 适配器自己的首轮错误也保留

首轮诊断把 threshold 的小整数编码成单字节数据 push，导致 masks 000 的三个样本在 chunk 83 提前报 MINIMALDATA。这是本地适配器问题，**不能归因于官方 Compiler**。后续只把实例化工具改成最小小整数 opcode，并保存为新的诊断目录；官方 `.ct` 与产物始终未改。最终三个全未选样本到达 chunk 86 的门槛拒绝；其他正例失败仍然复现。两轮各 29 次，不合并成“58 个不同测试”或重复计功。

### 复现、证据与下一步

```bash
# 现有原版镜像；顺序运行无网络、1 CPU / 128 MiB、自动删除的临时容器
node utxo-compiler/scripts/compile-official-multisig.mjs

# 原文诊断，退出 1 表示正例未验通，不是通过
node utxo-compiler/scripts/diagnose-official-multisig.mjs \
  utxo-compiler/output/official-multisig/2026-12-17T11-48-30-316Z/accumulatorMultiSig.json
```

产物 SHA256 `d5bc76ba40cd08f6e3901c281a94848486b48a6981fcbde6557c89510497fd3a`。编译记录 `output/official-multisig/2026-12-17T11-48-30-316Z/compile-results.json`；最终 VM 记录在其 `diagnosis-2026-12-17T11-50-58-501Z/results.json`，首轮在 `diagnosis-2026-12-17T11-49-56-160Z/`。[可追踪证据摘要](evidence/2026-12-17-official-multisig.json)。

没有改动官方源代码 / Compiler，没有使用 experimental debugger；未启动整个项目、Compose、migration、真实钱包、API 或广播。本轮只编译与诊断，**不是修复完成**。下一步保留证据，核对官方调用约定及 Compiler 分支栈清理；若要开发兼容修改，需另行明确授权、单独标注并重新验证，不能静默替换官方教学原文。

## 8. 17 Dec 后续授权：独立源码兼容版 208/208

用户继续授权修复后，新建 [accumulator-multisig-minimal.ct](contracts/compat/accumulator-multisig-minimal.ct)，第一行标明 LOCAL compatibility copy。**官方 `.ct` 和 v1.0.0 二进制均不修改，不把本地副本替换成官方教学基线。**这次解决的是该工具链所测脚本的兼容执行，不是修复 Compiler 通用代码生成器。

### 保持规则，只调整累计值的栈生命周期

```text
每个被 masks 选择的位置
          ↓ total 暂留辅助栈，不挡住公钥 / 签名参数
公钥哈希匹配 AND 本次交易签名有效？
          ├─ 条件成立 → SetMain(total) → total +1
          └─ 条件不成立且 VM 继续 → SetMain(total) → total +0
          ↓ SetAlt(total) + Keep(total)
累计值回辅助栈，标记跨子作用域保留；不误删后续 mask
          ↓ 下一位置仍按同一 ABI 处理
三位均合格时：total 0 → 1 → 2 → 3
          ↓ 所有位置处理完
NumEqualVerify(total ≥ threshold, 1)
          ├─ 不足 → 中止，不能走到 Push
          └─ 达标 → Push(1) → 主栈仅 01，辅助栈为空
```

图中 `Keep` 是官方文档定义的编译期保留标记，不是额外的链上验签规则。三项修改：

| 修改 | 原因与保持的内容 |
| --- | --- |
| 把 `SetMain(total)` 延后到哈希 / 签名条件之后、两个分支各自加载 | 计数暂不进入验签参数栈，避免当前 codegen 在第二位置产生错误的数据搬移；仍保持同一检查和 +1 / +0 |
| 两个内层分支的 `SetAlt(total)` 后加 `Keep(total)` | 避免子作用域清理把后续 mask 当累计值丢弃；本次产物不再含原来的那六条分支末尾 OP_DROP |
| 最终 NumEqualVerify 后加 `Push(1)` | 只在门槛检查成功后留下执行成功值；不足门槛或签名失败会先中止，不能绕过检查 |

依据：[官方 Keep / SetAlt / SetMain / Push](https://docs.utxocompiler.com/references/builtin-functions)、[Alt Stack 与跨作用域状态](https://docs.utxocompiler.com/advanced/altstack-and-multi-function)。**这些操作的本地组合是授权兼容修改，不是官方补丁。**ABI 的三个数组、9 项解锁顺序、四个实例占位符、masks 选择、哈希匹配及 threshold 谓词保持不变。

### 中间失败保留，不能只报告最后成功

| 试验副本 | 实际结果 |
| --- | --- |
| 把 SetAlt 挪到内层 if/else 外，再补最终真值 | 编译失败，1 error / 1 warning：编译期符号表找不到 total。保留源码快照，没有产物 |
| 原结构只加两个 Keep + 最终 Push | 编译成功，10 warnings；208 场景仅 140 符合预期，19 接受 / 预期 52。误删 mask 已消失，但位置 1 验签数据搬移仍不正确，三人全签报 SIG_NULLFAIL |
| **再把 SetMain 延后至条件之后（最终）** | **编译成功，10 warnings；208/208，52 接受、156 拒绝，命令退出 0** |

最终警告为 6 条 Keep 返回未使用、1 条 Push 返回未使用、2 条循环生成元素提示、1 条 i rebinding；原来的 total 清理栈位置警告不再出现，但不能称为无警告或完整 Compiler 修复。

### 208 场景具体验证了什么？

运行环境 SDK `tbc-lib-js 1.0.31`、默认 flags `870366`；与原版诊断使用相同的 9 项 ABI 和最小门槛编码。只在进程内生成三个不同测试公钥与一个错误签名方；每份生成签名都先用 SDK sighash.verify 独立检查，再进行指定的破坏或置空。

| 场景组 | 数量 / 结果 |
| --- | --- |
| 3 门槛 × 8 masks × 8 有效 / 空签名组合 | 192；逐个核对实际累计值等于“被选中且签名有效”的数量，48 接受、144 在门槛检查拒绝 |
| 错误签名方 × 3 位置 | 3；准确报 SIG_NULLFAIL，不把其他提前错误算通过 |
| 公钥哈希不匹配、签名对所提供公钥有效，门槛 3 | 3；实际计数 2，在门槛处 NUMEQUALVERIFY 拒绝 |
| 同样有一个公钥哈希不匹配，但另外两个有效、门槛 2 | 3；实际计数 2，接受，验证条件不成立分支不会错误多计 |
| 签名后改输出，分别选择三个不同位置 | 3；SIG_NULLFAIL 拒绝，验证交易签名绑定 |
| 公钥位置交换 | 1；SIG_NULLFAIL 拒绝 |
| 未选择位置放无效公钥 / 签名数据 | 1；另外两个选中有效，计数 2 并接受；没有误处理未选位置 |
| 所有位置未选择且参数为无效数据 | 1；计数 0，在门槛处拒绝，不能凭垃圾数据获票 |
| 门槛 2、三人全选，其中一份非空签名无效 | 1；SIG_NULLFAIL 提前拒绝，即使另外两份正确也不能承诺自动忽略坏签名 |

**52 个成功场景均检查主栈严格只剩 `01`，辅助栈为 0 项。**156 个失败场景中，148 个在实际门槛检查报 NUMEQUALVERIFY，8 个在签名检查报 SIG_NULLFAIL；对每一个有预期累计值的场景，都核对了进入门槛比较前的实际数值。三人全签样本记录的辅助栈计数为 **[0, 1, 2, 3]**。

这里必须补清楚先前概念图的执行边界：源码有 `+0` 分支，但 SDK 默认 NULLFAIL 规则下，被选择的非空错误签名可能直接中止；不是所有无效签名都可以安静地当作 0 票。矩阵中的“无效”使用空签名；非空坏签名单独验证。依据是本次固定 SDK 的实际结果，不推广为所有 flags 或所有 VM 的行为。

### 复现与证据

```bash
node utxo-compiler/scripts/compile-multisig-compat.mjs
node utxo-compiler/scripts/verify-multisig-compat.mjs \
  utxo-compiler/output/multisig-compat/2026-12-17T12-43-30-998Z/accumulator-multisig-minimal.json
```

最终源码 SHA256 `1a590d2f4366b0daa8ae654d4c0edf7b1bb97d6a0847791eea5fd8d54e4c9008`；产物 SHA256 `0bd6cb22eedf1ca74c8e4f671e295468f55e934ec18b7f7734b962921d52cbac`。编译记录在 `output/multisig-compat/2026-12-17T12-43-30-998Z/compile-results.json`，最终回归在其 `runtime-2026-12-17T12-43-51-189Z/results.json`。初次编译失败目录 `2026-12-17T12-39-53-436Z`，Keep-only 部分失败目录 `2026-12-17T12-40-35-874Z/runtime-2026-12-17T12-43-06-831Z` 均保留。[摘要证据](evidence/2026-12-17-multisig-compat.json)。

编译脚本对原文 SHA、原版 binary SHA 和允许的源码差异逐项断言。最终回归脚本对产物与源码快照 SHA、ABI、实际计数、特定拒绝原因及成功时干净的栈均作检查，不把“任意失败”当作通过。中间 140/208 和最终 208/208 来自不同副本，不能合计成 416 个不同回归成果。

**边界 / 下一步：**只证明这份兼容源码在当前 SDK 与样本中的行为符合预期，不是官方认定的补丁、Compiler 全面修复、安全审计、节点接收或正式多签产品。原版 0/12 的历史记录未重写，本次没有重跑原版全部诊断；只核对其源文件未改。没有真实钱包、API、广播、Compose、migration 或 experimental debugger。拿到官方对应源码后再比较修复方向，当前不用于真实资金。
