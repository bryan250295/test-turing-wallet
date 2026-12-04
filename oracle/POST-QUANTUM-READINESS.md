# Oracle / TuringUSD 抗量子准备度研究

> 状态：研究与本地代码审计（不是生产抗量子实现）  
> 基准日期：2026-12-04  
> 范围：Market Oracle、signed report、replay checkpoint / receipt、Turing Wallet、Bridge 管理签名与传输边界

## 1. 一句话结论

当前项目已经有 domain separation、2-of-3 quorum、anti-equivocation 和 append-only evidence chain，但身份与授权仍依赖 `secp256k1 + EIP-712`。这些控制能防普通密钥失窃、重放和部分节点故障，却不能抵抗未来对椭圆曲线离散对数有效的量子攻击。

正确下一步不是自行发明或立刻替换密码算法，而是：

1. 建立密码资产清单（Cryptography Bill of Materials，CBOM）。
2. 让 report body、signature envelope 和 verifier 具备算法升级能力。
3. 以 detached ML-DSA 双签做离线实验和性能测试。
4. 等钱包、TBC / EVM verifier、密钥托管与正式迁移策略都具备后，才讨论端到端抗量子上线。

## 2. 什么是“抗量子”（零基础版）

### 2.1 英文叫什么

| 中文说法 | 常见英文 | 它真正表达什么 |
|---|---|---|
| 后量子密码学 | **Post-Quantum Cryptography（PQC）** | 为“足够强的量子电脑出现之后”准备的密码算法 |
| 抗量子密码 / 量子抗性密码 | **Quantum-Resistant Cryptography** | 强调算法要抵抗已知经典与量子攻击 |
| 量子安全 | **Quantum-Safe** | 常见产品或目标用语；是否真的安全仍取决于实现、协议和密钥管理 |
| 量子密码学 | **Quantum Cryptography / QKD** | 使用光子等量子设备传输密钥；与在普通电脑运行的 PQC 不同 |

本项目研究的是 **PQC**。它不需要量子电脑，也不是一台“抗量子机器”；它是在普通 CPU、服务器、浏览器或硬件安全设备上运行的一组密码算法。

### 2.2 为什么会出现

今天很多公开密钥系统把安全建立在某些“正向容易、反向极难”的数学题上：

```text
现在：公开钥匙 + 普通电脑 ──> 很难倒推出私人钥匙
未来：公开钥匙 + 足够强的量子电脑 ──> 某些数学题可能被快速解决
```

Shor 量子算法会严重威胁 RSA、Diffie-Hellman、ECDH、ECDSA 和 BLS 所依赖的整数分解或离散对数问题。也就是说，攻击者未来可能从公开资料推导私人钥匙，再伪造签名或解开以旧方式保护的密钥交换。

这不代表量子电脑今天已经能破解实际的 Ethereum 钱包。真正具备这种能力的 cryptographically relevant quantum computer（CRQC）何时出现仍未知。之所以现在准备，是因为密码迁移通常需要多年，而且今天被截获的长期机密可能被保存到未来再解密，即 **harvest now, decrypt later**。

### 2.3 它到底是什么：数学、标准还是程序

答案是三层都有，但含义不同：

```text
数学困难问题
   ↓ 设计成
密码算法（例如 ML-KEM、ML-DSA）
   ↓ 写成
公开标准（例如 NIST FIPS 203、204）
   ↓ 工程师实现为
密码库 / SDK / HSM / backend signer / wallet verifier / TLS protocol
```

- **核心是计算方法和密码算法**：规定如何产生 key、签名、验证或建立共享密钥。
- **标准是算法的精确定义和安全参数**：让不同团队可以互相兼容。
- **程序是标准的具体实现**：后端可以调用密码库，但前端、钱包、服务器、合约或验证器也可能需要支持。

所以 PQC **不只是一支后端程序**。如果 backend 产生 ML-DSA 签名，但钱包或链上 consumer 完全不会验证，那么整个产品仍不能叫端到端抗量子。

