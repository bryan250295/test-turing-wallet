# 请官方复核：原版 Clone 正例的两处 debugger 行为差异

准备日期：19 Dec 2026。**本地复核草稿，尚未发送。**仅讨论未修改官方脚本的两个正例，不包含修改候选脚本的对抗案例，也不宣称节点或网络漏洞。

## 可直接发给技术人员的短版

我们使用官方 UTXO Compiler v1.0.0（发布包记录的 commit `c77cbc151677cb16ddf96ae71457ff8e1ad49210`），原版二进制和官方 Clone 原文均未修改，开启 `--debug --asa`。合成数据中，新旧输出脚本及金额完全相同，观察到：

1. 使用 256 字节前缀中间状态时，在相同栈输入下执行 PC 68 的 `OP_PARTIAL_HASH`，SDK 1.0.31 得到完整旧脚本的 SHA-256，但原版 debugger 得到另一值，之后在 PC 95 父 TXID 核对失败。
2. 使用空前缀 / 完整脚本后缀的诊断正例时，两边 172 个可对齐 cursor 的主栈、辅助栈一致；但到 `OP_RETURN` / PC 245 后，SDK 停止，debugger 仍处理 PC 246 的尾部数据 push，多出一个栈项。

请确认这两个模拟器行为是否符合预期、应使用的终止 / 最终栈策略，以及该 commit 对应的官方源码仓库或修正版。这个 commit 目前只是发布包元数据，**并未确认属于哪个公开源码 repo**。附件仅含原文、两个合成正例的 CLI 输入 / 上下文与观察值，不含真实钱包、私钥、签名或实验补丁。

## 原理与实际观察图

```text
同一旧官方 Clone + 相同新输出脚本 / 金额
        ↓ 同样的 ctx12 → pre17 原始栈，注入相同交易上下文
        ├─ 非空前缀中间状态
        │    PC 68：同输入 → 两边产生不同哈希
        │                      ↓
        │    PC 95：debugger 才报告父 TXID 不一致
        │    这里是报错点，不是最早不同值的位置
        │
        └─ 空前缀诊断控制
             两边到 cursor 246 均为 [01]
             SDK 停止；debugger 再处理尾部数据 → [01, ffffffffffffff]

以上是本地运行结果 → 需要官方解释 / 修正版
不是已经修复 → 也不是节点已经接受真实交易
```

PC 为固定编译产物的从零开始指令编号；执行 PC 68 后，cursor 变为 69。SDK 使用默认 flags 870366。未分段布局仅是功能诊断控制，不宣称官方推荐部署方式。`01` 和尾部 `ff` 是临时栈项，不是金额或新增 UTXO。

## 精确版本与观察值

| 项目 | 指纹 / 值 |
| --- | --- |
| 官方源码 | https://docs.utxocompiler.com/boilerplate-contracts/clone |
| `.ct` SHA-256 | `d209c57bd3ec942808d7938333fc572ba498bec611636a603075ac7c44df5233` |
| 原版 Linux 二进制 SHA-256 | `30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c` |
| 256 字节程序 SHA-256 / SDK 完整脚本哈希 | `edefd1d40eb26b5b2681cd4dcab8ede08ff95e3c581777cc260df4ba883c8a2c` |
| 非空前缀正例 debugger 的 PC 68 结果 | `154c7b3e0782d4d2dfd7033eb3cd976eef82b1553bf885d33ce374a01152a1fd` |
| 未分段正例结束差异 | cursor 246 `[01]` → debugger cursor 247 `[01, ffffffffffffff]` |

原版源码此前已编译退出 0，30 条警告原样保留；本材料没有消除警告或替换工具。合成 version 10 数据、金额 10000 raw units，未签名、无手续费，仅做脚本功能诊断，不是完整交易验收。

## 最小复核包内容与使用

本仓库准备命令：

```bash
node utxo-compiler/scripts/prepare-clone-official-review.mjs
```

该命令只核对已保存的证据并生成 ZIP；**不运行 Docker、Compiler、VM 或网络请求**。只收录 10 个白名单文件：

```text
README.md                    本说明
clone.ct                     未修改的官方原文
diagnosis.json               19 Dec 保存的正例诊断摘要
full-program-positive/
  context.txt                合成交易执行上下文
  stdin.txt                  原始 29 项参数与单步命令
  observed.json              历史 SDK / debugger 关键栈快照
unsplit-positive-control/
  context.txt
  stdin.txt
  observed.json
SHA256SUMS                   上述 9 个文件的内容校验
```

包不含二进制；接收方需自行从[官方发布页](https://docs.utxocompiler.com/downloads)取得可运行的 Linux 原版，核对上面的二进制 SHA-256。不能直接在不支持该二进制的 macOS 上运行，也不要静默换成补丁版或其他版本。

在解压后的根目录核对文件（Linux）：

```bash
sha256sum -c SHA256SUMS
```

分别进入两个案例目录，在 Linux 下以原版工具执行：

```bash
cd full-program-positive
/path/to/utxo_compiler ../clone.ct --debug --asa < stdin.txt > debugger.log 2>&1
```

第二个案例从解压根目录改为 `cd unsplit-positive-control`，其余相同。`/path/to/utxo_compiler` 是接收方真实路径占位符，不是包内文件。两个案例在各自目录运行，`settxfile context.txt` 才能读取正确上下文；不要同时运行。

**CLI 传输说明：**stdin 第一行选 en，第二行空白选择全函数，接着按实际字节码 ABI 压 `ctx12 → pre17` 的 29 项。原版全函数 prompt 的字段标签不能直接当成最终压栈分组顺序；历史会话已逐字节核对初始栈。没有修复 CLI 或修改合约参数语义。包内命令只缩小 bytecode 显示窗口；本轮未重新执行打包后的输入，不宣称已做收件方独立复现。

每个 `observed.json` 明确区分历史 SDK 结果、历史 debugger 栈和未确认事项。单步命令有结束后的重复 cursor，不能按请求数统计实际指令或场景。进程退出 0 / 执行结束不是兼容验证通过。

## 希望官方回复的三项

1. 原版 `OP_PARTIAL_HASH` 对非空中间状态的结果是否符合预期？若否，哪一版本修正，以及对应可核对的源码 / commit？
2. `OP_RETURN` 后继续处理 padding 是否是 debugger 特有行为？应采用哪套终止与最终栈策略？
3. 如何在受支持的官方工具或离线节点环境验证同一正例？请提供版本、运行条件与预期结果，而非据此推定当前网络行为。

参考：[官方 debugger 指南](https://docs.utxocompiler.com/how-to-debug-a-contract)、[官方 debugger 手册](https://docs.utxocompiler.com/references/debugger_user_manual)。问题尚未发送；没有修复、链上部署、API、钱包操作或广播。
