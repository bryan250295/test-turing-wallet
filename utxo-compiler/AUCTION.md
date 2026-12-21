# 官方 Auction：把“提高出价、退款、截止后关闭”写成花费条件

学习日期：19 Dec 2026。依据[官方 Auction 原文](https://docs.utxocompiler.com/boilerplate-contracts/auction)的当前直取快照：[auction.ct](contracts/official/auction.ct)，158 行 / 7073 字节；SHA-256 `99cde869ed7f548bdb10d5d5bb2079645c7b09e8eba96fe435e62dde7744a0c6`。

**当前状态：官方原文以原版 v1.0.0 加 --asa 编译成功，退出 0，32 条警告；静态检查 5/5。SDK 首轮 4/4；后续加入四个出价 / 退款基本回归，扩展套件 8/8 符合预期（2 接受、6 拒绝）。官方网页的 --fill 命令在本地原版退出 1，未生成产物；SDK 填值不是该 CLI 功能修复。未部署或验证真实交易。**第 1–5 节保留源码学习，第 6 节记录模板编译，第 7 节保留首轮实例结果，第 8 节是最新回归。以 19 Dec 直取原文为准，不把缓存差异或原文构造器说成本地修复。

## 1. 它在 UTXO Compiler 学习中有什么作用？

这个例子把“新状态输出必须提高金额”和“退还上一轮金额”组合起来检查。钱包 / SDK 负责构造交易，Compiler 翻译规则；脚本检查条件，不会自己发起退款或在后台定时关闭。

```text
创建实例时固定数据（源码 26–29 行）
auctionDeadline：4 字节 little-endian 截止值
auctioneer：33 字节压缩公钥
bidder：33 字节压缩公钥，作为此轮出价者状态
                 ↓ 形成带规则 / 状态的输出
花费时进入 main(sig, newBidder, ctx, pretx, path)
                 ↓ 由 path 值分支，仍须满足该分支的条件
      ┌─ path == 1：出价
      │    核对父交易 → 检查新状态 / 更高金额 → 检查退款 → 绑定实际输出
      └─ path != 1：关闭
           非 final sequence → locktime 达截止值 → 拍卖方签名
```

这里的 `auctioneer` 是实例里指定的拍卖方公钥，不是“谁创建 UTXO，谁自动有额外优先权”。调用者提供 path 只是选择检查路线，不表示可以跳过条件。出价与关闭不是两个自动按顺序运行的公开函数，而是同一个 `main` 内的互斥分支。

## 2. 出价路径具体检查什么？

源码 32–142 行，`path == 1`。

1. 从 `BVM.unlockingInput` 取得正在花费的旧输出索引。读父输出的金额、后缀里保存的旧出价者公钥，以及 Size / PartialHash。
2. 用提交的父交易描述重建 TXID，与当前 input 引用核对（91 行）。不能只相信调用方自报旧状态。
3. 固定检查新 `output 0`：Size / PartialHash 匹配旧字段；后缀所选 33 字节公钥匹配 newBidder；新金额严格大于旧金额（94–110 行）。
4. 固定检查 `output 1`：退款脚本后缀符合所示 P2PKH 形状，公钥哈希匹配旧出价者，退款金额等于旧金额（113–121 行）。
5. 重建新输出描述的哈希，与 `BVM.outputsHash` 比较（142 行），把描述绑定到本次真实输出承诺。

以下金额 **10 / 12 是 raw units 的概念数值**，不是实际可广播交易，也没有定义手续费、完整输入或找零布局。示例角色只映射源码字段：John 对应 auctioneer，Alice 对应旧 bidder，Bob 对应 newBidder。

```text
旧状态 UTXO：金额 10，bidder = Alice
                  ↓ Bob 构造出价交易（path = 1）
核对父交易来源；读取旧金额 10、旧出价者 Alice
                  ↓ 当前源码要求的两个固定输出
      ┌─ output 0：金额 12（12 > 10）
      │             拍卖状态延续，后缀记录 Bob
      └─ output 1：金额 10
                    P2PKH 公钥哈希对应 Alice → 退还旧金额
                  ↓ 新输出描述须绑定实际 outputsHash
规则符合只是源码目标；本轮没有运行这个花费案例
```

**不能把旧 10 看成自动变成 12 + 10。**资金输入总额与输出总额 / 手续费仍须满足完整交易规则；需要的其他资金由构造工具另行提供。这里没有擅自指定某个额外 input，也不是只从原金额加 2 就能同时支付全部输出。

`output 1` 是本次出价交易内的退款输出，不是智能合约之后自动发送另一笔退款。Alice 以后花费该 P2PKH 输出，要满足它自己的锁定条件。

## 3. 截止后如何关闭？

源码 144–155 行：进入的是 `else`，**不是仅限 path == 0**。这一分支删除未使用的 newBidder / pretx / ctx，检查当前输入 sequence、交易 locktime 和拍卖方签名。

```text
调用者构造关闭交易（path != 1）
                 ↓
sequence 是否不是 ffffffff（非 final）？
                 ↓
交易 locktime 是否 >= 固定 auctionDeadline？
                 ↓
sig 是否能用实例中 auctioneer 的公钥验证？
                 ↓
源码该路径的条件满足；仍需本地执行与完整交易验证
```

当前原文用 `Slice(36, 4)` 取得四字节 sequence；对 `BVM.locktime` 和 `auctionDeadline` 先追加一个 `00` 字节，再 `BinToNum` 后比较。页面也明确要求四字节 little-endian 截止值和 33 字节压缩公钥。这里不能把 locktime 与“电脑当前时间”直接等同；交易最终有效性还有节点规则，本轮未验证。

拍卖方可在满足这些条件时调用关闭路径，但不会因为到了时间就自己触发。此路径本身没有指定赢家的商品交割输出或收款分配，不据此说“John 签名后 NFT 会自动转给 Bob”。本例不是已经实现的拍卖产品。

## 4. 容易误解的边界

| 问题 | 按当前源码能确认的内容 |
| --- | --- |
| 出价是不是必须用 Bob 的签名？ | 出价分支第 33 行 Delete(sig)，没有执行关闭分支的 CheckSigVerify。资金输入仍受其各自条件约束；不能因此声称网络上无需任何签名。 |
| 出价一定只允许在截止前？ | 截止比较写在关闭分支，出价分支没有执行这一比较。不能仅凭名称给它加“自动截止”的默认规则；实际边界尚未测试。 |
| 所有新的 UTXO 都变成 Auction？ | 不是。图中的 output 0 是状态延续，output 1 是 P2PKH 退款；它们分别受各自脚本约束。 |
| 固定比较 Size / PartialHash 就代表完整脚本安全？ | 本轮只描述源码字段比较，不承诺完整脚本逐字节相等或生产安全；需独立验证，不能照搬 Clone 数量或结论。 |
| 固定 3 个输入 / 输出槽位是全网限制？ | 不是，是这份示例的 Struct 布局；不是 TBC 全网只能有三个输出。 |
| 普通 Auction 是否等于 Ordinal Auction？ | 官方目录将它们列为不同示例；不能把另一例的交割规则套入本例。 |

## 5. 快照、工具记录与下一步

- 源码研究阶段看到初始化函数 `__init__(auctionDeadline: hex4, auctioneer: hex33, bidder: hex33)` 时，尚未验证旧版工具支持情况；后续原版编译已成功，见第 6 节。不能把研究时的未知继续当作当前编译阻塞。
- 网页工具直接 open 失败，但搜索返回官方索引文本，HTTPS 直取成功并保存完整 HTML。页面包含两个代码块：一个是 `utxo_compiler --asa --fill auction.ct` 命令，一个是唯一的 Contract Auction。
- 首次提取工具错误假设总共只有一个代码块，断言退出 1；改为按唯一 Contract Auction 块提取后成功。这是下载 / 记录工具修正，不是编译失败或官方源码修复。只去 HTML 标签 / 转义并规范 LF，不改规则。
- [捕获与身份摘要](evidence/2026-12-19-auction-source.json)保存直接来源、HTML / `.ct` 哈希和未执行边界。获取方式见 `scripts/capture-official-auction.mjs`，未执行网页脚本。
- 计划下一步：以原文和原版编译器检查编译 / ABI，先报告原版结果；若旧工具不兼容，不静默删构造器、改分支或补截止规则。之后再规划本地功能正反例；未进行实付或完整安全审计。

**该研究阶段口述版：**“Auction 这个例子让我学到：UTXO 脚本可以要求下一笔交易提高状态金额，同时把上一轮金额退给原出价者。关闭则是另一条带期限和拍卖方签名的路径。它检查交易是否符合规则，不会自己运行拍卖或自动交割商品。”后续编译完成，不代表花费验证完成。

## 6. 原版编译与实际 ABI：模板成功，不是花费通过（19 Dec）

未修改 158 行官方源码，原版 v1.0.0 / 发布元数据 commit `c77cbc151677cb16ddf96ae71457ff8e1ad49210` 执行 `auction.ct --asa`，退出 **0**，生成 `auction.json`，保留 **32 条警告**。没有运行 `--fill`、删构造器、改规则或使用实验补丁。

### 构造参数与本次花费参数分工不同

依据实际 `constructorParams`、`abi`、`unlock.main`，以及[官方实例数据 / 调用指南](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#locking-script-and-instance-data)：

```text
实例这一侧（constructorParams，3 项）
auctionDeadline: hex4 + auctioneer: hex33 + bidder: hex33
                     ↓ 定义实例的固定数据 / 初始状态
lock 模板仍有三个 <self.…> 占位符
尚未填实际值；不是可直接当成完整脚本的纯 hex

花费这一侧（只有一个公开 main，5 个参数）
sig + newBidder + ctx + pretx + path
                     ↓ struct 展开后，实际 unlock 模板顺序
栈底 [sig][newBidder][ctx 12 项][pretx 17 项][path] 栈顶
                     ↓ path 后压、先用于分支判断
path == 1：检查新出价 / 退款 / 输出绑定
否则：检查 sequence / 截止值 / 拍卖方签名
                     ↓ 本轮没有执行此花费流程
需要后续填值与合成 VM 案例，不能把编译当成规则已运行通过
```

初始化不是每次花费都重新调用 `__init__`。产物的公开 ABI 只有 `main`；`constructorParams` 与本次 `main` 的五个参数分别记录，不混成八个调用参数。

| 实际产物 | 字段 / 含义 |
| --- | --- |
| constructorParams | auctionDeadline: hex4；auctioneer: hex33；bidder: hex33 |
| main 参数 | sig: hex；newBidder: hex；ctx: CurrentTX；pretx: PreTX；path: number |
| 实际 32 项压栈 | 第 1 项 sig；2 newBidder；3–14 ctx；15–31 pretx；32 path |
| 每个输出描述 | Value → SuffixData → PartialHash → Size；ctx 为三个输出共 12 项 |
| pretx 17 项 | VLIO + 三个 Inputs.Data + UnlockingScriptHash + 三个输出 × 四项 |
| 未填的模板占位符 | self.auctionDeadline4、self.auctioneer33、self.bidder33 |

模板占位符末尾的 4 / 33 与构造参数宽度对应，ABI 参数名仍分别是 auctionDeadline / auctioneer / bidder，不是新增三个带数字名字的参数。数组模板中的 `0x00 / 0x51 / 0x52` 分别对应槽位 0 / 1 / 2；不能当成 0 / 81 / 82。

### 5/5 检查到底检查了什么？

[静态检查脚本](scripts/inspect-auction-abi.mjs)实际检查了五组：源码 / 发布身份和日志、构造参数、单一公开 main、五种 Struct 与 32 项顺序、未填模板与分支指令形状。**不是五笔成功花费，也没有运行 Interpreter。**

- `lock.hex` 是模板，仍有三个占位符；去掉占位符后为 281 个固定字节，**不是最终填值脚本长度**。本轮不猜测实际实例的完整字节布局或偏移。
- 模板开头是 `OP_1 OP_EQUAL OP_IF`，与最后压入 path 对应；可见 6 处 OP_PARTIAL_HASH、1 处 OP_CHECKSIGVERIFY，以及尾部 `OP_RETURN … <self.bidder33>`。这是静态形状核对，不是分支执行 / 拒绝结果。
- 32 条警告分组：Keep 结果未使用 6；Push 结果未使用 1；变量未使用 3；rebinding 14；生成元素赋值提示 8。没有消除或忽略记录，也不把警告数量直接等同于失败场景。
- 元数据 `script_verification` 为 false；模板生成不包含本轮 VM 验证。完整花费正反例、locktime 边界和最终栈行为仍未测试。

```bash
node utxo-compiler/scripts/compile-official-auction.mjs --check
node utxo-compiler/scripts/compile-official-auction.mjs
node utxo-compiler/scripts/inspect-auction-abi.mjs
```

实际编译目录：`output/official-auction/2026-12-19T11-04-29-486Z/`；JSON SHA-256 `85cd052b12ec583d854782f06cafc584afa781c09dae05c3389fe21ff02f9227`。[编译证据](evidence/2026-12-19-auction-compile.json)、[ABI 静态检查证据](evidence/2026-12-19-auction-abi.json)。编译前 2/2 身份断言也通过，不额外算成两项合约测试。

本轮两个顺序、无网络、只读、1 CPU / 128 MiB 的临时容器（含二进制身份核对）均已确认清理；ABI 检查不再调用 Docker / Compiler。没有填值、真实钱包、签名、链 API、debugger、部署、广播、全项目、Compose 或 migration。

**当时的下一步：**填入纯测试实例数据，核对完整脚本与 bidder 状态区，再构造合成功能案例。后续已执行，见第 7 节；不把本节的历史“尚未验证”作为最新状态。

## 7. SDK 实例填值与 4 个本地功能场景（19 Dec）

### CLI 版本差异：--fill 没有执行成功

当前[官方 Auction 页面](https://docs.utxocompiler.com/boilerplate-contracts/auction)显示 `utxo_compiler --asa --fill auction.ct`。本地原版 v1.0.0 的帮助没有这个选项；按网页顺序实际执行后，**退出 1，提示 `File must be in .ct format, current file: '--fill'`，没有 auction.json**。本轮没有修改参数解析或编译器，不能说原版 CLI 填值成功，也不能推广成所有官方版本都不支持。

[官方实例数据指南](https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#locking-script-and-instance-data)也允许交易工具替换实例占位符。因此，后续使用 SDK 按实际产物的 `constructorParams` 填三个参数；这只是实例化已有模板，不是改变 158 行规则或修复官方 CLI。此前原文 / 编译产物 / 发布二进制哈希均保持不变。

### 实测布局：354 字节 = 320 字节前缀 + 34 字节 bidder push

```text
原版编译产物：三个实例占位符
      ↓ SDK 填测试截止值、拍卖方公钥、旧出价者 Alice 公钥
完整旧脚本：354 字节
┌─────────────────────────────────┬───────────────────────┐
│ 前缀 320 字节                   │ 末尾状态 34 字节      │
│ 规则 + 固定实例数据 + 尾部填充  │ 21 + bidder 公钥33字节│
└─────────────────────────────────┴───────────────────────┘
      ↓ 构造下一轮状态，仅替换 bidder 的完整 push
相同前缀 320 字节                 21 + Bob 公钥33字节
      ↓ 本次出价仍要执行旧脚本，检查交易描述与实际输出
不是改成 Bob 公钥就自动通过，也不是复制出第二份资金
```

`21` 是 hex 的 push 长度（十进制 33），不是公钥内容。偏移由填值后真实末尾 push 推导，再检查是 64 的倍数；不是把猜测的 320 当作输入。截止值和 auctioneer 已嵌在前缀，下一轮 bidder 改变时二者保持不变。本产物在 bidder 前有 `OP_RETURN` 和 `02ffff` padding push；这是本份原版模板的观察，不泛化到所有合约。

### Alice / Bob / John 的实际合成场景

本轮角色仍只映射源码字段：John 对应 auctioneer；所有密钥临时随机产生，仅在内存使用。金额 **10000 / 12000 均为 raw units**，不是 10000 TBC。

```text
旧父输出：10000，Auction bidder = Alice
      ↓ Bob 的合成出价交易（path = 1）
      │ 输入：旧 10000 + 另一个测试资金输入 12000
      │ 输出合计：12000 + 10000；本地不计费用
      ├─ output 0：12000 + 原前缀 / Bob bidder
      └─ output 1：10000 + Alice 的 P2PKH 退款脚本
      ↓ 父 TXID → 状态 / 金额 → 退款 → 当前 outputsHash
SDK 对旧 Auction input 0 的脚本验证：接受

同一旧状态的另一条路线（不是接着执行出价路线）
John 构造 path = 0 的关闭交易并签名
      ↓ sequence 非 final，交易 locktime = 截止值 500000
      ↓ 通过 sequence / deadline / auctioneer 签名检查
SDK input 0：接受
      ├─ locktime 改为 499999：截止比较拒绝
      └─ sequence 为 ffffffff：sequence 比较拒绝
```

| 本地场景 | 预期 / 实际 | 实际定位 |
| --- | --- | --- |
| 正常提高出价并退款 | 接受 / 接受 | 父来源、状态 / 金额、退款、输出绑定检查均执行；最终主栈 1 项、辅助栈空 |
| 截止值上、非 final、拍卖方签名关闭 | 接受 / 接受 | PC 243 / 255 / 257 分别经过 sequence、截止比较、签名检查 |
| 截止前关闭 | 拒绝 / 拒绝 | PC 255，SCRIPT_ERR_NUMEQUALVERIFY |
| final sequence 关闭 | 拒绝 / 拒绝 | PC 243，SCRIPT_ERR_NUMEQUALVERIFY |

**4/4 是四个不同功能场景的预期吻合数，2 接受、2 拒绝；不是四笔链上成功交易。**最终脚本用 SDK 1.0.31 默认 flags `870366`（含 CLEANSTACK），没有降低验证标志或补 `OP_1`。重跑相同四例不累计为 8 例，静态 5/5 也不合并进 VM 数。

测试工具首轮在进入 VM 前，对短退款脚本的描述核对失败：把空前缀状态误写成单字节 `00`。仅修本地序列化器为 OP_0 对应的空栈项后，独立脚本哈希核对通过，再执行上述四例；官方合约和 SDK 未改。这不是官方规则失败或新的 VM 场景。

### 范围、复跑与下一步

```bash
# 重现本地原版 --fill 的失败，不是成功填值命令
node utxo-compiler/scripts/fill-official-auction.mjs
# 原模板经 SDK 替换实例数据并验证四个本地脚本场景；不使用 Docker
node utxo-compiler/scripts/verify-auction-instance.mjs
```

[CLI 失败记录](evidence/2026-12-19-auction-fill.json)及原始日志目录 `output/auction-fill/2026-12-19T11-34-28-511Z/`；[SDK 实际结果](evidence/2026-12-19-auction-instance.json)指向最终目录 `output/auction-instance/2026-12-19T11-37-02-541Z/`。私钥、签名、完整签名交易均不打印 / 保存；只保存场景、布局、哈希与检查结果。

CLI 核验用了两个顺序无网络、只读、1 CPU / 128 MiB 临时容器，另一次同限制帮助查询；均已清理。SDK 测试不启动容器。无全项目、Compose、migration、真实钱包、链 API、官方 debugger、部署或广播。

本次只验证 input 0 的脚本；合成的额外资金输入没有签名 / 完整交易验收，费用为 0。关闭输出只是本地测试占位，不是官方规定的商品交割 / 赢家分配。未验证节点 finality、网络采用情况或生产安全。**当时计划的出价 / 退款回归已在第 8 节执行；匹配发布版本的 --fill 复核仍未完成，不擅自改合约规则。**

## 8. 出价必须提高，退款必须刚好等于旧金额：基本回归（19 Dec）

依据同一[官方 Auction 原文](https://docs.utxocompiler.com/boilerplate-contracts/auction)，保存文件 [auction.ct](contracts/official/auction.ct) 第 110 行用 `GreaterThan` 检查新金额，第 121 行用 `EqualVerify` 检查退款金额。**两处不是同一种比较：出价严格大于旧金额，退款则必须等于旧金额，不是“至少退够”。**本轮未改官方源码、编译产物、发布二进制或 SDK。

以下是实际 SDK 合成场景的解释图，金额均为 raw units；不是网络部署或完整交易验收。

```text
旧 Auction 输出：金额 10000，旧 bidder = Alice
                    ↓ Bob 构造 path = 1 的出价交易
先通过父来源、脚本字段、新 bidder 检查
                    ↓ 新出价是否严格 > 10000？（源码 110 行）
       ┌─ 10000：否 → PC 151 拒绝，不会继续检查退款
       ├─  9999：否 → PC 151 拒绝，不会继续检查退款
       └─ 12000：是
                    ↓ 退款脚本仍是 Alice 的 P2PKH
                    ↓ 退款金额是否 == 10000？（源码 121 行）
       ┌─  9999：否 → PC 169 拒绝
       ├─ 10001：否 → PC 169 拒绝；多退也不符合此例的相等规则
       └─ 10000：是 → 继续绑定实际输出哈希 → 正例接受
```

新增的四例只改变目标金额，ctx 都从该例的实际输出重新序列化；父输出仍是同一旧实例，退款脚本仍对应 Alice。额外测试资金输入也随输出总额调整，使输入 / 输出守恒、费用为 0；避免把资金总额不符、陈旧描述或另一种脚本错误当成金额规则的拒绝结果。这些是本地测试夹具，不是官方规定完整交易输入布局。

| 新增场景 | output 0 新出价 | output 1 退款 | 额外测试资金 / 输入输出总额 | SDK 实际结果 |
| --- | ---: | ---: | --- | --- |
| 出价等于旧值 | 10000 | 10000 | 10000 / 20000 | PC 151，SCRIPT_ERR_NUMEQUALVERIFY |
| 出价低 1 | 9999 | 10000 | 9999 / 19999 | PC 151，SCRIPT_ERR_NUMEQUALVERIFY |
| 退款少 1 | 12000 | 9999 | 11999 / 21999 | PC 169，SCRIPT_ERR_EQUALVERIFY |
| 退款多 1 | 12000 | 10001 | 12001 / 22001 | PC 169，SCRIPT_ERR_EQUALVERIFY |

**四个新增场景全部按预期拒绝，且断言了错误名和停止位置，而不只判断返回 false。**两个未提高出价的场景先通过 PC 117 / 125 / 130 / 141，再在 PC 151 停止；两个退款金额场景还经过退款脚本形状及 Alice 公钥哈希核对（PC 158 / 162 / 165），再在 PC 169 停止。本轮没有把这些失败说成输出哈希检查已执行通过。

扩展套件包含首轮四例重放 + 四个新增场景，**共 8/8 符合预期：2 接受、6 拒绝**。不是“原 4 加新 8 = 12 个场景”，也不与静态 5/5 相加。默认 flags 仍是 `870366`（含 CLEANSTACK），没有放宽标志、改源码或追加成功指令。

```bash
node --check utxo-compiler/scripts/verify-auction-instance.mjs
node utxo-compiler/scripts/verify-auction-instance.mjs --bid-regressions
```

扩展套件退出 **0**；结果保存在 `output/auction-bid-regressions/2026-12-19T13-23-07-795Z/results.json` 和单独的[回归证据摘要](evidence/2026-12-19-auction-bid-regressions.json)，包含实际金额、检查点、源码 / 编译产物 / 二进制与运行脚本哈希。未覆盖第 7 节首轮四例的结果摘要或原始目录。复跑会生成新的临时测试身份，不保存私钥、签名或完整签名交易。

**本轮边界：**只运行本地 SDK input 0 脚本验证，无 Docker、Compiler、官方 debugger、项目、Compose、migration、真实钱包、API、部署或广播；原始编译警告 32 条和 CLI --fill 不兼容仍存在。这四个取值不是所有金额 / 编码的穷尽证明，额外资金输入、费用、节点 finality 与生产安全仍未验收。

**当时的下一步：**先整理 Auction 两条分支，再选择下一官方示例。20 Dec 已完成下节复习并开始 Ordinal Lock 源码学习；匹配 --fill 发布版及原版 debugger 对照仍待确认，不说成已修复。

## 9. 两条路径复习与学习交接（20 Dec，未新增测试）

```text
构造实例：deadline + auctioneer + bidder → 旧 Auction 输出
                       ↓ 调用 main 的本次数据，path 选择一条路线
          ┌────────────┴─────────────────────┐
          ↓                                  ↓
path == 1：出价                        path != 1：关闭
父来源 → 更高出价 / 新 bidder          非 final sequence
→ 退旧 bidder 原金额                  → locktime 达截止值
→ 绑定实际 outputsHash                → auctioneer 签名
          └────────────┬─────────────────────┘
                       ↓ 只代表相应脚本条件；整笔交易 / 节点验收另计
```

这次只复习已有官方规则与 19 Dec 证据，不新跑容器或 VM。历史编译 32 warnings、静态 5/5、SDK 8/8（2 接受、6 拒绝）保持原日期 / 计数；不是 20 Dec 新增验证，也不是生产拍卖或商品交割完成。

下一课已选择[官方 Ordinal Lock：固定价购买 / 卖方签名取消](ORDINAL-LOCK.md)，20 Dec 仅完成源码学习，未编译 / VM。学习上可以进入下一例，不等于 Auction 的 --fill 版本差异或原版 debugger 对照已经解决。