### 2.4 它主要能做什么

| 能力 | 零基础理解 | NIST 当前例子 | 项目例子 |
|---|---|---|---|
| 建立共享秘密 | 两端在公开网络上协商一把之后用于加密的秘密钥匙 | ML-KEM / FIPS 203 | 将来的 hybrid TLS、service-to-service secure channel |
| 数字签名 | 证明“是谁批准的”以及内容签后没有被修改 | ML-DSA / FIPS 204、SLH-DSA / FIPS 205 | Oracle report、checkpoint、Bridge admin action、wallet transaction |

KEM 通常不是拿来直接加密整份大型文件，而是建立一个共享秘密，再交给 AES 等对称算法加密实际数据。数字签名也不会隐藏内容；它负责身份和完整性。

### 2.5 它不能做什么

PQC 不会自动：

- 把错误的交易所价格变正确；
- 判断 TBC / USD 权重是否合理；
- 让单一 backend 变成去中心化 Oracle；
- 防止服务器本身被入侵、业务逻辑写错或管理员误操作；
- 让 TUSD 自动等于 USD；
- 保证某个算法永远不会发现新漏洞。

它只解决密码信任链中的特定问题，例如“这个 report 是否由允许的 key 签署”“签名是否被伪造”“通信双方如何安全建立密钥”。价格质量、经济安全、节点独立性与清算规则仍要由其他控制负责。

### 2.6 放进本项目会在哪里

```text
交易所 WebSocket 价格
        ↓                    （PQC 不决定价格是否正确）
Backend Oracle Aggregator
        ↓  canonical report
Oracle signer ── 数字签名   （未来可评估 ML-DSA）
        ↓
我们的 WebSocket / API      （transport 可评估 hybrid PQ TLS）
        ↓
Wallet / TuringUSD consumer （必须理解并验证同一种签名规则）
```

对当前项目来说，最先受影响的是 report signer、checkpoint / receipt signer、wallet / Bridge transaction identity 和长期传输机密。50/40/10 聚合、freshness、deviation、抵押率与清算公式不是 PQC 算法。

### 2.7 量子威胁不是所有密码学“一起失效”

| 密码能力 | 当前项目例子 | 主要量子影响 | 项目优先级 |
|---|---|---|---|
| 公钥签名 | secp256k1 / ECDSA、Ethereum transaction signature | Shor 算法会威胁私钥安全和签名真实性 | 高 |
| 密钥协商 | TLS 中的传统 ECDH | 长期秘密可能面临 “harvest now, decrypt later” | 高（传输与长期秘密） |
| 哈希 | SHA-256、Keccak-256、hash chain | 通用量子搜索降低安全余量，但不是 ECDSA 式的整体失效 | 中低；保留版本能力 |
| 对称加密 | 钱包 vault 的 XChaCha20-Poly1305 等 | 安全余量降低但 256-bit 级别仍有较强余量 | 中低；核验参数和实现 |
| 业务规则 | 价格权重、freshness、deviation、抵押率 | 不由量子算法直接破坏 | 不需重写，但其输入真实性仍要签名保护 |

所以“抗量子 Oracle”不是换掉聚合公式，而是升级 **谁能签名、验证者如何识别算法和公钥、怎样轮换、怎样防 downgrade，以及链上是否能验证**。

### 2.8 现阶段的正确决定

现在不需要立刻把 ML-DSA 写进 production。零基础到实施之间应先完成：

1. 理解 encryption、key exchange、digital signature、hash 与 wallet key 的差别。
2. 做密码资产清单，找出每个签名和密钥交换发生在哪里。
3. 确认 backend、wallet、TBC / EVM consumer 与运维系统是否能共同验证。
4. 比较 public key / signature 大小、速度、存储、gas、DoS limit 与 key rotation。
5. 先做隔离的离线双签实验，再决定是否值得进入产品路线。

在这些问题回答前，项目应保持现有 V1，不进行 production PQ activation。

