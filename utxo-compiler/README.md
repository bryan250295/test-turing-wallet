# UTXO Compiler 学习实验

第一节：P2PKH 编译与离线花费验证。第二节：[Counter 状态延续实验](COUNTER.md)（已编译，16/16 离线 VM 场景符合预期）。学习日期：2026-12-13，归入 14–20 Dec 周报的 `pre-period preparation`。

2026-12-14 补充：将对话里的白话解释、解锁流程图、指令对照和示例整理到本文件；这是学习材料改进，不是新增编译、测试或链上部署。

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
