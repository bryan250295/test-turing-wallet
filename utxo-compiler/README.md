# UTXO Compiler 学习实验

**教学规范 · 2026-12-15：只依据官方文档、示例及代码。**白话解释与图解必须保持官方规则；没有官方依据的内容明确标为尚未确认，不再以自拟付款业务解释官方 Counter。Counter 正式教学入口：[官方 Counter 解读](OFFICIAL-COUNTER.md)。下方及旧实验说明里的自定义 Counter 仅保留为历史记录，不是官方示例的替代品。

第一节：P2PKH 编译与离线花费验证。第二节：[Counter 状态延续实验](COUNTER.md)（已编译，16/16 离线 VM 场景符合预期）。学习日期：2026-12-13，归入 14–20 Dec 周报的 `pre-period preparation`。

2026-12-14 补充：将对话里的白话解释、解锁流程图、指令对照和示例整理到本文件；这是学习材料改进，不是新增编译、测试或链上部署。

**2026-12-15 官方原版本地实验：**Tutorial 2 原文在官方 v1.0.0 下因 `self.count` 未声明固定字节长度而编译失败（2 errors、31 warnings）；另一份官方 Counter boilerplate 原文编译成功（31 warnings），在已安装 JS VM 默认条件下 4/4 离线场景符合预期。后续差分已定位内置 debugger 的 `OP_PARTIAL_HASH` 结果与完整脚本 SHA-256 不一致，导致父 TXID 比较失败；尚未修复官方二进制。两份官方源码分开保存，没有修改原文或广播交易。来源、图解、命令及完整边界见 [官方 Counter 执行记录](OFFICIAL-COUNTER.md#15-dec-本地执行记录两个官方版本必须分开)。

**2026-12-16 最小兼容版修复：**经用户授权，另建 [tutorial-counter-hex8.ct](contracts/compat/tutorial-counter-hex8.ct)，仅增加 `__init__(count: hex8)` 和 `self.count = count`，两个验证函数逐字保留；官方原文没有覆盖。兼容版编译成功（仍有 31 warnings），6/6 离线 JS VM 场景符合预期；初值 1 的完整脚本与官方 boilerplate 逐字节一致。原文仍复现编译失败，内置 debugger 差异仍未修复。这是本地兼容修改，不是官方发布的补丁或链上部署。详见 [修复依据、图解及复现命令](OFFICIAL-COUNTER.md#16-dec-tutorial-2-最小兼容版已编译与离线回归)。

**2026-12-16 debugger 后续排查：**已用官方节点向量和单条 `OP_PARTIAL_HASH` 探针定位发布二进制的续算路径：把 midstate 当普通数据拼接后重新 SHA-256，而不是恢复内部状态。普通完整哈希符合，两个续算向量不符合，诊断命令明确退出 1；**不是修复成功**。已查官方入口尚未找到这版 compiler/debugger 的可重建源码，需对应源码或修正版才能继续；暂不推进下一课。详见 [原因、图解与修复阻塞](OFFICIAL-COUNTER.md#16-dec-debugger-续算路径定位与修复阻塞)。

**2026-12-16 授权二进制局部还原：**只读分析得到 [OP_PARTIAL_HASH 可读伪代码](analysis/op-partial-hash.pseudo.cpp) 与本地行为模型；16 个指令锚点、4 条原始错误字符串自动核对，模型匹配此前 3/3 真实日志，另有 12/12 模型检查。不是官方源代码、可构建 Compiler 或修复；历史正确哈希仍为 1/3。本轮 Docker 未运行，没有新增 debugger 实跑。程序自报的构建 hash 尚未确认所属仓库。[方法、图解、证据与限制](OFFICIAL-COUNTER.md#16-dec-二进制局部还原可读伪代码不是官方源码或修复)。

**2026-12-16 后续授权修复（最新状态）：**独立实验二进制副本已修正所测有效输入的 `OP_PARTIAL_HASH` 续算与 `OP_BIN2NUM` 小端数值解读：实际 debugger 哈希 3/3、数值 9/9、完整官方 Counter 4/4 符合预期，新的 SDK 对照也为 4/4。原版和官方合约均未修改，未安装副本为默认。CLI 多函数参数组顺序问题仅以逐字节核对的官方 ABI 栈绕过，并未修复；其他 opcode、非法输入与 OOM 等也不在验收范围。这不是官方发布或生产可用认证。[补丁、解说图、复现命令与全部边界](OFFICIAL-COUNTER.md#16-dec-后续授权修复独立实验副本通过所测场景官方原版保留)。

**2026-12-16 下一官方示例：Atomic Swap（未验通）。**学习了单入口的哈希锁领取 / 超时退款分支；原文编译成功，但 SDK VM 的 4 个预期正例接受 0 个：领取最终空栈，退款读取 sequence 时切片越界。没有修改官方原文或应用实验补丁；不能把编译成功、或被提前错误拦截的退款反例，当作可用性验证。[分支图、诊断和完整边界](ATOMIC-SWAP.md)。

**2026-12-16 Atomic Swap 后续授权修复（最新）：**另建明确标注的本地兼容源码，仅调整 sequence 切片、无符号 locktime 解码与分支成功后的最终真值。原版 Compiler 编译成功，最终 SDK VM **20/20** 场景符合预期（11 接受、9 按具体原因拒绝）；原文及二进制没有修改，原版 0/4 历史结果与中间失败均保留。这不是官方补丁、链上部署或完整双链交换验收。[三项改动图解、回归及边界](ATOMIC-SWAP.md#16-dec-授权的本地兼容副本2020-离线回归)。

**2026-12-17 MultiSig 学习问答已归档：**按官方 Accumulator MultiSig 原文说明 threshold 的创建时设定、masks 与有效位置累计、联名签署权限类比、与 Counter 状态延续的区别，以及三人多签转给 Max 时新输出不自动继承多签的图解。仅是源码研究与概念推导，**尚未编译或测试 MultiSig**；本次不启动 Docker / migration，不开发 Bridge。[完整解说与图解](MULTISIG.md)。

**2026-12-17 MultiSig 后续实际执行（原版诊断）：**官方原文以原版 v1.0.0 加 `--asa` 编译成功，6 条警告；最终 29 个 SDK VM 场景中，12 个预期正例 **0/12 接受**，诊断退出 1。ABI 9 项、实例参数及签名已核对；三人全选时第一轮后 OP_DROP 删去后续 mask，引发后续栈错位。适配器首轮小整数编码问题已独立修正且旧日志保留，不归因于官方 Compiler。没有修改原文 / 二进制或部署；不是修复成功，也不能把 17 个被拒负例说成防线全部验通。[ABI、实际失败图及证据](MULTISIG.md#7-17-dec-官方原文本地编译与-sdk-vm-诊断)。

**2026-12-17 MultiSig 后续授权兼容修复（最新状态）：**独立 `.ct` 副本延后加载 total、用 Keep 标记保留，并在门槛成功后 Push 真值；官方原文及 Compiler 不变。编译成功（仍有 10 warnings），最终 **208/208 SDK VM 回归**：52 接受、156 按特定检查拒绝；所有可预期的累计值与成功时单项真值 / 空辅助栈均核对。三人全签计数实际为 0→1→2→3。先前编译失败及 140/208 部分失败记录保留；非空坏签名在默认 flags 下可触发 NULLFAIL，不能说总能忽略。非官方补丁、未上链或安全审计。[修复图解、完整回归与边界](MULTISIG.md#8-17-dec-后续授权独立源码兼容版-208208)。

**2026-12-18 下一官方示例 Timed Commit（原版未验通）：**核对原文后确认 path=1 为秘密哈希 + Alice 签名，其他 path 为 Alice / Bob 双签；当前源码没有时间谓词，不能凭名称补上期限。原版编译退出 0（日志为空），19 个 SDK 场景中 8 个预期正例完成所需检查却最终空栈，接受 **0/8**；11 个负例在具体预期检查拒绝，诊断整体退出 1。未修改原文 / Compiler，未实施兼容修复或添加业务规则。[分支图、参数分工、失败轨迹及完整证据](TIMED-COMMIT.md)。

**2026-12-18 Timed Commit 后续授权兼容修复（最新）：**另建 LOCAL 副本，仅在原分支后补 `Push(1)`，原版 Compiler 编译成功（仍 1 warning）。产物自动核对只比原版多末尾 OP_1，ABI / 解锁模板不变；最终 SDK **100/100：17 接受、83 按具体原因拒绝**，全部成功结束栈及每例哈希 / 验签次数核对。本轮原版重放仍 0/8，不混算通过；没有加入时间或业务规则。已补全用途、路线选择、秘密 S 与哈希 H 的问答图解。非官方补丁、未上链或安全审计。[完整修复、图解、命令与边界](TIMED-COMMIT.md#7-18-dec-后续授权独立兼容版-100100)。

**2026-12-18 下一官方示例 Coin Toss（原文编译 + 本地 SDK 验证）：**从官方原站逐字核对 644 字节原文，原版 Compiler 编译 exit 0，无源码或二进制补丁。本地 SDK 36/36 符合预期（8 接受、28 拒绝）：两份 Hash256 承诺均匹配后，揭示相同或 Alice 揭示等于 self.N 时检查 Bob 签名，否则检查 Alice 签名。只有一份 sig，不是多签门槛。保存 Alice / Bob 分支图、双哈希差异与边界；不证明公平随机、超时或自动付款，不是官方 debugger / 链上验收。初次 Docker 未就绪的预检查失败保留为环境历史。[完整图解、来源与独立验证](COIN-TOSS.md)。

**2026-12-18 Coin Toss 栈与 Clone 学习：**依据官方发布包语法 §7 和原版实际产物，补充栈顶 / 栈底、参数压入、Alice 的 OP_2 OP_PICK、Bob 的 OP_OVER、数据消耗与 UTXO 花费的区别。新执行 6/6 本地 SDK 符号轨迹（3 接受、3 拒绝，86 个栈检查点一致），显示只执行选中的验签分支，无失败后换人重试。初轮追踪工具漏登记错误哈希符号的 exit 1 单独保留，不归因于 Compiler；源码、产物未改，没有重编译、Docker、API、钱包或广播。不和此前 36/36 合并计数。[栈图与实际轨迹](COIN-TOSS.md#6-栈stack是什么为什么要-clone)。

**2026-12-18 官方 Clone 编译阶段记录：**官方 [clone.ct](contracts/official/clone.ct) 与网页代码块核对一致、规则未改；用户打开 Docker 后，原版 v1.0.0 加 --asa 编译退出 0，30 条警告，生成 256 字节锁定脚本。两个公开函数的父交易 17 项 / 新输出 12 项模板及产物等 5/5 静态检查通过，该阶段没有运行 VM。较早 DNS / Docker 等待记录保留在笔记；[实际 ABI、调用图与边界](CLONE.md#9-原版编译成功先读实际-abi再做花费验证18-dec)。仅顺序两个无网络、1 CPU / 128 MiB 临时容器，无 Compose、migration、链 API、钱包、广播或部署；后续 VM 结果见下一段。

**2026-12-18 Clone 后续 SDK 实测：有边界差异，未修复。**常规 10/10、分段对照 2/2 符合预期；另两个完整脚本身份探针被非预期接受，验证命令退出 1，不是全部通过。Node crypto 独立核对 14 组夹具 / 轨迹，确认改变候选新脚本可执行后缀时，旧来源与新输出分别绑定真实合成交易，但相同 Value / Size / PartialHash 仍未阻止该变化。仅限固定原版字节码、SDK 1.0.31 / flags 870366 的本地观察；不宣称节点 / 网络可利用或已通过安全审计。未改官方源码 / 产物，未重编译、运行 Docker、操作钱包或广播。[正反例、边界图及证据](CLONE.md#10-本地-sdk-验证常规符合但完整脚本身份有反例18-dec)。

**2026-12-18 Clone 原版 debugger 复核：尚未取得等价验证。**5 组 SDK 重放 / 原版 debugger 对照：带前缀两例在父来源 PC 95 提前失败；未分段正例及改后缀案例均执行到结尾，但 debugger 最终多出一项，不能当成与 SDK 验收一致；错误金额对照均在 PC 212 拒绝。比较命令退出 1，原始证据审计 5/5 退出 0（不是合约通过）。原版源码 / 二进制 / 程序未改，未用实验补丁；6 个顺序无网络、1 CPU / 128 MiB 自动移除容器，无项目、migration、节点或广播。[结果分层、解释图及命令](CLONE.md#11-原版官方-debugger-对照执行完不等于验收通过18-dec)。

**2026-12-19 Clone 正例追踪：工具差异已定位，未修复。**仅用两个原脚本正例：带前缀时同栈输入执行 PC 68 OP_PARTIAL_HASH 后首次出现不同结果，继而在 PC 95 父交易核对失败，精确符合此前发布版行为模型；未分段时 172 个可对齐 cursor 的主 / 辅助栈一致，但 debugger 在 OP_RETURN 后继续压入尾部数据。2/2 保存轨迹审计通过仅表示证据一致，不是兼容验收。无原文 / 二进制修改或真实交易；两限资源容器已清理。[原因图、逐步证据和官方待确认问题](CLONE.md#12-正例追踪定位-partialhash-与-op_return-差异19-dec)。

**2026-12-19 官方复核材料：已准备，未发送。**[可直接转交的说明与复现步骤](CLONE-OFFICIAL-REVIEW.md)，附 10 文件、10786 字节的白名单 ZIP，仅含两个原脚本合成正例。5/5 打包内容检查通过，不是新增 VM 测试；无 Docker、网络或外发。[附件位置与校验值](CLONE.md#13-官方复核说明与最小附件已准备19-dec未发送)。

**2026-12-19 下一示例 Auction：完成官方源码学习，尚未编译。**已直接保存并核对当前原文 158 行 / 7073 字节，包含初始化函数。出价路径检查 output 0 更高金额及新 bidder，output 1 退还旧金额，并绑定输出哈希；关闭路径检查非 final sequence、截止 locktime 与 auctioneer 签名。保留源码中的分支边界，不把它说成完整拍卖 / 自动交割。未启动 Docker、编译器或 VM；旧版工具兼容性仍待验证。[源码规则、John / Alice / Bob 示例与解释图](AUCTION.md)。

**2026-12-19 Auction 后续原版编译成功：**未修改原文，以 v1.0.0 / --asa 生成模板，退出 0，32 warnings。5/5 静态产物 / ABI 检查通过：3 个构造参数、1 个 main（5 参数），展开为 sig → newBidder → ctx12 → pretx17 → path 共 32 项。三个实例占位符仍未填值，不是完成的交易脚本；没有 VM 场景或安全验收。两顺序无网络、1 CPU / 128 MiB 临时容器已清理，无项目或 migration。[模板分工图、警告与实际 ABI](AUCTION.md#6-原版编译与实际-abi模板成功不是花费通过19-dec)。前段保留源码研究阶段记录，不是当前仍未编译。

**2026-12-19 Auction 最新：SDK 功能扩展为 8/8 符合预期。**保留[首轮填值 / 4 场景记录](AUCTION.md#7-sdk-实例填值与-4-个本地功能场景19-dec)，新增出价相等 / 更低与退款少 1 / 多 1 四例，均在预期金额检查点拒绝。扩展套件含原四例重放，合计 2 接受、6 拒绝，不累计为 12。填值脚本仍为 354 字节（320 + 34）；只验本地 input 0，非完整或链上交易。CLI --fill 不兼容未修复，官方源码 / 产物 / 二进制 / SDK 均未改；本轮无 Docker、项目、migration、API 或广播。[金额条件解释图、具体数值及回归证据](AUCTION.md#8-出价必须提高退款必须刚好等于旧金额基本回归19-dec)。

**2026-12-20 下一课：Ordinal Lock 官方源码学习，未编译。**先复习 Auction 的出价 / 关闭路线，再核对官方 69 行 / 3095 字节原文：购买路径要求 output 0 为目标哈希的 1 个最小单位 P2PKH 输出，output 1 按固定价格付给 seller，并绑定实际输出承诺；取消路径验证 seller 公钥哈希和签名。没有添加截止值 / 多签或自动交割含义，未把 Auction 8/8 算作本例测试；本轮无 Docker、Compiler、VM、项目、migration 或广播。[Alice / Bob 图解、参数、口述版与来源](ORDINAL-LOCK.md)。

## 16 Dec 下一课：ABI、实例数据与解锁参数

**ABI 是编译产物里的“调用参数说明”，不是新的验证规则，也不是区块链 API。**它告诉调用工具公开函数叫什么、需要哪些参数及其类型；工具仍须把这些数据编码成脚本。此处将 ABI 译为合约的调用接口说明；具体字段以本次官方产物为准。

本课依据 [官方 Tutorial 1](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh)、[Deploy / Call 的 Compilation Output、Locking Script and Instance Data、Unlocking Script Structure](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract)（2026-12-16 核对）。下图是官方 P2PKH 的概念分工，不是链上部署证明。

```text
官方 tutorial-p2pkh.ct：公钥哈希匹配 + 签名有效
                         │ 原版 Compiler 编译一次
                         ▼
              JSON 编译产物：三部分配合
              ├─ lock.hex：含 <self.pubKeyHash> 的锁定模板
              ├─ abi：verify(sig: hex, pubKey: hex)
              └─ unlock.verify：<sig><pubKey>
                         │
       ┌─────────────────┴───────────────────┐
       ▼ 创建输出前                          ▼ 将来花费时
SDK 填入目标公钥的 HASH160              钱包 / 测试 SDK 对本次交易签名
（实例数据；这里是 20 字节）             按 ABI 编码两个 push：sig → pubKey
       ↓ 完整 locking script                 ↓ unlocking script
金额 + locking script 放入 output      新交易 input 引用旧 output
       └─────────────────┬───────────────────┘
                         ▼ 执行旧输出的脚本
            HASH160(pubKey) = 锁定哈希？签名有效？
              ├─ 两项满足 → 相关脚本条件通过
              └─ 任一失败 → 拒绝这次花费
```

### 创建时填什么，花费时交什么？

| 项目 | 在哪里 | 何时提供 | 本例的作用 |
| --- | --- | --- | --- |
| `self.pubKeyHash` | 锁定模板的实例占位符 | SDK 创建输出前填入 | 固定以后要匹配的目标公钥哈希；不是签名 |
| `sig` | `abi[0].params[0]` / 解锁脚本第一个 push | 花费时 | 针对本次交易的签名；不是私钥 |
| `pubKey` | `abi[0].params[1]` / 解锁脚本第二个 push | 花费时 | 计算哈希并验证该签名的公钥 |

**构造参数（constructor parameters）与实例数据的关系：**发布包 `doc/GRAMMAR_SPECIFICATION.md` §3.2 给出 `__init__` 接收参数再赋给 `self.pubKeyHash` 的语法；它描述如何设置实例成员，不是以后每次解锁都再运行一次的公开函数。本课没有给官方 P2PKH 原文添加构造函数。

```text
发布包的构造语法示意（非本次 P2PKH 原文）
__init__(pubKeyH: hex) → self.pubKeyHash = pubKeyH → 实例模板占位符

本次官方 P2PKH 原文（实际观测）
没有 __init__ / 没有 constructorParams 字段
                  ↓ 但 lock.hex 仍含 <self.pubKeyHash>
SDK 必须检查并填完占位符；不能因没有 constructorParams 就忽略它。
```

语法依据：[官方 v1.0.0 下载](https://docs.utxocompiler.com/downloads)，本地包文件 `.cache/utxo_compiler-v1.0.0/doc/GRAMMAR_SPECIFICATION.md` §3.2；包 SHA-256 为 `09fe5ed89e8334413464395a4f1eb872f51ee87b0ea0d8cb9be187e1ce8d6490`。网页与发布包是不同证据，不能假设所有版本都输出相同 metadata。

### 一个容易漏掉的字节：push 长度

本次原版产物 `lock.hex` 为 `76a9<self.pubKeyHash>88ac`。本地 SDK 观察表明，替换位置需要**整个数据 push**，不是只塞 20 字节哈希：

```text
20 字节 HASH160
      ↓ SDK Script.add(buffer) 编码
14 + 20 字节 HASH160       ← 14（十六进制）表示后面有 20 字节数据
      ↓ 替换模板
76 a9 14 [20 字节 HASH160] 88 ac  ← 共 25 字节
```

官方 Deploy 示例中的 `pubKeyHashHex` 是简化写法，不能仅凭变量名认定已经包含 push 编码。本课以实际编译模板及 SDK 标准 P2PKH 字节一致性断言核对；不把这个 P2PKH 专用替换函数推广为通用类型编码器。

单公开函数本例按 `sig → pubKey` 压入数据，公钥在栈顶。**不要推广成所有合约都按函数声明顺序拼参数组。**[官方多函数调用说明](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#public-function-execution-order)要求函数按源码顺序执行、参数组反向压栈，组内按 `unlock` 模板；本课未新增多函数运行测试。

### 16 Dec 自动验证：原版编译器 + SDK VM，未用实验 debugger

复现命令：

```bash
node utxo-compiler/scripts/learn-p2pkh-abi.mjs
```

- 新保存的 [tutorial-p2pkh.ct](contracts/official/tutorial-p2pkh.ct) 与本次核对的官方 Tutorial 1 六行代码一致；没有用历史变量改写版或新增构造声明。
- 容器内原版可执行文件 SHA-256 校验通过：`30fd6514…0ff2221c`；编译成功，**1 条 result 未使用警告**，不是无警告构建。
- **5/5 参数映射检查：**ABI / 模板匹配；实例脚本与 SDK 标准 P2PKH 完全相同且为 25 字节；本地适配器拒绝 19 字节哈希；拒绝缺少公钥；按 ABI 而非 JavaScript 对象字段插入顺序生成签名、公钥两个 push。其中两个拒绝是本地适配器保护，不是 Compiler 报错。
- **5/5 SDK VM 场景符合预期：**正确参数接受；错误公钥、交换参数顺序、不同实例哈希都以 `SCRIPT_ERR_EQUALVERIFY` 拒绝；签名后修改输出以 `SCRIPT_ERR_SIG_NULLFAIL` 拒绝。SDK 为 `tbc-lib-js 1.0.31`，默认 flags `870366`。
- 交易输入的 10000、输出的 9000 是合成 **raw units**，不是 TBC 显示金额。只使用进程内临时随机测试密钥；不保存 / 输出私钥或完整交易，不连接真实钱包，不广播。两个临时容器顺序执行，均无网络、1 CPU / 128 MiB、只读根文件系统、自动删除；未启动 Compose / migration。

证据：[2026-12-16-p2pkh-abi.json](evidence/2026-12-16-p2pkh-abi.json)，详细产物及原始日志位于 `output/abi/2026-12-16T07-34-04-532Z/`。本地适配器只是教学测试代码，不是官方提供的调用 SDK；这些结果不证明网络部署、链上接受或实验补丁获得官方认可。

**口述版：**“Compiler 编译后给我脚本模板和参数说明。我创建输出前先填好公钥哈希；以后花费时，按参数说明提供本次交易的签名和公钥。执行脚本来检查条件，不是把 JSON 或 ABI 发到链上。”

**后续已完成 · 16 Dec：**已按官方结构解读 Counter 的 `PreTX / CurrentTX` 参数组及 BVM 信任边界，5/5 字段检查与 6/6 新 SDK VM 重放符合预期（含参数组放反、删空槽两个 ABI 负例）。[完整字段表、图解与证据](OFFICIAL-COUNTER.md#16-dec-abi-实读pretx--currenttx-到底交了什么)。未重新编译、启动 Docker 或运行 debugger；实验补丁仍待官方源码复核，没有开发自定义 Counter 或部署交易。

## 15 Dec 教学差异复核：哪些可以保留，哪些必须纠正？

对照 [官方 P2PKH](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh)、[官方 Counter](https://docs.utxocompiler.com/tutorials/tutorial-2-counter) 及本地源码，本次结论如下；这是源码 / 文档比较，没有重新编译或执行测试。

| 内容 | 复核结论 |
| --- | --- |
| P2PKH 的公钥哈希匹配、交易签名检查、Clone 复用公钥 | 与官方核心规则一致，可保留。本地只改变变量名，并把 Clone 内联到 Hash160 调用，不是不同的花费条件。 |
| 创建输出固定目标公钥哈希；以后花费时提供签名和公钥 | 与官方的部署值 / 解锁参数分工一致；不能简化成“审查私钥”或“签名参与生成收款锁”。 |
| Counter 验证旧状态来源、新 count = 旧值 +1、真实输出绑定 | 与官方核心思路一致，可保留。 |
| 本地 Counter 的输入输出结构、金额不变、索引 / 版本 / 数值上限 | 本地额外约束，不能当成官方教程规定。详细对照见 [官方 Counter 笔记](OFFICIAL-COUNTER.md)。 |
| 把 count 解释成付款次数、给收款人自动归零 | 自拟业务语义，不是官方示例；已撤下，不再作为教学。 |
| 3/3 与 16/16 的含义 | 历史本地测试证据，不等于官方 debugger、测试网部署或生产可用性；Counter 16/16 尤其不验证官方原版。 |

```text
官方 P2PKH：公钥哈希匹配 + 交易签名有效 → 相关脚本条件通过
官方 Counter：旧状态来源真实 → 匹配模板的新 count 为旧值 +1
                                  → 实际输出哈希匹配 → 相关脚本条件通过

本地额外约束 / 自拟业务 ≠ 官方机制；脚本通过 ≠ 已确认链上交易。
```

此前虽把付款例子标为假设，却反复用来解释官方 Counter，造成了教学边界混淆；现在以官方示例为准。以下原理段落中的概念示意不代表网络默认调用编译器或 Counter。

## `.ct` 是什么？每个文件都在执行不同任务吗？

**`.ct` 是 UTXO Compiler 使用的合约源码文件扩展名，不是编译器程序本身。**官方 Overview 明确把它称为高层合约源码；此处不自行推断 `ct` 的英文全称。可以把 `.ct` 当成“写着花费规则的设计稿”，`utxo_compiler` 才是翻译设计稿的工具，编译得到的 `.json` 是交给 SDK 使用的产物。

以下是概念图，不表示今天重新编译或广播：

```text
p2pkh.ct：写“公钥哈希要匹配，交易签名要有效” ─┐
                                             ├→ 同一个 utxo_compiler
counter.ct：写“旧状态真实，新 count 必须 +1” ──┘
                                                    ↓ 编译
                               各自的 .json：脚本模板 + 参数说明
                                                    ↓ SDK 填实例数据并构造交易
                               output = 金额 + 该实例的 locking script
                                                    ↓ 以后有人花费它
                               节点执行生成的脚本，检查花费是否满足规则
                               通过 → 可接受；失败 → 拒绝该花费
```

| 名称 | 是什么 | 什么时候使用 |
| --- | --- | --- |
| `contracts/p2pkh.ct` | P2PKH 合约源码 | 开发者写规则，编译器读取；规则检查公钥哈希和签名 |
| `contracts/counter.ct` | 历史本地自定义 Counter 源码 | 仅用于回顾既有实验；单输入 / 单输出等额外限制不能当作官方教程规则 |
| `utxo_compiler` | 真正的编译器可执行程序 | 本地把 `.ct` 翻译成脚本模板等产物 |
| `p2pkh.json` / `counter.json` | 各自的编译产物 | SDK / 测试工具读取；不是新增加的币或已部署交易 |
| output 里的 locking script | 实例化后的机器指令 | 节点在检查花费交易时执行，不需要读取 `.ct` 源码 |

所以更准确地说：**不同合约文件可以定义不同规则，不是每个文件都是一台不同的 Compiler。**同一个 Compiler 能编译 P2PKH、Counter 等合约。区别取决于文件内容，而不是 `.ct` 后缀；复制或改名一个文件，不会自动改变其规则。一个合约也可以有多个功能入口，而不是必然“一份文件只执行一个任务”。

这些文件不会因为放在项目目录里就一直运行。通常是修改源码后按需编译；得到模板后可以反复实例化。有人花费 UTXO 时，执行的是相应脚本。P2PKH 问的是“你有匹配的公钥和有效签名吗？”，Counter 问的是“旧状态是否真实，新输出是否按规则延续？”；都不等于由源码文件自动转账或自动增加余额。

来源（2026-12-14 核对）：[官方 Overview](https://docs.utxocompiler.com/overview)、[P2PKH 教程](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh)、[Counter 教程](https://docs.utxocompiler.com/tutorials/tutorial-2-counter)。本项目 Counter 是限制较窄的教学实现，不等同于官方教程的完整交易结构。本节属于文档研究与代码阅读，没有新增编译或 VM 场景。

## 先理解 UTXO Compiler：它负责 create、verify、read UTXO 吗？

**不完全是。UTXO Compiler 的主要工作是把“花费条件”翻译成机器执行的锁定脚本，不是直接管理链上 UTXO 的钱包、节点或查询服务。** 以下是 2026-12-14 结合官方文档与现有代码整理的概念说明；图中交易均为示意，今天没有重新编译、运行 debugger、广播或查询真实地址。

### 1. UTXO 是输出，不是整笔 transaction

一笔交易可以有多个输出。每个输出有自己的金额和锁定脚本；尚未被后续交易输入花费的输出，才叫 UTXO。是否能被你花费，取决于你能否满足该输出的条件，并不只是它显示在某个地址下。

```text
交易 A（transaction）
├─ output #0：3 TBC + Bob 的锁定条件
│                └─ 未被花费 → 一个 UTXO
└─ output #1：找零金额 + Alice 的锁定条件
                 └─ 未被花费 → 另一个 UTXO

Bob 花费的是 A 的 output #0，不是“整笔交易 A”。
新交易的 input 用 A 的 TXID + output index 0 指向它。
```

`TXID + output index（vout）` 是定位某个输出的引用，常写作 `txid:0`；不是只靠金额或地址来辨认一个 UTXO。

### 2. Compiler 编译的是规则，不是币

#### 从“一笔交易有多个输出”理解它的位置

**每个输出不仅有金额，还有 locking script（锁定脚本），用来规定将来怎样才能花费它。Compiler 的位置就在“把开发者写的规则翻译成脚本”这一环，不在分配金额或安排输出数量的环节。**

下面是概念示意，不是真实交易，也不表示今天运行了新的实验：

```text
开发者写规则：“必须提供 Bob 对应公钥及有效签名”
                    ↓ UTXO Compiler
锁定脚本模板（例如 P2PKH 的指令）
                    ↓ SDK 填入 Bob 的公钥哈希
Bob 的完整锁定脚本
                    ↓ SDK 把它放进交易 A 的 output #0

交易 A（由钱包 / SDK 构造；示意输入合计 10 TBC）
├─ output #0：3 TBC    + Bob 的锁定脚本
└─ output #1：6.99 TBC + Alice 的找零锁定脚本
   未分配到输出的 0.01 TBC 为本示例手续费

以后 Bob 花费 A:0
→ 钱包提供签名 + 公钥
→ 节点执行 A:0 里的脚本并检查整笔交易
→ 条件满足才可花费；不是再次运行 Compiler
```

金额和手续费仅便于理解，不是实际费率建议。编译器不选择输入、不决定上述两个输出，也不分配 3 / 6.99 TBC。

可以把它想成**“锁的设计图翻译工具”**：开发者设计开锁条件，Compiler 翻译成机器可执行的检查指令，SDK 把锁装到输出上，节点在有人花费时执行检查。Compiler 生成的是检查程序，不是对应的私钥或签名。

**没有这个 Compiler，普通转账仍能进行。**钱包 / SDK 可以直接生成标准 P2PKH 脚本；自定义脚本也可手写。Compiler 的价值是让开发者用较容易阅读的 `.ct` 表达规则，而不用完全手写底层指令。相同的编译模板也可用于多个输出实例，不是每笔转账、每个输出都必须重新编译。它也不能事后改变已存在输出的条件；后续交易必须先满足旧输出的规则。

这一分工与官方 [Overview](https://docs.utxocompiler.com/overview) 的源码 → 字节码流程、[Deploy and Call](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract) 的实例化 / 构造输出流程一致（2026-12-14 再核对）。本项目既有 [p2pkh.ct](contracts/p2pkh.ct) 被编译为 `OP_DUP OP_HASH160 <self.pubKeyHash> OP_EQUALVERIFY OP_CHECKSIG`；今天只阅读已有产物，没有重新编译或广播。

假设要规定：“只有能提供 Bob 对应公钥和有效交易签名的人，才能花费这笔输出。”你可以直接手写脚本，也可以用 `.ct` 合约表达，让编译器翻译。

```text
开发者写 .ct 合约
“公钥哈希要匹配，而且交易签名有效”
                    ↓ UTXO Compiler 编译
JSON 产物：锁定脚本模板 + ABI + 解锁参数模板
                    ↓ 填入实例数据，例如 Bob 的公钥哈希
完整 locking script（锁定脚本）
                    ↓ 钱包 / SDK 构造交易
交易输出 = 金额 + locking script
                    ↓ 广播；节点按规则验证并接受
该输出尚未被花费时，成为网络中的 UTXO
```

**编译成功时，通常只是本地多了一个 JSON 文件；不会因此给钱包增加 TBC，也不会自动出现一个网络可识别的新 UTXO。** 广播不保证网络接受；未确认与已确认状态也应分开，不能把本地构造成功当作确认成功。

### 追问：脚本是 header 吗？生成脚本时要 Bob 的签名吗？

**脚本英文是 script，不是 header。**在这个传统 P2PKH 例子里，输出上的脚本叫 **locking script（锁定脚本，也常叫 `scriptPubKey`）**；以后花费它时，输入提供的解锁脚本叫 **unlocking script（也常叫 `scriptSig`）**。这些称呼不是说所有合约都必须使用同一组公钥 / 签名参数。

**创建给 Bob 的输出，不需要先拿到 Bob 的签名。**Compiler 先把 `.ct` 规则编译成模板；SDK 将 Bob 的公钥哈希填进模板，再构造带金额的输出。对于普通 P2PKH 收款，发送者通常能从 Bob 的收款地址解码得到目标哈希，不需要 Bob 先提供完整公钥或私钥。

#### 全景流程图：Alice / Bob 都怎样花费？

![P2PKH 全景流程图：Compiler 提供脚本模板；Alice 花自己的原始 UTXO 后产生 Bob 输出和找零；节点分别判断 Bob 花费、Alice 尝试花 Bob 输出和 Alice 花自己的找零。](diagrams/p2pkh-lifecycle.svg)

[打开可缩放的完整流程图](diagrams/p2pkh-lifecycle.svg)。同一张图用于本周 PDF 第 04 页（横向）。矩形表示处理步骤 / 输出，菱形表示节点条件判断；虚线是模板供应，不是资金流。

**H_A / H_B** 代表 Alice / Bob 的公钥哈希；**sig / pub** 代表每一笔花费交易的签名 / 公钥。这里假设 Alice 和 Bob 各自只掌握自己的私钥，所有输出均使用本例的标准 P2PKH 条件。

文字版全景流程（概念示意，不是实测交易）：

```text
开发者 .ct → Compiler → 可复用模板 → SDK 填入 H_A / H_B
                                         ↓ 为 TX1 新输出提供锁定脚本
Alice 原始 UTXO U0：10 TBC，锁定 H_A
  ↓ Alice 钱包组装 TX1，用 Alice 私钥生成该交易的 sig_A
TX1 input 引用 U0，提供 sig_A + pub_A；安排两个新输出
  ↓ 节点检查：哈希匹配 + 签名有效 + 输入未花费等交易规则？
  ├─ 否 → 拒绝 TX1；这次失败不会消耗 U0，不创建 TX1 的输出
  └─ 是 → 接受 TX1；U0 已花费，不能再用；产生两个独立新输出
       │
       ├─ U1 = TX1:0：3 TBC + 锁定 H_B，给 Bob
       │    ├─ Bob 想花 U1
       │    │    → 组装 TX2，用 Bob 私钥签署 TX2
       │    │    → 提供 sig_B + pub_B
       │    │    → 节点全部检查通过？
       │    │         ├─ 是 → 接受 TX2，U1 已花费，创建下一批输出
       │    │         └─ 否 → 拒绝；这次失败不会消耗 U1
       │    └─ Alice 尝试花 U1，只提供自己的 sig_A + pub_A
       │         → Hash160(pub_A) ≠ H_B
       │         → 拒绝；她曾转出这笔币，并不保留花费权限
       │
       └─ U2 = TX1:1：6.99 TBC + 锁定 H_A，是 Alice 找零
            → Alice 用自己的私钥签署新的花费交易
            → 提供这笔新交易的 sig_A + pub_A
            → 节点全部检查通过？
                 ├─ 是 → U2 已花费，创建该交易的新输出
                 └─ 否 → 拒绝；这次失败不会消耗 U2
```

**Alice 要花哪一个输出，结论不同：**她能按规则花原始 U0，或尚未花费的找零 U2；转给 Bob 的 U1 锁定的是 H_B，只凭 Alice 自己的签名和公钥不能花费。公开 Bob 的公钥也不能代替 Bob 的有效签名。接受或拒绝取决于脚本条件，不是转账人的姓名。

上图中针对 U1 的 Bob / Alice 分支是“U1 尚未花费时”的独立尝试，不表示能花费两次；U1 / U2 是两个不同的输出。一旦某个输出被有效交易消耗，后续再引用它会因已花费而被拒绝。失败本身不消耗目标输出，也不保证它没有被其他有效交易同时消耗。TX1 的 0.01 TBC 手续费只是 `10 − 3 − 6.99` 的教学金额，不是实际费率建议。每笔后续花费交易都需要按自身交易和签名规则生成签名，不能复用之前交易的签名。

这里的签名是 **signature**，签署动作是 **sign**；它不是 Bob 一次生成后到处重复使用的固定密码。Bob 的私钥用于生成签名，公钥用于验证签名；私钥不放进交易或交给 Compiler。签名承诺哪些交易字段由签名规则 / sighash 类型决定。

钱包 / SDK 使用的是**编译结果**，不一定每笔交易都调用 Compiler。SDK 在本地组装成功，也不代表输出已经成为被网络接受的 UTXO；整笔交易仍需满足网络规则。本节于 2026-12-14 对照 [P2PKH 教程](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh) 与 [部署 / 调用流程](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract) 补充，是文档学习，不是新测试或链上交易。

### 3. 生成的 JSON 分别有什么用？

| 字段 | 白话解释 | 在已有 P2PKH 实验里是什么 |
| --- | --- | --- |
| `lock.asm` | 给人看的锁定指令 | `OP_DUP OP_HASH160 ... OP_CHECKSIG` |
| `lock.hex` | 指令的字节表示，可能仍带占位符 | `76a9<self.pubKeyHash>88ac` |
| `abi` | 解锁时需要哪些参数及其类型 | `verify(sig: hex, pubKey: hex)` |
| `unlock` | 如何排列解锁参数的模板 | `<sig><pubKey>` |
| `self.*` 占位符 | 同一规则里某个实例的具体值 | 换成 Bob 的公钥哈希；按模板要求编码 pushdata |

ABI 可以理解成“这道规则需要接收什么材料”的说明，不是自动发起交易的按钮。`verify` 这个名字也不代表现在已经执行验证；它描述的是未来花费时要运行的合约入口。本项目 P2PKH 参数顺序是签名在前、公钥在后，其他合约不能直接套用。

### 4. create、verify、read 分别是谁负责？

| 你想做的事 | 主要负责的部分 | Compiler 的关系 |
| --- | --- | --- |
| 把合约规则变成脚本 | UTXO Compiler | 核心职责：源码 → 字节码与接口描述 |
| 创建交易里的新输出 | 钱包 / SDK / transaction builder | 可使用编译出来的脚本；金额和输入输出由交易工具构造 |
| 检查源码能否编译 | Compiler 的编译阶段 | 可报告编译错误；不等于证明合约安全或交易有效 |
| 本地试跑花费规则 | 内置 debugger / 模拟器，或 SDK VM | 用输入参数与交易上下文执行脚本，观察正常、拒绝与边界路径 |
| 判断网络是否接受花费 | 网络节点及其脚本执行与交易验证逻辑 | 验证的是生成后的脚本和实际交易，不需要重新编译 `.ct` |
| 读取地址下的 UTXO | 节点、索引服务或 API，配合钱包 / 页面 | 不是 Compiler 的主要工作；查询结果也要注意同步和网络身份 |

“verify”需要分层理解：

```text
编译检查：源码能转成脚本吗？
         ≠
本地 VM：这组参数和交易上下文能满足脚本吗？
         ≠
网络验证：真实输入存在且未花费吗？所有规则及接收策略满足吗？
```

所以不能简单说 Compiler 完全不会验证：它会做编译检查，文档还提供本地 debugger；但它不是替整个网络做最终交易判定的节点。

### 5. 与我们的项目怎样对应？

```text
utxo-compiler/contracts/*.ct
        ↓ run-lab.mjs 调用官方编译器
utxo-compiler/output/*.json
        ↓ verify-spend.mjs / verify-counter.mjs 构造合成交易
tbc-lib-js VM 在本地执行锁定与解锁脚本

另一条独立的“读取”路径：
UTXO 页面 → fetchUtxos → tbcApi → API 返回输出 → 页面分组展示
```

现有 [fetchUtxos](../wallet/src/services/utxos.ts) 是查询与整理数据；[verify-spend.mjs](scripts/verify-spend.mjs) 是用 SDK 做本地执行验证，两者都不是编译器本身。之前的本地实验不代表这些合成 UTXO 已在测试网存在，也没有验证官方内置 debugger 的完整流程。

**一句话记住：Compiler 写出“锁的规则”，交易工具把这把锁装进带金额的输出，节点检查“这次能不能开锁”，API 则帮助你查询“有哪些输出还没花费”。**

本节资料于 2026-12-14 核对：[Overview](https://docs.utxocompiler.com/overview)、[Bitcoin Basics](https://docs.utxocompiler.com/bitcoin-basics)、[Deploy and Call](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract)、[Test a Contract](https://docs.utxocompiler.com/how-to-test-a-contract)、[Debug a Contract](https://docs.utxocompiler.com/how-to-debug-a-contract)。上述分工属于文档研究与现有代码核对，不是新的运行测试。

## 先用白话理解：P2PKH 是什么？

P2PKH 全称是 **Pay to Public Key Hash（支付给公钥哈希）**。它不是页面或代币，而是一种 UTXO 锁定模式：**这笔币锁给某个公钥哈希，花费时必须提供对应公钥及有效的交易签名。**

UTXO 是尚未花费的交易输出。它包含金额和锁定脚本；花费它时，新交易的 input 提供解锁数据。

### 图解：Alice 转给 Bob，Bob 以后怎样花费？

```text
Alice 创建一个给 Bob 的 UTXO
锁定条件：Bob 的公钥哈希
                 ↓
Bob 要花费它时，钱包用私钥签署当前交易
提供给脚本：<交易签名> <Bob 的公钥>
私钥留在钱包，不作为解锁数据公开
                 ↓
检查 1：Hash160(Bob 提供的公钥) = UTXO 锁定的哈希？
检查 2：签名对这笔花费交易和该公钥有效？
                 ↓
两项都通过 → 允许花费这个 UTXO
任一项失败 → 拒绝这次花费
```

这里的“允许花费”是指满足这段锁定脚本；完整交易仍需要满足其他共识规则和节点策略，不是仅凭这两项就保证广播成功。

### 脚本看起来是什么样？

锁定脚本（方便人阅读的表示）：

```text
OP_DUP OP_HASH160 <Bob 的公钥哈希> OP_EQUALVERIFY OP_CHECKSIG
```

| 指令 | 白话解释 |
| --- | --- |
| `OP_DUP` | 复制提供的公钥，让后面两次检查都能使用它 |
| `OP_HASH160` | 将其中一份公钥计算成 Hash160 |
| `<Bob 的公钥哈希>` | 放入这个 UTXO 指定的公钥哈希 |
| `OP_EQUALVERIFY` | 检查计算出来的哈希是否与指定值相同；不同则失败 |
| `OP_CHECKSIG` | 用公钥检查签名是否对当前交易有效 |

解锁数据与底层字节是不同层次：

```text
Bob 提供的解锁数据：<交易签名> <Bob 的公钥>
锁定脚本的字节：   76 a9 14 <20 字节公钥哈希> 88 ac
```

其中 `14` 是十六进制的 20，表示压入后面的 20 字节；上面的字节表示保留了哈希占位符，不是一笔完整可广播交易。

### 有什么合约 sample？

下面就是仓库的 [p2pkh.ct](contracts/p2pkh.ct)，不是另一个虚构版本：

```python
Contract P2PKH:
    def verify(sig: hex, pubKey: hex):
        providedHash = Hash160(pubKey.Clone())
        EqualVerify(providedHash, self.pubKeyHash)
        validSignature = CheckSig(sig, pubKey)
```

`self.pubKeyHash` 是锁定在实例里的目标哈希；`pubKey` 和 `sig` 是花费时提供的公钥和签名。`.Clone()` 保留公钥副本，因为计算哈希后检查签名还需要公钥。私钥不传入合约。

### P2PKH 与 Counter 有什么不同？

**P2PKH 主要回答“谁可以花费”；Counter 主要回答“花费后，必须创建怎样的新状态”。** Counter 是教学状态合约，不是代币或挖矿功能；下一节有[旧 UTXO → 新 UTXO 图解](COUNTER.md#先看白话图解counter-是什么)。

## 再看编译流程

本实验把上述检查写成 `.ct` 合约，然后查看机器实际执行的产物：

```text
contracts/p2pkh.ct
    → 编译器生成 output/p2pkh.json
    → 填入实例公钥哈希，得到 locking script
    → 解锁脚本依次压入 signature、public key
    → 本地 VM 验证这个合成交易能否花费该输出
```

编译器、生成的 JSON 和交易各自承担一个步骤。JSON 中的 `<self.pubKeyHash>` 仍是实例占位符，实际输出要使用填充后的脚本。

## 运行

在仓库根目录运行；需要 Node.js 22+、Docker Desktop，以及已有的 backend 依赖。

```bash
node utxo-compiler/scripts/run-lab.mjs
node utxo-compiler/scripts/verify-spend.mjs
```

第一个命令下载官方 Linux 1.0.0 发行包并检查固定 SHA-256，在独立 Ubuntu 24.04 镜像中编译正例和反例。macOS 原生版本在本次访问官方文档时仍列为计划中，因此这里使用 Linux 运行环境。

第二个命令复用 backend 已安装的 `tbc-lib-js` 1.0.31，生成仅存在于内存中的实验密钥，验证合成交易。脚本没有广播步骤，不读取钱包资料。

发行包和生成结果分别放在 `.cache/`、`output/`，均被 Git 忽略。第一次构建需要下载基础镜像和系统库，后续复用缓存；执行容器用完即删除，运行阶段关闭网络。此实验使用独立镜像，不需要启动 Compose 服务。

## 先看这三个位置

| 文件 | 学习重点 |
| --- | --- |
| [contracts/p2pkh.ct](contracts/p2pkh.ct) | `.Clone()`、`Hash160`、`EqualVerify` 与 `CheckSig` |
| [contracts/invalid/missing-clone.ct](contracts/invalid/missing-clone.ct) | 故意去掉 `.Clone()`，观察变量消耗错误 |
| [scripts/verify-spend.mjs](scripts/verify-spend.mjs) | 实例化脚本、按 ABI 填充解锁参数、构造合成交易并验证 |

`Hash160` 会消耗输入值，后面的 `CheckSig` 还需要公钥，所以前面通过 `pubKey.Clone()` 提供副本。锁定值 `self.pubKeyHash` 是部署实例的数据；它与调用者提供的 `pubKey` 角色不同。

## 生成结果怎么读

本次实际生成的关键字段：

```text
lock.asm       OP_DUP OP_HASH160 <self.pubKeyHash> OP_EQUALVERIFY OP_CHECKSIG
lock.hex       76a9<self.pubKeyHash>88ac
abi            verify(sig: hex, pubKey: hex)
unlock.verify  <sig><pubKey>
```

本次实测一个重要的编码细节：该模板的占位符需要替换成 **pushdata 编码**，即 `14` 加 20 字节 Hash160。`14` 是十六进制的 20，表示接下来压入 20 字节。脚本使用 SDK 的 `Script().add(hash)` 生成编码，并逐字节核对完整结果与标准 P2PKH 脚本一致。

## 2026-12-13 的实际验证结果

| 检查 | 结果 |
| --- | --- |
| 官方发行包校验与版本 | SHA-256 匹配；`utxo_compiler` 1.0.0，版本输出目标为 `TBC_3.1.1` |
| 正例编译与产物检查 | 生成新 JSON；ASM、HEX、ABI、解锁参数顺序与版本断言通过 |
| 去掉 Clone 的反例 | 编译器以 exit 1 拒绝，明确指出 `pubKey` 已被消耗 |
| 实例化产物 | 字节与 SDK 标准 P2PKH 一致 |
| 正确签名与公钥 | VM 接受 |
| 错误公钥 | VM 以 `SCRIPT_ERR_EQUALVERIFY` 拒绝 |
| 签名后修改输出金额 | VM 以 `SCRIPT_ERR_SIG_NULLFAIL` 拒绝 |

编译正例有 1 条 `validSignature` 未使用警告，已保留记录。示例沿用官方教程的直线执行形式，`CheckSig` 结果留在栈上；其接受和拒绝行为另由上述 VM 实验检查。尝试添加显式 `Return` 时，此发行版会对未声明固定长度的占位符报错，因此没有为了消除警告而更改脚本结构。

这次完成了真实编译和已安装 JS VM 的离线验证。编译器调试器、测试网节点接受性和链上部署尚未验证。

## 下一节

[Counter 第二节已完成](COUNTER.md)：验证父交易证明、状态递增、代码及金额延续与真实新输出。后续计划研究手续费输入和找零，不把离线教学合约直接用于部署。

## 官方资料

访问日期：2026-12-13。

- [Overview](https://docs.utxocompiler.com/overview)
- [Installation](https://docs.utxocompiler.com/installation)
- [Downloads / SHA-256](https://docs.utxocompiler.com/downloads)
- [Tutorial 1: P2PKH](https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh)
- [Deploy and call](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract)
- [Test a contract](https://docs.utxocompiler.com/how-to-test-a-contract)

### 资料来源是否全部是 TBC 官方文档？

不是全部来自 TBC 主站文档。这里的语法与示例主要参考上述 **UTXO Compiler 文档**；交易编码和 VM 行为结合项目安装的 **`tbc-lib-js` 1.0.31 源码**。编译包装脚本与离线测试由本项目编写；Counter 是独立受限教学实现，并非完整照搬官方示例。P2PKH 本身是通用 UTXO 模式，不是 TBC 独有。

“文档这样描述”“本地 VM 验证符合预期”“测试网节点接受”是三种不同证据。本项目已经记录前两种；没有把本地结果当作官方认证或链上部署成功。