### 2.9 TXID、sCrypt、scrypt 与抗量子签名不是同一层

先纠正一个容易混淆的名词：当前 TBC / TuringTXID **不是使用小写 `scrypt` 生成 TXID**。

| 名称 | 它是什么 | 在这里的角色 |
|---|---|---|
| **TXID / TuringTXID** | 交易内容的哈希指纹与索引 | TBC version 10 先构造分层承诺 header，再做 double-SHA-256，显示为 64 个十六进制字符 |
| **sCrypt**（大写 C） | Bitcoin Script / 智能合约开发语言与工具链 | 帮助开发、编译和测试合约；不是 TXID 哈希算法 |
| **scrypt**（小写） | RFC 7914 定义的 memory-hard password KDF | 常用于密码派生；与本项目 TXID 生成无关 |
| **PQC signature** | 例如 ML-DSA 的后量子公钥与数字签名 | 可替换未来交易的 ECDSA / Schnorr 授权证明；不必自动替换 TXID 哈希 |

本地 `tbc-lib-js@1.0.31` source audit 显示，version 10 或以上的交易采用以下逻辑：

```text
outpoints + sequence ──SHA-256──┐
input scripts       ──SHA-256──┼─> TuringTXID header ──SHA-256²──> reverse bytes ──> 64 hex
amount + output scripts ─SHA-256┘
```

因此，若以后只把交易授权从 ECDSA / Schnorr 换成 ML-DSA，同时保留 256-bit TuringTXID：

```text
当前概念：transaction + ECDSA signature / public key
          → TuringTXID header → SHA-256² → 64-hex TXID

抗量子概念：transaction + ML-DSA signature / public key
            → updated script / parser / verifier
            → TuringTXID header → SHA-256² → 64-hex TXID
```

两种 TXID 的**外观长度可以完全相同**，但签名字节不同，会改变 input-script commitment，最终 TXID 值也会不同。只看 `9a8f...c21d` 这样的 TXID，不能判断交易是否使用抗量子签名。只有协议另行决定把 TXID 输出升级为 512 bit，显示才可能变成 128 个 hex；那属于独立的 consensus / hash-agility 设计，不是采用 PQ 签名的必然要求。

真正明显的变化发生在 raw transaction。以 NIST ML-DSA-44 为概念例子，public key 为 1,312 bytes、signature 为 2,420 bytes，远大于常见的 secp256k1 公钥和 ECDSA 签名。因此必须一起评估：

- 新的 transaction / script version 与 algorithm tag；
- 新 opcode 或 verifier，以及所有 full node 的 consensus activation；
- wallet、SDK、address / key management 与 hardware support；
- transaction / script size、fee、bandwidth、storage、mempool 与 DoS limits；
- hybrid migration（例如 ECDSA **AND** ML-DSA）及防 downgrade policy。

当前 TBCNODE source 只找到 ECDSA / Schnorr 验证路径，没有找到正式的 PQ transaction / TXID 规格。上面的 ML-DSA 交易只是解释“可能看起来怎样”的概念模型，不是 TBC 官方未来格式，也没有在本轮实现。

## 3. 截至 2026-12-04 的标准状态

| 标准 / 算法 | 用途 | 当前状态 | 项目含义 |
|---|---|---|---|
| FIPS 203 / ML-KEM | 密钥封装、建立共享密钥 | 2024-08-13 final | 适合 transport / key establishment；不是签名替代品 |
| FIPS 204 / ML-DSA | 数字签名 | 2024-08-13 final | 最适合作为本项目 detached PQ attestation 的首个实验候选 |
| FIPS 205 / SLH-DSA | 无状态哈希基数字签名 | 2024-08-13 final | 不同数学路线的备选，但签名通常更大，需实测 |
| HQC | 备用 KEM | 已选中、仍在标准化 | 不能写成 final 标准；NIST 一般场景仍建议 ML-KEM |
| FN-DSA / FIPS 206 | 数字签名 | 仍在标准化 | 不作为当前 production baseline |

