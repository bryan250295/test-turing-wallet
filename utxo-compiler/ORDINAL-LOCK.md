# 官方 Ordinal Lock：固定价格购买，或卖方签名取消

学习日期：20 Dec 2026（Asia/Kuala_Lumpur）。来源：[官方 Ordinal Lock](https://docs.utxocompiler.com/boilerplate-contracts/ordinalLock)，保存的 [ordinalLock.ct](contracts/official/ordinalLock.ct) 为 **69 行 / 3095 字节**，SHA-256 `9256b8d6ddfd04c374deef61978465d82256d6b0833b870da3215173b00d4e80`。

**当前状态：仅完成官方源码核对与规则学习，尚未编译、填实例或运行 VM。**以下是源码条件图，不是已经通过的交易；不借用 Auction 的 8/8 作为本例结果。

## 1. 从 Auction 接到这一课

Auction 学的是“更高出价延续状态、把旧金额退给旧 bidder”；Ordinal Lock 改为检查固定的两个输出：一个给调用者指定的目标哈希，一个按固定价格付给 seller。两例的另一条路径也不同，不要把 Auction 的截止条件套过来。

```text
同样是在花费旧合约输出时检查条件
        ├─ Auction：更高出价 + 退旧 bidder；关闭还查截止值与拍卖方签名
        └─ Ordinal Lock：固定目标输出 + 固定价格；取消查 seller 公钥 / 签名
                           ↓
Compiler 翻译规则；调用工具构造交易；脚本验证条件
不是 Compiler 在后台自动收款、发货或取消
```

官方称这个例子为 ordinal 挂单。本课只解释所示锁定脚本的检查，不据此证明 NFT 编号 / 铭文追踪、完整资产交割、钱包展示或全网部署。

## 2. 一个 main，两条互斥路径

源码第 18 行声明 `main(dest, sig, pubkey, ctx, path)`；只有这一个公开入口。`path == 1` 走购买，**所有其他 path** 走取消，而不是两个公开函数自动依次执行。

```text
旧 Ordinal Lock 输出
         ↓ 调用 main(dest, sig, pubkey, ctx, path)
         ├─ path == 1：购买（19–62 行）
         │     output 0：P2PKH 哈希 == dest；金额 == 1
         │     output 1：P2PKH 哈希 == self.seller；金额 == self.price
         │     重建三个输出槽位的承诺，与 BVM.outputsHash 核对
         │     → 源码购买条件满足（本轮未执行）
         │
         └─ path != 1：取消（63–68 行）
               HASH160(pubkey) == self.seller？
               sig 能用该 pubkey 验证？
               → 源码取消条件满足（本轮未执行）
```

购买分支第 20–21 行删除 sig / pubkey，不在这条分支执行取消验签。不能据此说整笔网络交易不需要任何签名：其他资金输入仍受各自脚本约束。取消分支删除 dest / ctx，没有规定取消后的输出分配，不能自行补成“自动退款给买方”或“只能退回卖方某个输出”。

## 3. Alice 卖、Bob 买：具体看两个输出

以下仅把源码字段映射为角色，**不是新增合约规则，也未构造或验证这笔交易**：假设 self.seller 对应 Alice 的公钥哈希，self.price = 5000 raw units；Bob 提供的 dest 对应 Bob 的公钥哈希。

```text
旧挂单实例：seller = Alice 公钥哈希，price = 5000
                      ↓ Bob 构造 path = 1 的购买交易
          ┌───────────┴────────────────┐
          ↓                            ↓
output 0：金额 1                 output 1：金额 5000
P2PKH 哈希对应 Bob 的 dest       P2PKH 哈希对应 Alice 的 seller
          └───────────┬────────────────┘
                      ↓
两个指定输出 + 第三个可选输出的描述，须匹配实际 outputsHash
                      ↓
符合源码中的购买条件；编译和本地功能执行仍待验证

另一条路线：Alice 取消（path != 1）
Alice 提供 pubkey + 本次交易签名
    ↓ 公钥哈希匹配 seller + 签名有效
取消分支的源码条件满足；本轮未执行，不是到点自动取消
```

金额 **1 是源码指定的一个最小单位，不是 1 TBC**；5000 是示意 raw units，不是报价或 5000 TBC。完整交易还需要符合输入资金总额、费用和其他输入条件，本课不猜完整资金布局。dest 是目标公钥哈希，不是公钥、签名或某人的名字；购买分支本身没有要求 dest 一定由 Bob 签名证明归属，图中只是 Bob 选择自己的目标。

### 钱和输出条件是一笔交易中的要求

不是“先给 Bob 一个物品，再另外自动转钱给 Alice”。源码固定检查本次交易的 output 0 / output 1，并在第 62 行把描述绑定到实际输出哈希。第三个输出槽位可参与承诺，官方注释称其可用于找零；不意味着 TBC 全网最多只能三个输出，也不代表源码逐项限制了第三个输出的收款人。

## 4. 哪些参数何时用？

| 字段 | 源码中的角色 | 本轮确认边界 |
| --- | --- | --- |
| self.seller | 实例保存的卖方公钥哈希 | 购买时匹配 output 1；取消时匹配提交公钥的 HASH160 |
| self.price | 实例保存的价格 | 购买时金额严格相等；不是“至少付这个数” |
| dest | 本次调用提供的目标公钥哈希 | 购买时匹配 output 0 的 20 字节哈希；取消时删除 |
| sig / pubkey | 本次交易签名 / 对应公钥 | 取消时验证；购买分支删除 |
| ctx | CurrentTX，三个输出描述槽位 | 购买时验证描述与实际输出承诺；取消时删除 |
| path | 本次分支选择值 | 1 购买，其他值取消；选择路线不能跳过该路线条件 |

源码定义每个输出描述为 Value + SuffixData / PartialHash / Size，但**实际 ABI、实例占位符、填值编码和末尾栈形要等编译产物与本地执行核对**，本课不把源码推导当作已运行结果。

## 5. 容易误解的地方与下一步

- 没有 Auction 的“提高出价 / 退旧 bidder”条件；也没有在本例源码里加入截止值或多签门槛。
- 购买分支检查付款及目标输出，不代表创建者拥有默认优先权；取消权限依照配置的 seller 哈希和有效签名。
- `Push(1)` 写在两个分支之后，但本轮尚未验证实际编译、最终栈或 SDK 接受结果；不能只凭这一行说本例已验通。
- 本例不同于官方目录里的 Ordinal Auction / Ordinal Swap；不能把另外两个示例的条件套进来。

**口述版：**“Ordinal Lock 是一个固定价格挂单的锁定脚本示例。购买时，它检查一个指定目标的最小单位输出，以及给卖方的固定价格付款，再核对实际交易输出。另一条取消路径则检查卖方的公钥和签名。Compiler 负责翻译这些规则，不会自己执行交易。”

**证据与日期：**[源码捕获记录](evidence/2026-12-20-ordinal-lock-source.json)保存官方 URL、原始 HTML、代码块和哈希。UTC 采集时间是 19 Dec 17:33，对应马来西亚 20 Dec 01:33；学习日期按用户时区记录。网页工具 open 失败，HTTPS 直取成功，仅解码 HTML / 统一 LF，规则和注释不改。

**下一步 / 未执行：**用原版编译器先编译官方原文，核对 ABI、self.seller / self.price 的实例表示，再规划购买 / 取消本地功能案例。若原版不兼容，先记录，不静默修源码。本轮没有 Docker、Compiler、VM、钱包、链 API、migration、部署或广播。
