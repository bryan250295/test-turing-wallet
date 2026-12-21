# 官方 Atomic Swap：原版诊断与独立本地兼容修复

核对与执行日期：2026-12-16。正式来源：[官方 Atomic Swap 原文](https://docs.utxocompiler.com/boilerplate-contracts/atomicSwap)、[Overview 的公开函数 / path 分发说明](https://docs.utxocompiler.com/overview)、[内置函数的 Slice / CheckSigVerify](https://docs.utxocompiler.com/references/builtin-functions)。本课保留原文，不开发业务扩展，不把原文意图当作已成功运行。

**它教的是一个输出如何提供两条互斥的花费路径。**这份源码是哈希锁领取 + 超时退款模板，不是已经连通两个链的交换服务，也不是 TBC → TUSD DEX、流动池或报价 API。

## 先看原文想表达什么

以下是源码规则示意，**不是本次 VM 通过结果**：

```text
创建实例前填入：hashX、receiver、sender、timeout
                 ↓ 一个带两条路径的锁定输出
以后花费：调用 main(x, sig, path)
                 ↓ 按 ABI 压入 x → sig → path
              path 是否等于 1？
           ┌──── 是 ────────────── 否 ────┐
           ▼                              ▼
领取分支（receiver）              退款分支（sender）
SHA256(x) 必须等于 hashX          删除 x，不检查秘密
receiver 的交易签名必须有效       当前 input 的 sequence 不能为 ffffffff
                                 BVM.locktime 必须 ≥ timeout
                                 sender 的交易签名必须有效
           └──────── 各自满足对应脚本条件 ─┘
                       ↓
完整花费仍需满足执行成功条件及其他网络规则
```

### 参数分工

| 项目 | 什么时间提供 | 本例含义 |
| --- | --- | --- |
| `self.hashX` | 创建输出前填入实例 | 对秘密 x 的 SHA256 承诺，不是 x 本身 |
| `self.receiver` / `self.sender` | 创建输出前填入实例 | 各分支验证签名使用的公钥；这里不是 P2PKH 公钥哈希 |
| `self.timeout` | 创建输出前填入实例 | 与交易 locktime 比较的门槛；不是电脑当前时钟 |
| `x` | 花费时按 ABI 提交 | 领取分支需匹配哈希；退款分支仍有此 ABI 项，但原文将它删除 |
| `sig` | 花费时提交 | 对本次交易的签名，不是私钥或固定密码 |
| `path` | 花费时提交 | 数值 1 领取；其他值进入 else 退款。原文没有把 path 限定为只有 0 / 1 |

**与刚学的 Counter 的区别：**Counter 的两个公开函数连续执行；这里仅有一个公开 `main`，通过内部 if / else 选择一条路径。本例 ABI 为 `main(x: hex, sig: hex, path: number)`，解锁模板为 `<x><sig><path>`，没有 PreTX / CurrentTX 参数，也没有 Counter 状态递增规则。

**时间边界也要按原文说：**领取分支没有 timeout 条件，不能教成“过了期限 receiver 就不能领取”。退款分支比较的是交易 locktime，并要求当前 input 非 final；不会到点自动退款。实际网络是否可纳入还要检查交易最终性等规则，本课没有模拟链高、链时间或节点接收。

## 实际运行：编译成功不等于正例成功

原文副本：[contracts/official/atomicSwap.ct](contracts/official/atomicSwap.ct)，SHA256 `3d3fd38df05ac1c6d4fc2abf74b9ad2cc52a65442691007d576db471a110d764`。使用未修改的官方 v1.0.0 二进制（SHA256 `30fd6514…0ff2221c`），编译退出 0，生成 JSON。没有修改 .ct、增加 Return 或删除验证。

本地适配器将四个实例占位符编码为完整 push，按 ABI 提供三项参数，使用 SDK `tbc-lib-js 1.0.31` 默认 flags `870366`。sender / receiver / 错误签名方密钥及测试秘密只在内存生成；不连接真实钱包、不保存密钥、秘密或完整签名交易。

### 观察一：领取检查通过，但结尾没有成功值

```text
正确 x → 哈希比较通过 → 正确 receiver 签名 → CheckSigVerify 通过
                                              ↓ 它不返回布尔值
                                        主栈剩余 0 项
                                              ↓ 结束执行
                            SDK 返回 SCRIPT_ERR_EVAL_FALSE_NO_RESULT
```

原文以 `CheckSigVerify` 结束分支，没有显式 `Return`；当前编译字节码也没有补出成功值。SDK 在执行后要求主栈非空且栈顶为真。正例在 hash 和签名处未失败，但最终栈为空，不能说已经成功领取。依据：[官方 CheckSigVerify 返回 None](https://docs.utxocompiler.com/references/builtin-functions#_2-checksigverify)，本地 SDK `lib/script/interpreter.js` 的执行后检查；[官方 SDK 源码入口](https://github.com/TuringBitChain/tbc-lib-js/blob/main/lib/script/interpreter.js)。实际运行版本固定为本地 1.0.31，不宣称 main 与它完全相同。

### 观察二：退款在 sequence 切片时越界

```text
BVM.unlockingInput：txid 32 字节 | vout 4 字节 | sequence 4 字节
                                              ↑ 从偏移 36 开始
原文 Slice(36, 40)
       ↓ 当前编译产物先切掉 36 字节，再尝试取得 40 字节
实际只剩 4 字节 → chunk 17 的 OP_SPLIT 越界
       ↓
SCRIPT_ERR_INVALID_SPLIT_RANGE
尚未执行 sequence 比较、timeout 比较或 sender 签名检查
```

[官方 Slice 的正数双参数示例](https://docs.utxocompiler.com/references/builtin-functions#_4-slice)将 `Slice(1, 2)` 解释为从位置 1 取得 2 字节。本次原始字节码实际压入 36 与 40 两个切分长度，与这个越界相符。原文注释意图是读取 4 字节 sequence；本课没有擅自把它改为其他参数。

## 8 个诊断场景，不是“8/8 验证通过”

| 场景 | 按分支条件应怎样 | 当前 SDK 实际结果 |
| --- | --- | --- |
| 正确秘密 / receiver 签名，locktime 499 | 领取应可通过 | 最终空栈，NO_RESULT |
| 错误秘密，locktime 499 | 哈希检查拒绝 | chunk 6，EQUALVERIFY 拒绝 |
| 错误签名方，locktime 499 | 签名检查拒绝 | chunk 8，SIG_NULLFAIL 拒绝 |
| 正确领取，locktime 500 | 该分支没有超时禁令，按代码应可通过 | 最终空栈，NO_RESULT |
| 正确 sender、locktime 500、非 final | 退款应可通过 | chunk 17，INVALID_SPLIT_RANGE |
| locktime 499 的退款 | 应因未到门槛拒绝 | 提前在 chunk 17 越界；**不能算超时检查验通** |
| final sequence 的退款 | 应因 sequence 拒绝 | 提前在 chunk 17 越界；**不能算 sequence 检查验通** |
| path = 2、其余满足退款条件 | else 分支按代码应可通过 | chunk 17，INVALID_SPLIT_RANGE |

表中的通过预期来自原文分支条件与本地生成的有效输入，是代码推导，不是官方已经保证这些交易可上链。**4 个预期正例，实际接受 0 个。**8 个样本均已执行；诊断脚本因此退出 1，明确表示原版尚未验通。退款的四个样本都停在更早的切片处，不能用它们的“拒绝”证明后续时间和权限防线有效。

## 复现与边界

```bash
# 编译原文；只用现有原版镜像，不构建 / 下载或启动整个项目
node utxo-compiler/scripts/compile-atomic-swap.mjs

# 本次实际诊断；退出 1 是预期记录的未验通状态，不是成功测试
node utxo-compiler/scripts/diagnose-atomic-swap.mjs \
  utxo-compiler/output/atomic-swap/2026-12-16T08-54-03-782Z/atomicSwap.json
```

详细证据：`output/atomic-swap/2026-12-16T08-54-03-782Z/compile-results.json`；诊断位于 `diagnosis-2026-12-16T09-03-15-931Z/results.json`。可追踪摘要：[2026-12-16-atomic-swap.json](evidence/2026-12-16-atomic-swap.json)。脚本是本地测试适配器，不是官方交易构造 SDK。

编译只运行两个顺序、无网络、1 CPU / 128 MiB 的临时容器，自动删除。VM 在本机 Node 执行，合成输入 10000 raw units、输出 9000 raw units；这些数值不是实际钱包余额、费率或官方合约金额约束。没有运行 experimental debugger、副本补丁、Compose、migration、API、真实钱包或广播，也没有测试完整双链原子交换。

**上述是原版历史结果。**后续经用户明确授权完成了下方独立兼容副本；没有覆盖原文，其 0/4 历史结果仍然保留，不能用兼容版结果改写为原版通过。

## 16 Dec 授权的本地兼容副本：20/20 离线回归

[atomic-swap-minimal.ct](contracts/compat/atomic-swap-minimal.ct) 明确标为 **LOCAL compatibility copy，不是官方补丁**。仍用未修改的官方 v1.0.0 Compiler 编译，没有使用实验 debugger / 二进制补丁。ABI、实例参数及两个分支的条件不变；本地修改只处理已观测到的数据读取、数值解读与执行结束栈问题。

```text
官方原文只读保留 → 另建本地兼容 .ct → 原版 Compiler → SDK VM
                            │
          ┌─────────────────┴──────────────────┐
          ▼ path = 1                           ▼ path ≠ 1
    秘密哈希 + receiver 签名         Slice(36, 4) 取完整 sequence
          │                         拒绝 final sequence
          │                         uint32LE locktime 解读为整数
          │                         locktime ≥ timeout + sender 签名
          └─────────────────┬──────────────────┘
                     任一检查失败 → 立即中止
                     全部通过     → Push(1)
                                      ↓
                     栈恰好剩 01 → 本地 SDK 接受
```

### 三项修改及为什么需要它们

| 修改 | 原因 / 保留的规则 |
| --- | --- |
| `Slice(36, 40)` → `Slice(36, 4)` | 从偏移 36 取 4 字节 sequence，而非越界取 40 字节；仍拒绝 `ffffffff` |
| 两个分支结束后 `Push(1)` | `CheckSigVerify` 成功不产生真值；失败会先中止，不会走到 Push，不是绕过检查 |
| 对原始 4 字节 locktime 作无符号小端解码 | 避免非最小 Script number 编码，以及高位为 1 时 `BinToNum` 的 4 字节范围限制；仍比较同一个交易字段与同一个 timeout |

第三项的实际表达式是：

```text
4 字节 locktime： [低 3 字节] [高 1 字节]
                       ↓           ↓
                  各拼接 00，再用 BinToNum 读取正整数
                       └─────┬─────┘
               low24 + high8 × 16,777,216
                             ↓
                恢复 uint32 原值，再检查 ≥ timeout
```

这不是增加新的业务规则。`timeout` 的 0…0xffffffff 限制是本地测试适配器的输入保护，不是给原合约增加的链上约束。依据：[官方 Slice、Cat、BinToNum、Push、CheckSigVerify](https://docs.utxocompiler.com/references/builtin-functions)、[官方算术语法](https://docs.utxocompiler.com/references/language-specification)，以及实际运行的 SDK 1.0.31 的 `OP_BIN2NUM` / Script number 处理；修改组合与测试适配器是本地实现，不是官方给出的补丁。

### 保留失败尝试，不能只报告最后一次成功

| 中间副本 / 执行 | 实际结果 | 后续处理 |
| --- | --- | --- |
| Slice 修正 + `Return (1 == 1)` | 编译失败：OP_RETURN 前的 self.hashX 未声明固定长度 | 不添加新构造参数，改用官方 Push 内置函数 |
| Slice 修正 + Push | 8/14 符合预期；退款多数在数值读取处报 non-minimally encoded script number | 明确解读原始 locktime |
| 整个 locktime 拼接 00 后 BinToNum | 18/20；0x80000000 与 0xffffffff 正例因 INVALID_NUMBER_RANGE 失败 | 改为上图的低 24 / 高 8 位解码 |
| **最终副本：三项修改** | **20/20，命令退出 0；11 接受、9 按预期拒绝** | 作为本地离线验收结果，原版失败记录不变 |

最终 20 场景包括：领取在门槛之前 / 相等 / 之后、领取 final sequence；错误秘密 / 签名方；退款门槛相等 / 太早 / final sequence / path=2 / 错误签名方 / 忽略秘密；两个分支签名后篡改输出；退款 locktime 0、1,800,000,000 及其前一值、0x80000000 及其前一值、0xffffffff。所有接受场景最终栈严格为一项 `01`；所有拒绝场景核对具体错误，而非把任何提前失败都算通过。退款的时间、sequence 和签名拒绝这次均执行到对应检查。

```bash
node utxo-compiler/scripts/compile-atomic-swap-compat.mjs
node utxo-compiler/scripts/verify-atomic-swap-compat.mjs \
  utxo-compiler/output/atomic-swap-compat/2026-12-16T09-38-41-339Z/atomic-swap-minimal.json
```

最终源码 SHA256 `828a13082b02b0906438737aaae04c865cf824b3aa464a4d751a6c98fb2ef904`；产物 SHA256 `6e21b1774512ba7a2f879a766f127c6b0d5da68e6a32ef10f838b006092499e2`。编译日志、每次源码快照及中间失败结果均保留于 `output/atomic-swap-compat/`。最终 VM 记录在 `2026-12-16T09-38-41-339Z/runtime-2026-12-16T09-39-30-466Z/results.json`；[可追踪摘要](evidence/2026-12-16-atomic-swap-compat.json)。

**边界 / 下一步：**这些是合成交易的离线 SDK 脚本测试，不是节点接收、链上部署、时间最终性或完整双链交换验证。没有真实钱包、API、广播、Compose 或 migration。编译仍只用顺序、限资源、无网络、自动删除的临时容器。待官方提供对应源码或说明后再比较修复方向；当前不适合真实资金。不要把这一副本替换为官方原文教学基线。