NIST IR 8547 的 final transition roadmap 已把传统 RSA、DH / ECDH、ECDSA / EdDSA 等列入迁移路线。它提供规划时间表，不表示某个日期所有现实系统会自动被攻破，也不应被当作量子计算机到达时间预测。

## 4. 当前项目的密码资产清单（CBOM v0）

这是代码审计得到的初始清单；不含任何 private key、password、seed phrase 或完整敏感钱包资料。

| 资产 / 边界 | 当前算法或协议 | 代码证据 | 暴露与用途 | 轮换 / 恢复现状 | PQ 状态 |
|---|---|---|---|---|---|
| Market report | EIP-712 + Keccak-256 + secp256k1 65-byte signature | `backend/src/market/market-report-v1.ts` | 2-of-3 Oracle 报告真实性 | signer set 有 key ID / address；没有算法字段 | 量子脆弱 |
| Oracle signer | viem `PrivateKeyAccount.signTypedData` | `backend/src/oracle-signer/oracle-signer-runtime.ts` | 对 canonical report 签名 | 单钥匙软件 key；独立文件约定 | 量子脆弱 |
| Replay checkpoint | `secp256k1-eip712-keccak256-v1` | `backend/src/market/market-quality-replay-checkpoint-v1.ts` | 承诺 exact replay prefix | algorithm 已显式标注，但只允许这一套 | 量子脆弱、具版本起点 |
| Replay head receipt | `secp256k1-eip712-keccak256-v1` | `backend/src/market/market-quality-replay-head-receipt-v1.ts` | witness transition / monotonic head | algorithm 已显式标注；单 witness | 量子脆弱、具版本起点 |
| Replay evidence hashes | SHA-256、部分 Keccak-256 | `market-quality-replay-anchor.ts`、`market-evidence-v1.ts` | canonical artifact / chain digest | 部分字段已有 algorithm label | 不是首要失效点 |
| Bridge / admin relayer | EVM private key / secp256k1 transaction signing | `backend/src/bridge/*relayer*.ts` | 管理与跨链交易授权 | 依赖 EVM account model | 量子脆弱 |
| Exchange feeds | `wss:` / TLS | `backend/src/market/feeds/*.ts` | 交易所价格传输 | production URL scheme 有约束；未固定 PQ / hybrid TLS | 未证明抗量子 |
| Local signer HTTP | Node plain HTTP | `backend/src/oracle-signer/oracle-signer-http.ts` | 本机学习 runtime | production 仍需 mTLS / private mesh | 非生产边界 |
| Turing Wallet vault | 编译产物可见 Argon2id、XChaCha20-Poly1305、secp256k1 primitive | Wallet extension artifact / WASM | vault 与交易签名 | 缺原始 source、SBOM、reproducible build | 只能做 artifact-level 判断 |
| Frontend status | REST / WebSocket public summary | `wallet/src/services/marketOracleReports.ts` | 展示 quorum / freshness | 不接收或独立验证完整签名 | 不是 trust anchor |
| TuringUSD consumer | 尚未配置 | `market-oracle-runtime.service.ts` | 将来借贷 / 清算依赖 | 当前 blocked | 尚无端到端验证 |

### 4.1 当前 report 的 crypto-agility 缺口

`MarketReportV1Attestation` 只有 `keyId` 和固定 65-byte `signature`。Signer-set commitment 包含 quorum、key ID 与 EVM address，却没有：

- `signatureSuite` / `algorithmId`
- canonical public key 或 `verificationMethodId`
- 可变长度 signature 的边界
- transition / cutoff policy
- 防 downgrade 的双轨验证规则

因此 verifier 的真实含义是“65 bytes → recover EVM address”，而不是可安全替换的验证接口。

## 5. 2-of-3 为什么不自动等于抗量子

```text
Signer A ─ secp256k1 ┐
Signer B ─ secp256k1 ├─ 2-of-3 quorum ──> 可抵抗单一 key / 节点故障
Signer C ─ secp256k1 ┘                    但三把 key 共享同一算法风险
```

Quorum 能提高运营与密钥故障容忍度，但如果所有 key 都依赖同一种量子脆弱算法，量子攻击属于共同模式失败（common-mode failure）。Domain separation、low-s、replay protection 和 append-only chain 依然有价值，只是不能阻止 Shor 算法从公开公钥恢复私钥后伪造新的签名。

## 6. 安全的迁移架构

### 6.1 先把语义和签名分开

```text
Canonical Market Report Body
            │
            ├── semanticDigest / schemaVersion
            │
            ├── ECDSA envelope v1  ── verifier allowlist
            │
            └── ML-DSA envelope v2 ── verifier allowlist
```

建议的学习版 envelope 仅作为设计目标：

```text
schemaVersion
signatureSuite
keyId
verificationMethodId | canonicalPublicKey
signature              # variable-length, suite-specific bound
signedSemanticDigest
```

未知算法、未知 key、重复 signer、错误长度、错误 canonical bytes、降级请求和过期 signer-set 都必须 fail closed。

### 6.2 双签不是“可选附加字段”

迁移期可采用：

```text
existing ECDSA quorum passes
             AND
required PQ policy passes
```

如果 PQ signature 只是 optional metadata，攻击者可删除它并让 verifier 回退旧路径。这不构成抗量子迁移。必须通过版本化 policy 明确 `both-required`、生效时间、旧算法 cutoff、emergency rollback 和 key revocation。

## 7. 分阶段实施计划

### P0 — 现在可做（低风险、无生产激活）

- [x] 建立 CBOM v0，识别 report、checkpoint、receipt、Bridge、wallet、TLS 和 vault 边界。
- [x] 确认当前 Oracle / replay 身份层绑定 secp256k1 / EIP-712。
- [ ] 为每项资产补 owner、数据寿命、public-key exposure、库 / 版本、rotation、revocation、recovery 和 consumer。
- [ ] 设计 `MarketReportV2` / `SignatureEnvelopeV2`，保持 V1 不变。
- [ ] 把 signer 与 `PrivateKeyAccount` 解耦为 signer / verifier provider interface。

### P1 — 离线实验（不可宣称 production PQ）

- [ ] 对同一 canonical semantic digest 产生 ECDSA + detached ML-DSA 签名。
- [ ] 建立 deterministic vectors 与负向测试：wrong algorithm / key、duplicate signer、downgrade、truncated / oversized signature、rollover overlap、rollback、canonical mismatch。
- [ ] 测 ML-DSA-44/65/87 与 SLH-DSA 的 key size、signature size、CPU、memory、WebSocket / DB payload 和 DoS limits。
- [ ] 只使用受维护、经过评审的库；不自行实现 PQ primitive。

### P2 — 平台与运维验证

- [ ] 评估 TBC / EVM verifier：precompile、account abstraction、application verifier 或 off-chain proof layer。
- [ ] 实测 calldata、gas / execution cost、batch verification 和失败成本。
- [ ] 规划 HSM / KMS 或受控软件 signer、独立 operator、rotation / revocation ceremony。
- [ ] 评估 TLS 1.3 与平台正式支持的 ML-KEM hybrid transport；长期秘密优先。

### P3 — 版本化迁移

- [ ] 发布新 schema / signer set / verifier policy，不 silent-reinterpret V1。
- [ ] 设 overlap observation window、明确 activation / cutoff / rollback。
- [ ] Consumer fail closed，拒绝 downgrade；监控两套签名的一致性和性能。
- [ ] 只有钱包、Oracle、consumer 和运维端到端验证后，才可使用“抗量子”产品表述。

## 8. EVM / 钱包是主要落地限制

当前 EVM 常见的 `ecrecover` 路径只验证 secp256k1。即使 backend 能生成 ML-DSA signature，也不代表 TBC / EVM 合约、Turing Wallet 或管理员账户已经能验证和使用它。

Ethereum 官方把 ECDSA accounts、BLS validators、KZG 和部分 pairing-based ZK 列为量子风险面，并研究 account abstraction、hash / lattice signature 与 verifier 迁移。但这是 roadmap / research，不是当前生产兼容保证。因此本项目目前最多能做 **off-chain learning prototype**，不能宣称端到端 PQ。

## 9. 抗量子不能解决的 Oracle 问题

PQC 只保护密码真实性与授权，不会自动解决：

- 交易所回传错误或被操纵的数据
- source correlation 与同一实际流动性重复计权
- stale / crossed / wide spread
- 聚合权重和阈值不合理
- signer 在签名前观察同一 backend evidence，缺乏真正独立观测
- TUSD peg、抵押率、清算与 bad debt 的经济风险

所以 market-data quality gate 与 crypto migration 必须作为两条独立安全线继续验证。

## 10. 验收标准

研究阶段完成不等于上线。进入下一阶段前至少需要：

1. CBOM 覆盖所有 signer、wallet、Bridge、TLS、backup、software update signing 和长期秘密。
2. 新 envelope 对 algorithm、key、schema、payload length 和 public key 有确定性编码与严格 allowlist。
3. ECDSA / PQ 双签有明确 `both-required` 或 cutoff policy，删除 PQ proof 必须失败。
4. 测试包含 downgrade、key rollover、revocation、replay、oversized signature 和 canonical mismatch。
5. 有实际 benchmark，不只比较理论 security category。
6. 链上 / 钱包 verifier 可独立验证；否则必须清楚标记为 off-chain learning only。
7. 不在日志、报告、测试向量或文档中暴露任何真实私钥、密码或 seed phrase。

## 11. 官方一手资料

- NIST：What Is Post-Quantum Cryptography?  
  <https://www.nist.gov/cybersecurity-and-privacy/what-post-quantum-cryptography>
- NIST FIPS 203 / ML-KEM  
  <https://csrc.nist.gov/pubs/fips/203/final>
- NIST FIPS 204 / ML-DSA  
  <https://csrc.nist.gov/pubs/fips/204/final>
- NIST FIPS 205 / SLH-DSA  
  <https://csrc.nist.gov/pubs/fips/205/final>
- NIST Post-Quantum Cryptography project  
  <https://csrc.nist.gov/Projects/Post-Quantum-Cryptography>
- NIST：HQC selected as backup KEM（尚非 final standard）  
  <https://www.nist.gov/news-events/news/2025/03/nist-selects-hqc-fifth-algorithm-post-quantum-encryption>
- NIST IR 8547：Transition to Post-Quantum Cryptography Standards  
  <https://www.nist.gov/publications/transition-post-quantum-cryptography-standards>
- NIST：Considerations for Achieving Crypto Agility  
  <https://csrc.nist.gov/pubs/cswp/39/upd1/considerations-for-achieving-crypto-agility/final>
- CISA / NSA / NIST：Quantum-Readiness Migration Roadmap  
  <https://www.cisa.gov/sites/default/files/2023-08/Quantum-Readiness%20-%20Migration%20to%20Post-Quantum%20Cryptography_508c.pdf>
- Ethereum.org：Quantum resistance roadmap  
  <https://ethereum.org/roadmap/security/quantum-resistance/>
- Ethereum Foundation：Post-Quantum Ethereum  
  <https://pq.ethereum.org/>

## 12. 研究边界

- 本文依据官方资料与当前本地代码进行研究，不预测量子计算机何时能实际攻破现有链。
- 没有实现或激活 ML-DSA / SLH-DSA，也没有生成或读取生产 key。
- 没有证明钱包编译产物的完整调用路径；缺少原始 source、SBOM 与 reproducible build 时只能作 artifact-level 判断。
- 没有证明 TBC / EVM、浏览器 TLS、HSM / KMS 或 TuringUSD consumer 已支持 PQ verification。
- 当前结论是 migration readiness baseline，不是安全认证、审计意见或生产 go-live 批准。
