# Learning Bridge backend

NestJS + TypeScript + Prisma + PostgreSQL. The React application remains in
`../wallet`. Shared DTO domain types and pure validation helpers live in `../shared`.

See [local setup and migration / 本地启动与迁移](../docs/backend-architecture.md).

## Modules

| Path | Responsibility |
| --- | --- |
| `src/auth` | TBC / EVM ownership challenges, expiring database sessions and CSRF guard |
| `src/htlc` | Controllers, DTO validation, ownership rules and database repositories |
| `src/htlc/engine` | Reviewed TBC SDK construction, signature/script verification, bounded queues |
| `src/bridge` | Approved FT registry, deployments, prepared orders and encrypted per-order custody |
| `src/database` | Prisma connection lifecycle |
| `src/common` | Health resources, sanitized audit events and HTTP errors |
| `prisma` | Database models, versioned SQL migrations and constraints |
| `scripts/import-storage.ts` | Atomic, repeatable legacy JSON import |
| `scripts/verify-bridge-asset.ts` | Operator entry point to verify and register the pinned source FT |

Controllers delegate business work to services. Repositories own database writes.
The HTLC engine receives repositories and its authenticated owner through an
`AsyncLocalStorage` scope; it does not read browser files or instantiate a second
database connection. Signing contexts are transient, owner-bound and expire after
15 minutes. Backend restarts require rebuilding unsigned transactions. Existing
on-chain transactions and database receipts are retained.

## Host development

Run `node scripts/setup-local.mjs` from the repository root first. Then start the
PostgreSQL and one-shot migration services using Compose (`docker compose up --build -d postgres migrate`). In this directory:

```bash
npm ci
npm run db:generate
npm run dev
```

`npm run build` emits `dist/backend/src/main.js` and `dist/shared`.
`npm start` runs the compiled application. The runtime `.env` uses the restricted app role; schema changes and legacy import
run with the separate migration role through Compose. The committed migrations are applied
with `prisma migrate deploy`; schema changes use a new migration, never a reset
or an unrecorded `db push` against existing data. Prisma is pinned to **7.10.1**;
follow that major version's commands when reading newer documentation.

## Authentication

- `POST /api/auth/challenge`: `{ chain: "tbc", network: "testnet", address }`.
  EVM EOA login also accepts `{ chain: "evm", network: "998", address }`.
- Sign the exact returned text with the corresponding wallet.
- `POST /api/auth/verify`: `{ challengeId, signature }`. The browser must retain
  the challenge cookie. Successful verification sets an HttpOnly session cookie
  and returns a CSRF token.
- `GET /api/auth/session` reads the current session and CSRF token.
- `POST /api/auth/logout` revokes the current session.
- Protected writes require `X-CSRF-Token`. Unsafe requests require the exact
  configured `Origin`; use the frontend proxy for same-origin cookies.

All HTLC routes require the authenticated TBC Testnet identity. Address query
parameters are checked against that identity. Secret retrieval additionally
requires a separate single-use ownership signature bound to the current session.
EVM login proves an EOA signature over chain-bound text; it does not verify wallet
network selection and does not link an EVM identity to a TBC identity. Smart
contract wallets / ERC-1271 and wallet linking are not implemented.

Local development API documentation: `http://localhost:5173/api/docs`.
Health endpoints: `/api/health/live`, `/api/health/ready`.

## Learning market feed

The Market page uses one backend-owned, event-driven feed rather than opening a
separate exchange connection from every browser:

```text
Hyperliquid / LBank / MEXC / Kraken WebSockets
                     |
                     v
            Backend market aggregator
                     |
                     v
        Same-origin /api/market/tbc-usd/ws
                     |
                     v
               React Market page
```

The aggregator subscribes to Hyperliquid's `l2Book` stream for TBC/USDC and uses
the first bid and ask levels as its top-of-book quote. It also receives LBank and
MEXC TBC/USDT books, and Kraken USDC/USDT plus USDT/USD conversion quotes. It
validates and combines these inputs once on the backend, then broadcasts the
shared snapshot to every connected browser. Browsers therefore do not expose
exchange-specific protocols, create duplicate upstream subscriptions, or need
cross-origin exchange WebSocket access.

`GET /api/market/tbc-usd` is the snapshot endpoint used for the initial page load
and an explicit manual refresh. It is not the normal live update path. The backend
may use REST to bootstrap a missing source or replace a stale one; subsequent
browser updates arrive through `/api/market/tbc-usd/ws`.

`GET /api/market/tbc-usd/delivery-metrics` exposes bounded, process-local delivery
diagnostics for the shared browser stream. The Market page reads it only after a
user explicitly opens and loads the diagnostics panel; there is no automatic
polling. Counters cover connections, upstream subscription lifecycle, semantic
deduplication, broadcast attempts, serialization, attempted UTF-8 payload bytes,
slow-client closures and send failures. They reset on process restart, are not
aggregated across replicas, store no client identity and perform no database
writes. Attempted payload bytes exclude WebSocket, TCP and TLS overhead and are
neither delivery acknowledgements nor cloud billing measurements. These transport
diagnostics do not affect the reference-confidence label or prove source identity,
price correctness or historical availability.

The source keys, venues, pairs, roles, 50/40/10 weights and downstream stream
version live in `shared/src/config/market.ts`. Backend feeds and the frontend
validator both derive their identities from that catalog, so a source change must
not be copied into separate client and server constants.

Exchange request symbols are catalogued there by transport as well. WebSocket
parsers/subscriptions and REST fallbacks call the same typed lookup instead of
repeating raw symbols inside each adapter. This distinction is necessary for
Kraken, whose WebSocket pairs contain `/` while its REST aliases do not. The
public provenance field intentionally keeps the existing `upstreamSymbol`, so
this refactor does not change the stream schema, formula, cadence or quote
identity. Protocol envelopes and endpoint paths remain adapter-local, and the
catalog lookup adds no network request, timer, database table or database write.

### Market stream v3: live provenance and Source Quality Gate v1

Stream version 3 keeps the learning-only source quality gate and adds a bounded
`market-source-provenance-v1` object to every accepted live quote. It identifies
the canonical feed and upstream symbol, the active secure transport, whether the
endpoint is an allowlisted official host, and whether `observedAt` came from an
exchange event or had to fall back to the backend receipt time. Official hostnames
are disclosed without a path or query; custom proxy hostnames are always redacted.
The payload-authentication value is currently `none`, because TLS transport does
not make an unsigned exchange payload a cryptographic price proof.

This provenance is a live inspection aid only. It is deliberately stripped from
the one-minute frozen learning-round snapshots before persistence, so adding it
does not increase the database record shape or create a second history stream.

The same shared catalog also carries `market-asset-identity-v1`, a static,
review-dated identity evidence layer for the Market page. It is deliberately not
copied into each quote or learning round, performs no recurring API request and
adds no database writes:

- Hyperliquid `@1059` is graded **official route linked**. A 9 Dec 2026
  `spotMeta` inspection mapped it to TBC / TuringBitChain, token ID
  `0xbd000fe4fd5cc113a1d50fb130b659cc`, six decimals and HyperEVM contract
  `0x43091E1dE65b7347dC0a0c248008836e17814830`, matching the official TBC to
  HyperCore guide. Hyperliquid reports `isCanonical=false`, so the UI does not
  call it a canonical Hyperliquid market.
- LBank and MEXC are graded **official listing match**. Their official notices
  identify the listed project as TuringBitChain, but the cited evidence does not
  expose an immutable chain-specific asset ID. A ticker match alone remains
  insufficient.
- Kraken rows are conversion inputs and make no TBC identity claim.

These grades are project-curated descriptive evidence, not exchange signatures,
deposit-route guarantees or proof that the public exchange asset is redeemable
for the wallet's Devnet TBC. They do not change quality acceptance, the composite
price or reference confidence. Updating a grade requires a new explicit review
of the cited official material.

The source quality gate remains between the cached top-of-book quotes and the
composite calculation:

```text
Exchange WebSocket / REST fallback
                 |
                 v
     Structural quote validation
  (identity, positive bid/ask, not crossed)
                 |
                 v
       Latest quote cache per source
                 |
                 v
       Source Quality Gate v1
  (time, spread, skew, parity, deviation)
                 |
                 v
   Strict and indicative composites
                 |
                 v
  Market stream v3 snapshot -> browser
```

The gate evaluates only information already supplied by the current adapters:
bid, ask, midpoint, exchange observation time and backend receipt time. It
calculates source age, observation-to-receipt lag, TBC-market observation skew,
bid/ask spread in basis points, stablecoin parity deviation, and—when all three
TBC markets are otherwise eligible—the normalized TBC/USDT deviation from their
median. Hyperliquid TBC/USDC is normalized through Kraken USDC/USDT before this
median check.

The current boundaries are explicit examples for the learning lab:

| Check | Learning-v1 boundary | Result when exceeded |
| --- | ---: | --- |
| Source age | 90 seconds | Source is unavailable |
| Future timestamp tolerance | 10 seconds | Reject source |
| Observation-to-receipt lag | -10 to +30 seconds | Reject source |
| TBC-market observation skew from newest TBC source | 30 seconds | Reject lagging source |
| TBC market bid/ask spread | 100 bps (1%) | Reject source |
| Conversion bid/ask spread | 50 bps (0.5%) | Reject source |
| Normalized TBC deviation from median | 300 bps (3%) | Reject source |
| Stablecoin conversion deviation from parity | 300 bps (3%) | Reject source |

A value exactly on a boundary passes; the rejection occurs only after the limit
is exceeded. These thresholds are not exchange recommendations and have not been
calibrated from production distributions, stress replays or lending risk policy.
In particular, the parity rule is a learning circuit breaker: a real stablecoin
depeg can be valid market information rather than a faulty feed.

Every source remains visible in the v3 snapshot even when the gate rejects it.
Its quote, transport state, measured quality metrics and structured rejection
reasons remain available for inspection. Rejected sources do not participate in
the composite. The strict 50/40/10 estimate is suspended if any required source
does not pass. The separate indicative estimate uses only accepted TBC markets
and renormalizes their remaining weights; it is diagnostic and is not an Oracle
price.

Quality Gate v1 still does **not** inspect order-book depth, quoted size, recent
trades, volume or executable slippage. It also does not prove that an exchange
symbol maps to the intended asset or contract, produce signed reports, establish
an independent signer quorum, or provide on-chain verification and replay
protection. The bounded learning history below preserves aggregator observations;
it does not change those trust boundaries. Consequently this stream remains
unsuitable for borrowing, liquidation or any other value-moving decision.

### Fixed-point Quality Gate v2 reference and shadow evaluation

The repository also contains `learning-fixed-point-v2`, a parallel reference
implementation for testing deterministic quality decisions. It does **not**
replace `learning-v1`, change the live stream's pricing policy, alter a composite, or change any
`market-report-v1` signature. Existing v1 reports and stored observations keep
their original meaning.

The v2 reference accepts canonical unsigned decimal strings with exactly 12
fractional digits, converts them to integer units, and uses `BigInt`
cross-products for spread, deviation and parity thresholds. A value exactly on
a threshold passes; a value one atomic price unit beyond it fails. Half-up
rounding is used only to display metrics and never decides acceptance. Timestamp
limits are also compared as integers, and source and rejection output order is
canonical.

At runtime the backend may evaluate the same in-memory candidates with v1 and v2
and compare their acceptance decisions in a bounded, internal shadow diagnostic.
An adapter or comparison failure cannot affect the snapshot: the diagnostic is
marked unavailable, warnings are rate-limited, and v1 remains authoritative.
This is migration evidence, not a production activation mechanism.

Language-neutral golden vectors cover arithmetic boundaries and complete
five-source assessments. TypeScript consumes them in the normal market test
suite, while a separate Python standard-library implementation independently
recomputes the same integer decisions:

```bash
npm run market:test
npm run market:quality-v2:python
```

Retained v1 learning rounds can also be replayed through v2 as a read-only,
database-backed, exchange-offline descriptive inspection. The command reads
only retained snapshot history: stored rounds are update-immutable, while the
retention job can prune old rounds. It scans ascending public round IDs in
batches of at most 500 inside one PostgreSQL `REPEATABLE READ`, `READ ONLY`
transaction and uses each snapshot's saved `generatedAt` as its evaluation
time. It does not contact an exchange, write to PostgreSQL, invoke a signer,
publish an API or alter the active policy:

```bash
npm run market:quality-v2:replay
npm run market:quality-v2:replay -- --max-rounds 10000 --output ./market-quality-replay.json
npm run market:quality-v2:replay -- --through-round-id 12345 --output ./market-quality-replay.json
npm run market:quality-v2:replay:verify -- --input ./market-quality-replay.json
```

The default and maximum scan are both 43,200 rounds (a nominal 30-day prefix at
one round per minute). Retention boundary timing can leave slightly more rows,
in which case the artifact is explicitly a truncated prefix rather than a full
retained-window scan. The transaction has an explicit 10-second Prisma max-wait
bound and 300-second execution timeout (the database adapter's 5-second connection
timeout can fail earlier), so contention or an unexpectedly slow scan fails
instead of holding an unbounded snapshot. Its first statement
sets the transaction read-only. Before paging, the command captures an inclusive
eligible upper round, first round and eligible count with the same v1 identity
filters. Every page uses the same MVCC snapshot and is constrained by that upper
round. Consequently, later inserts (including a later commit of a lower reserved
BIGSERIAL ID) and concurrent retention pruning cannot change the rows visible to
that run. `--through-round-id` selects an existing eligible retained boundary as
of the transaction snapshot and fails closed if it is missing, pruned or belongs
to another evidence identity.

For a fixed observed input set, standard output is deterministic JSON containing
source identity, boundary / scan / truncation metadata, an evaluator-bound
canonical SHA-256 input fingerprint, recomputed-v1 versus recomputed-v2 decision
transitions after a complete stored-v1 quality integrity check, replay-unavailable
counts and nearest-rank metric distributions against the replay v2 example
boundaries. Each metric states its input, evaluated, replay-unavailable, sampled
and evaluated-source-missing counts so an adapter or integrity failure cannot be
mistaken for a complete distribution. Top-level coverage reports retained-input
coverage separately from evaluator coverage, so a truncated prefix and an
unavailable replay round cannot be conflated with complete calibration.
`--output` writes the same JSON artifact and automatically creates a detached
integrity manifest at `${output}.manifest.json`. For example, an output of
`./market-quality-replay.json` also creates
`./market-quality-replay.json.manifest.json`. The manifest binds the exact UTF-8
artifact bytes with their SHA-256 digest and byte length, then repeats selected
identity, boundary, coverage, evaluator and input-fingerprint fields so an
offline verifier can reject either byte tampering or a mismatched artifact /
manifest pair. The destination path itself is not embedded in either document.
Raw snapshots, database configuration, current wall-clock time and secrets are
not emitted.

Both files are private (`0600`) and each is installed by same-directory temporary
file plus atomic rename with file and directory synchronization. The artifact is
made durable first and the candidate manifest is published last. This is
crash-durable ordering, not a single atomic rename of two files. On a new target,
a crash can leave an artifact without its manifest. When an existing pair is
overwritten, a crash after the artifact rename but before the manifest rename can
instead leave the new artifact beside the old manifest. In both cases the offline
verifier rejects the pair.

Manifest presence by itself is therefore **not** a completion marker. A replay
bundle is complete only after
`npm run market:quality-v2:replay:verify -- --input <artifact>` succeeds for the
exact pair. Use a new, unique output target for every replay run; do not overwrite
an earlier pair or run concurrent writers against the same target. Compare or
archive pairs only after successful verification.

The verifier is deliberately offline. It reads only the supplied artifact and
manifest; it does not connect to PostgreSQL or an exchange, invoke a signer, or
write either file. The manifest path defaults to `${input}.manifest.json` and can
be supplied explicitly when the pair has been renamed:

```bash
npm run market:quality-v2:replay:verify -- --input ./market-quality-replay.json
npm run market:quality-v2:replay:verify -- \
  --input ./renamed-replay.json \
  --manifest ./renamed-replay.manifest.json
```

Successful verification means only that the exact bytes match the unsigned
manifest and that its repeated fields agree with the parsed replay artifact. It
does not prove who created the files, when they were created, the provenance or
truth of the retained database rows, or the truth of the original exchange
observations. Because raw snapshots are intentionally absent from the artifact,
the verifier also cannot independently recompute its canonical input fingerprint;
it can only verify that the artifact and manifest bind the same recorded value.
The manifest is not a signature, timestamp or external commitment.

After the exact artifact / manifest pair passes that offline verification, it
can optionally be recorded in a private, append-only local hash chain:

```bash
npm run market:quality-v2:replay:anchor -- \
  --input ./market-quality-replay.json \
  --ledger ./market-quality-replay-anchor

npm run market:quality-v2:replay:anchor:verify -- \
  --input ./market-quality-replay.json \
  --ledger ./market-quality-replay-anchor

# When the detached manifest has been renamed, supply it explicitly to either command:
npm run market:quality-v2:replay:anchor:verify -- \
  --input ./renamed-replay.json \
  --manifest ./renamed-replay.manifest.json \
  --ledger ./market-quality-replay-anchor
```

The anchor command first performs the same bounded artifact / manifest
verification described above; an invalid, mismatched, changed or oversized pair
is never appended. The ledger must be a real current-user-owned directory with
mode `0700`. Its canonical sequence records are current-user-owned regular files
with mode `0600` and no additional hard-link aliases. Every read strictly verifies all retained records, their
contiguous sequence numbers, previous-record digest links and record digests.
Symbolic links, unexpected entries, gaps, reordering, tampering and configured
record-count or byte limits fail closed. The implementation bounds stable-scan
and concurrent-writer retries, and publishes each record through a private
durable temporary file plus atomic hard-link compare-and-set and directory
synchronization. Concurrent writers therefore compete for one sequence number;
anchoring the exact same verified pair again is idempotent rather than a second
append. The verifier proves inclusion of that exact pair only in the currently
retained chain.

Anchor records contain artifact and manifest digests, byte lengths, selected
public replay identity / boundary fields, the preceding record digest and a
local recorded-at value. They do not contain raw snapshots, input or ledger
paths, database configuration, secrets, private keys or signer material. The
ledger is deliberately unsigned and remains in the same host and operator trust
domain as the replay files. It can expose edits, gaps or reordering inside the
retained chain, but it does **not** prove authorship, source provenance, database
truth or trusted creation time. Without an independently retained head, a
contiguous tail deletion or complete ledger replacement is also not detectable.
Consequently this is application-level same-host integrity evidence, not a
signature, WORM archive, transparency log or external commitment.

There is no automatic repair or chain reconstruction. Corruption or an
unexpected entry must be investigated rather than silently rewritten.

An accepted local head can additionally be authenticated by the dedicated
`market-quality-replay-anchor-checkpoint-v1` EIP-712 domain. Provision a new
secp256k1 key and stable key ID specifically for this checkpoint role. **Never
reuse** a Market Oracle report key, Bridge admin key, minter key, wallet key or
their state directories. The private-key file and checkpoint state directory
must be current-user-owned private filesystem objects; the command verifies the
configured address before signing:

```bash
npm run market:quality-v2:replay:anchor:checkpoint -- \
  --ledger ./market-quality-replay-anchor \
  --state ./market-quality-replay-checkpoint-state \
  --output ./published-checkpoint-000000000001.json \
  --private-key /secure/path/replay-checkpoint-v1.key \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --key-id replay-checkpoint-v1 \
  --expected-signer-address 0x<checksummed-dedicated-address> \
  --expected-state-head none

npm run market:quality-v2:replay:anchor:checkpoint:verify -- \
  --checkpoint ./published-checkpoint-000000000001.json \
  --ledger ./market-quality-replay-anchor \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --expected-key-id replay-checkpoint-v1 \
  --expected-signer-address 0x<checksummed-dedicated-address> \
  --expected-checkpoint-id 0x<checkpoint-id-retained-out-of-band> \
  --require-current-head
```

`--expected-state-head` is mandatory. Use the literal `none` only for an
intentional first checkpoint. Every later execution must supply the exact
previous checkpoint ID obtained from an independently retained head; a missing,
empty, rolled-back or different state then fails before signing. The CLI value
alone is not an external head store: production use needs an independent
monotonic CAS/log service to supply and advance that pin. Export files are
immutable. Use a unique output path for each successor; if publication fails
after the private state commit, retry with that committed checkpoint ID as the
expected state head and a new safe output path.

Each checkpoint binds the ledger and deployment IDs, dedicated signer set,
checkpoint index, anchor sequence and head digest, plus the immediately previous
checkpoint ID, sequence and head digest. The private checkpoint state verifies
its complete retained chain before extending it and rejects gaps, unexpected
entries, aliases and changed files. When its required expected-head value comes
from an independent monotonic store, it also rejects a rolled-back or forked
local state relative to that pin. A standalone published
checkpoint can authenticate the configured signer and prove inclusion of its
signed prefix in a supplied local anchor ledger. If the local ledger has grown,
verification reports the unsigned tail; `--require-current-head` rejects it, and
`--minimum-sequence` lets a caller pin a locally required floor. Verification
also requires the exact independently expected checkpoint ID. Historical-prefix
inspection must be explicitly selected with `--allow-historical`; it is reported
as historical scope rather than current-head verification.

This remains a **single-signer learning checkpoint**. A signature does not prove
the exchange observations or database rows were true, and `signedAt` is a signer
assertion rather than trusted time. Standalone verification does not prove that
the supplied file is the latest external checkpoint. If the key, checkpoint
state, ledger and verifier remain under one host/operator, a complete rollback
of all of them is still possible. Meaningful rollback resistance therefore
requires independently operated monotonic head retention or a WORM/transparency
store; stronger availability and compromise resistance additionally require a
separately defined quorum policy. No checkpoint command activates the replay
policy or changes production consumers.

#### External replay-head CAS receipt protocol

The provider-neutral replay-head client separates checkpoint creation from
external publication. These are deliberately two different trust events:

```text
verified local anchor prefix
          |
          v
checkpoint signer creates a canonical, local read-only signed checkpoint file
          |
          v
HTTPS compare-and-set request to a separately operated head service
          |
          v
witness signs the committed transition and returns a receipt
          |
          v
client verifies the receipt, then publishes a local read-only copy
```

The checkpoint command always runs first. The publication command never signs a
checkpoint, silently rebases it, or retries a state-changing request against a
new head. It verifies the supplied checkpoint and predecessor receipt locally,
then asks the service to advance one exact `(revision, receiptId, checkpointId)`
state. The checkpoint signer and receipt witness are separately pinned roles and
must use different addresses.

The namespace is deterministic. The implementation exports
`deriveMarketQualityReplayHeadNamespaceIdV1` from
`src/market/market-quality-replay-head-receipt-v1.ts`; use that function as the
source of truth when provisioning a service. It computes
`keccak256(abi.encode("replay-head-receipt-namespace-v1", environmentId,
ledgerId, deploymentId, checkpointSignerSetId))`, where the checkpoint signer
set ID itself commits to its version, quorum `1`, key ID and checksummed address.
Changing the environment, ledger, deployment, checkpoint key ID or checkpoint
address therefore selects another namespace. `storeId`, the witness key ID and
witness address are independently pinned in every command and receipt; they are
not inferred from the endpoint URL. All ID arguments are non-zero lowercase
`bytes32` values, and both signer addresses use their checksummed form.

Bootstrap publication uses the literal `none` for both predecessor arguments:

```bash
npm run market:quality-v2:replay:anchor:checkpoint:head:publish -- \
  --checkpoint ./published-checkpoint-000000000001.json \
  --previous-receipt none \
  --expected-previous-receipt-id none \
  --endpoint https://replay-head-witness.example/v1/namespaces/<namespace-id> \
  --store-id 0x<64-lowercase-hex> \
  --environment-id 0x<64-lowercase-hex> \
  --namespace-id 0x<derived-64-lowercase-hex> \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --expected-checkpoint-key-id replay-checkpoint-v1 \
  --expected-checkpoint-signer-address 0x<checksummed-dedicated-address> \
  --expected-witness-key-id replay-head-witness-v1 \
  --expected-witness-address 0x<checksummed-separate-address> \
  --output ./replay-head-receipt-000000000001.json \
  --auth-token-file /secure/path/replay-head.token
```

`--auth-token-file` is optional. For a successor, supply both the authenticated
predecessor receipt and its exact receipt ID retained through an independent
channel; all remaining identity flags stay pinned:

```bash
npm run market:quality-v2:replay:anchor:checkpoint:head:publish -- \
  --checkpoint ./published-checkpoint-000000000002.json \
  --previous-receipt ./replay-head-receipt-000000000001.json \
  --expected-previous-receipt-id 0x<independently-retained-receipt-id> \
  --endpoint https://replay-head-witness.example/v1/namespaces/<namespace-id> \
  --store-id 0x<64-lowercase-hex> \
  --environment-id 0x<64-lowercase-hex> \
  --namespace-id 0x<derived-64-lowercase-hex> \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --expected-checkpoint-key-id replay-checkpoint-v1 \
  --expected-checkpoint-signer-address 0x<checksummed-dedicated-address> \
  --expected-witness-key-id replay-head-witness-v1 \
  --expected-witness-address 0x<checksummed-separate-address> \
  --output ./replay-head-receipt-000000000002.json \
  --auth-token-file /secure/path/replay-head.token
```

HTTPS is mandatory. `--allow-http-loopback` permits only literal `127.0.0.1`
or `[::1]` HTTP for local protocol tests; hostnames such as `localhost` are
intentionally rejected so a bearer token cannot follow name resolution outside
the loopback boundary. It must not be used for an external deployment. Endpoint
credentials, query strings, fragments and redirects are rejected.

Both methods carry the same fixed, explicit routing key. The client sends
`X-Replay-Head-Store-Id`, `X-Replay-Head-Environment-Id`,
`X-Replay-Head-Namespace-Id`, `X-Replay-Head-Ledger-Id` and
`X-Replay-Head-Deployment-Id` on every `PUT` and reconciliation `GET`. Each
value is a non-zero, lowercase `bytes32`. A service must require exactly one
value for every header, validate it, and use the complete five-value tuple as
the head lookup boundary. In particular, two stores may intentionally use the
same namespace; their different store IDs select different heads even when the
other four values are identical. URL path parsing, the bearer-token subject,
or namespace alone must not silently supply or collapse this routing scope.

The service contract for that one endpoint is:

- `PUT` accepts canonical
  `market-quality-replay-latest-head-cas-request-v1` JSON. The request contains
  the pinned store/environment/namespace/ledger/deployment identities, the
  exact expected tuple, and the complete signed candidate checkpoint.
- The client sends `Idempotency-Key: <candidate-checkpoint-id>`. Bootstrap also
  sends `If-None-Match: *`; a successor sends
  `If-Match: "<previous-receipt-id>"`. The service must scope its idempotency
  cache by the authenticated five-value scope above (or an equivalent
  collision-free tenant key) as well as this header; a checkpoint ID alone is
  not a global cross-store or cross-namespace idempotency identity.
- The service must strongly and atomically compare all expected state, advance
  exactly one revision, persist the new head, and only then return a canonical
  `market-quality-replay-head-receipt-v1` JSON body signed by the pinned witness.
  Its entity tag should be the quoted receipt ID. A stale/forked expectation is
  `409 Conflict` or `412 Precondition Failed`, never an implicit rebase.
- `GET` on the same URL returns the single strongly consistent current receipt,
  not a cache or eventually consistent replica. Receipt responses use
  `application/json` (an optional UTF-8 charset is accepted) and are bounded to
  32 KiB.

Service implementations can import
`validateMarketQualityReplayHeadCasRequestForServiceV1` from
`scripts/publish-market-quality-replay-head-v1.ts`. Given canonical request
bytes, raw scope headers, the current authenticated receipt (or `null` for
genesis), pinned checkpoint/witness identities and a service-declared commit
time, it:

1. requires the header scope, body scope and configured five-value scope to be
   identical;
2. authenticates the candidate checkpoint against the pinned checkpoint key;
3. authenticates the current receipt against the pinned witness and requires
   the request's entire expected `(revision, receiptId, checkpointId)` tuple to
   match it; and
4. reuses the receipt/checkpoint primitives to require the exact next index,
   matching previous checkpoint ID, anchor sequence and head digest, and a
   `committedAt` value no earlier than its predecessor, returning the exact next
   receipt message for witness signing.

The service must call this validator against the current head read inside the
same serializable transaction or equivalent linearizable CAS. It must atomically
install only the returned transition before releasing its signed receipt. The
validator prevents skipped/forked transitions and identity confusion; as a
library function, it cannot by itself make a datastore atomic, durable or
independently operated.

If `PUT` has a transport ambiguity, returns `409`/`412`, or returns a `5xx` that
could follow an ambiguous server-side commit, the client performs exactly one
`GET`. It accepts reconciliation only when the returned signature, all pinned
identities, exact predecessor transition and candidate checkpoint match.
Otherwise it stops. It does not loop, resend the `PUT`, adopt a competing head
or construct a replacement checkpoint. Other non-success responses and
malformed or mismatched receipts fail immediately.

The optional bearer-token file must be current-user-owned, mode `0600`, have one
link, and contain exactly one printable ASCII token with no newline. Do not put
the token in a command argument, repository, checkpoint, receipt or log. The CLI
uses sanitized failure output and never prints the token.

Verify a retained receipt and its exact transition without contacting the
service:

```bash
npm run market:quality-v2:replay:anchor:checkpoint:head:verify -- \
  --receipt ./replay-head-receipt-000000000002.json \
  --checkpoint ./published-checkpoint-000000000002.json \
  --previous-receipt ./replay-head-receipt-000000000001.json \
  --expected-receipt-id 0x<receipt-id-retained-out-of-band> \
  --store-id 0x<64-lowercase-hex> \
  --environment-id 0x<64-lowercase-hex> \
  --namespace-id 0x<derived-64-lowercase-hex> \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --expected-checkpoint-key-id replay-checkpoint-v1 \
  --expected-checkpoint-signer-address 0x<checksummed-dedicated-address> \
  --expected-witness-key-id replay-head-witness-v1 \
  --expected-witness-address 0x<checksummed-separate-address>
```

Use `--previous-receipt none` only when verifying the first externally witnessed
receipt. Revision 1 may bootstrap from any otherwise valid signed checkpoint. It
proves that the witness declared that checkpoint as the starting head; it does
not retroactively prove that the checkpoint's earlier local history was
externally retained. Every later receipt must be the exact next revision and
must extend the checkpoint ID in the previous receipt. Its witness-declared
`committedAt` may equal but must not precede the prior receipt. Equality is
allowed because multiple commits can occur within one clock-resolution unit.

The verifier's success scope is intentionally
`historical-offline-receipt-transition`. It authenticates the configured
checkpoint signer and witness, exact receipt ID, identities, checkpoint binding
and one predecessor transition. It neither queries nor proves the service's
current head. The nondecreasing rule detects a declared-time rollback inside
the supplied authenticated chain; `committedAt` remains a witness assertion,
not trusted time.

The publication output is installed atomically as a current-user-owned `0444`
regular file, and an identical existing file is idempotent. This is local
read-only evidence only. File mode `0444` is **not WORM storage**: the host owner
or administrator can still remove or replace it.

This repository now also provides a **local loopback reference service** for the
same contract. It is deliberately a deployable learning implementation, not a
claim that an independent external fault domain already exists. The service:

- keys every head, lock and idempotency record by the complete five-field scope;
- serializes CAS operations per scope inside one process, so two distinct
  competing candidates sharing that process produce one winner and one rejected
  expectation; identical requests converge idempotently;
- stores a self-contained atomic current-head document plus append-only canonical
  request/receipt pairs, fsyncs files and directories, repairs an interrupted
  post-commit retention write on restart, and validates the complete retained
  predecessor chain before serving a recovered head;
- recovers the specific two-link staging state left by a crash during immutable
  install, rejects unexplained aliases, and fail-stops a scope when `rename`
  succeeds but directory durability is uncertain until authenticated restart;
- durably removes sibling staging files when an early temporary write, file
  sync or rename fails, and fails closed if that cleanup itself cannot be made
  durable;
- rejects unsafe scope/state files, noncanonical requests, ambiguous headers,
  compressed/oversized bodies, mismatched preconditions and idempotency reuse;
- rejects a successor whose witness-declared `committedAt` precedes the current
  authenticated head, leaving that head unchanged and recoverable on restart;
- exposes exact-path `GET` / `PUT` on `/v1/replay-head`, with no-cache receipt
  responses, quoted receipt-ID ETags and optional timing-safe bearer-digest
  comparison. Rejected bounded bodies are drained for safe keep-alive reuse;
  unbounded, ambiguous and oversized unread bodies close the connection after
  the response;
- listens only on literal `127.0.0.1` or `::1`. Hostnames and non-loopback HTTP
  listeners are intentionally outside this reference server. The loopback CLI
  also sets 5-second header, 10-second request and 5-second keep-alive timeouts.

Storage selection is mandatory and fail-closed. `--storage-backend file` keeps
the single-process reference behavior described above. `--storage-backend
postgres` opens the serializable PostgreSQL implementation through a dedicated
runtime login. The process never falls back from PostgreSQL to files after a
connection, migration, scope or privilege failure.

Prepare a current-user-owned `0700` state directory and separate witness key and
bearer-token files with mode `0600`, then start one process. The two secrets must
not be the same path or hard-linked inode:

```bash
npm run market:quality-v2:replay:anchor:checkpoint:head:serve -- \
  --host 127.0.0.1 \
  --port 3102 \
  --storage-backend file \
  --state-dir /secure/replay-head-state \
  --witness-private-key /secure/replay-head-witness.key \
  --auth-token-file /secure/replay-head.token \
  --store-id 0x<64-lowercase-hex> \
  --environment-id 0x<64-lowercase-hex> \
  --namespace-id 0x<derived-64-lowercase-hex> \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --expected-checkpoint-key-id replay-checkpoint-v1 \
  --expected-checkpoint-signer-address 0x<checksummed-dedicated-address> \
  --witness-key-id replay-head-witness-v1 \
  --expected-witness-address 0x<checksummed-separate-address>
```

For PostgreSQL, first run the administrator-only provisioner against an already
migrated database. `DATABASE_URL` is accepted only from the process environment
(normally injected by a local secret manager); it is never accepted as a command
argument. The runtime password file must be current-user-owned mode `0600`, have
one link, and contain exactly 64 lowercase hexadecimal characters with an
optional final newline. The command creates or verifies one `NOINHERIT` login,
removes broad direct privileges, grants only scope/receipt `SELECT` plus the
append function, and inserts one immutable role-to-scope binding. An exact rerun
is idempotent. Conflicting bindings, unsafe role attributes, memberships,
ownership, excessive effective table privileges, or a missing role for an
existing binding fail before authorization is recreated. Ownership checks cover
the major audited PostgreSQL catalogs used by this schema; they are not a proof
that the role owns no object in every extension-specific catalog.

```bash
npm run market:quality-v2:replay:anchor:checkpoint:head:provision:postgres -- \
  --runtime-role replay_head_runtime_v1 \
  --runtime-password-file /secure/replay-head-db.password \
  --scope-id <lowercase-uuid-v4> \
  --store-id 0x<64-lowercase-hex> \
  --environment-id 0x<64-lowercase-hex> \
  --namespace-id 0x<derived-64-lowercase-hex> \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --checkpoint-signer-key-id replay-checkpoint-v1 \
  --checkpoint-signer-address 0x<checksummed-dedicated-address> \
  --witness-key-id replay-head-witness-v1 \
  --witness-address 0x<checksummed-separate-address>
```

The provisioner assumes the reviewed migrations are already installed. It
checks the expected table and function signatures, but does not hash or
re-attest the function body, owner or `SECURITY DEFINER` setting. Treat the
migration/database owner as a trust root. Because PostgreSQL role DDL contains
the generated password value, statement logging for this administrative command
must be disabled or redacted.

Create a separate mode-`0600`, single-link URL file containing exactly one
`postgresql://` URL whose username is the provisioned runtime role, then start
the same loopback server with PostgreSQL storage:

```bash
npm run market:quality-v2:replay:anchor:checkpoint:head:serve -- \
  --host 127.0.0.1 \
  --port 3102 \
  --storage-backend postgres \
  --postgres-database-url-file /secure/replay-head-runtime.url \
  --postgres-runtime-role replay_head_runtime_v1 \
  --witness-private-key /secure/replay-head-witness.key \
  --auth-token-file /secure/replay-head.token \
  --store-id 0x<64-lowercase-hex> \
  --environment-id 0x<64-lowercase-hex> \
  --namespace-id 0x<derived-64-lowercase-hex> \
  --ledger-id 0x<64-lowercase-hex> \
  --deployment-id 0x<64-lowercase-hex> \
  --expected-checkpoint-key-id replay-checkpoint-v1 \
  --expected-checkpoint-signer-address 0x<checksummed-dedicated-address> \
  --witness-key-id replay-head-witness-v1 \
  --expected-witness-address 0x<checksummed-separate-address>
```

For an isolated local protocol test only, replace `--auth-token-file` with the
explicit `--allow-unauthenticated-loopback` flag. The existing publisher can use
`http://127.0.0.1:3102/v1/replay-head` together with `--allow-http-loopback`.

The file-backed implementation is linearizable only among calls sharing one
service instance. The PostgreSQL backend adds cross-process serializable CAS and
durable append-only database rows, but the current runtime process, database
credential and witness key still share one operator trust domain. Neither mode
adds TLS termination, replication, independently operated custody or WORM media.
The append function rejects canonical requests above 64 KiB and canonical
receipts above 32 KiB before taking the scope-row lock or casting either value
to JSONB. This mirrors the HTTP and protocol limits and reduces parse
amplification if a runtime credential is misused. It does not avoid the cost of
PostgreSQL receiving the TEXT parameters and does not replace connection limits,
rate controls or statement timeouts.
Therefore they remain reference implementations and integration targets, not
proof of external independence, immutable retention, trusted time,
multi-witness quorum or the truth of the original exchange/database
observations. A production deployment must place the database and witness in an
independently operated fault domain, add authenticated TLS and audit its
recovery/retention controls. The reference file service also caps
one authenticated recovery chain at 100,000 committed heads and refuses the
next successor; a long-lived deployment needs an audited rollover/archive
design rather than raising that bound casually. No service command activates
replay or changes the production Oracle consumer policy.

The nondecreasing `committedAt` rule is a protocol tightening: an older retained
v1 chain containing a declared-time rollback will now fail authenticated
recovery instead of being served. It does not validate NTP, constrain checkpoint
`signedAt`, or create a trusted clock.

CLI artifacts are marked `postgres-repeatable-read-read-only-snapshot`. The
captured first endpoint is checked even for a truncated prefix; a complete scan
also checks its captured count and final endpoint. A truncated prefix still does
not evaluate its unscanned tail. Canonical hashing and v2 policy evaluation run
after the read transaction commits, so CPU work does not unnecessarily extend
the database snapshot. Separate replay executions can still observe different
committed database states; compare artifacts by their canonical input fingerprint
and boundary metadata. The input fingerprint and detached artifact digest are
integrity/comparison values, not digital signatures or proof that the retained
history itself was originally truthful.

This output is evidence for human review, not an automatic policy proposal.
`learning-v1` remains active, v2 stays replay-only, and producing or verifying a
manifest does not activate any policy, signer or consumer. The tool deliberately
selects no thresholds. Retention limits, unavailable snapshots, top-of-book
quotes and the absence of outcome labels must be considered before any explicit
versioned cutover decision. Metrics are descriptive post-gate evidence: values
for unavailable sources are censored, some derived metrics exist only after
earlier gates pass, and the report does not summarize the future-timestamp lead
distribution. It must not be described as complete production calibration.

The automated replay suite also exercises deterministic synthetic injected-fault
scenarios (time boundaries, lag, skew, spread, TBC deviation, stablecoin depeg and
source unavailability). Their labels are expected policy decisions only: they are
not observed exchange truth, execution or liquidation outcomes, and are kept out
of retained-history percentiles and threshold selection.

```bash
npm run market:quality-v2:scenarios
npm run market:quality-v2:scenarios:test
```

Activating v2 would require explicit new evidence/report/stream versioning,
reviewed historical and stress replay evidence, risk-approved threshold
calibration, an agreed cutover boundary, and consumer migration. It must not be
activated by renaming or mutating a v1
identifier.

### Append-only learning rounds

The backend records at most one first-write-wins observation per aligned UTC
minute. Recording is independent of browser WebSocket ticks and page refreshes:

```text
Exchange WebSockets -> in-memory quality snapshot -> 1-minute recorder
                                                    |
                                                    v
                                      update-immutable, retention-pruned round
                                                    |
                          +-------------------------+------------------+
                          v                                            v
             public read-only history API                    fixed 30-day prune
                          |
                          v
                 recent rounds on Market page
```

Each row freezes the full generated snapshot plus scalar fields needed for
bounded list queries. PostgreSQL enforces one `TBC/USD` row per minute, strictly
increasing `BIGSERIAL` public cursors (gaps are allowed), valid strict/indicative
relationships and an UPDATE-rejection trigger. Both strict-available and
strict-suspended observations are retained so later calibration does not erase
quality failures. Database or retention errors fail open: the live market stream
continues and the recorder waits for its next scheduled interval rather than
starting a tight retry loop.

The runtime role has `SELECT` on the round table, but no direct table or column
`INSERT`, `UPDATE`, `DELETE`, or sequence access. Appends go through a fixed
`SECURITY DEFINER` database function that supplies the pair and schema/formula
versions, uses database-owned IDs and recording timestamps, and preserves
first-write-wins semantics. A second fixed function removes rows whose
database-owned `recordedAt` is older than 30 days and is invoked at most daily.
This bounded history is intended for learning replay and threshold calibration;
consumers must not treat retention-bounded rows as a permanent ledger.

Public read-only resources:

- `GET /api/market/tbc-usd/rounds?limit=10&before=<roundId>` returns newest-first
  summaries with decimal-string prices and a cursor. Limits are capped at 100.
- `GET /api/market/tbc-usd/rounds/:roundId` returns the public summary and the
  frozen source snapshot for one retained round.
- `GET /api/market/tbc-usd/calibration-evidence` replays at most the latest
  1,440 retained rounds and returns descriptive threshold distributions plus a
  historical reliability summary. The summary reports retained minute-bucket
  completeness, replay-evaluable versus replay-unavailable rounds, strict
  TBC/USD availability, weighted TBC/USDT market-path coverage and per-source
  acceptance counts. Contract v3 also reports fixed-size cadence-continuity
  evidence: the number of interior gap runs, single- versus multi-minute gaps,
  the longest and most recent gap, and the longest and trailing recorded runs.
  Gap timing comes from adjacent retained `bucketStart` values; the retained
  rows do not contain enough evidence to attribute a gap to downtime, restart,
  snapshot failure, insert failure or a capture that ran too long. Full
  market-path coverage does not by itself mean the
  separate USDT/USD conversion passed or that a strict TBC/USD quote existed.

The calibration-evidence response uses one existing bounded history read and a
60-second in-memory cache shared by concurrent callers. The reliability summary
is derived inside that replay; it does not add a second database query, another
recorder, a polling timer or any database write. Its percentages must use only
`evaluatedRounds` as their denominator, while `replayUnavailableRounds` and
missing minute buckets remain visibly separate. These retained observations are
not an uptime SLA, and absent buckets are never backfilled with prices that were
not actually observed. The decision counts are produced only after stored-v1
integrity and fixed-point replay checks; source acceptance is not proof of price
truth, source independence, backend integrity or a signed Oracle attestation.

Every response explicitly reports `signerKeyId: null` and `signature: null`.
These IDs are database observation cursors, not signed Oracle round IDs. The
Market page loads recent history once and on manual refresh; it does not query
the database for every upstream price event.

Each upstream WebSocket uses heartbeat checks, an initial-quote timeout and a
90-second accepted-quote inactivity timeout. It reconnects after 1, 3 and 10
seconds. After that bounded cycle the source enters REST fallback instead of
reconnecting forever. A successful fallback check may request another WebSocket
recovery only after the recovery cooldown, so an unreachable exchange cannot
create a tight retry loop.

The default upstream endpoints can be overridden in the root `.env`; Compose
passes all four values to the backend:

```dotenv
MEXC_API_BASE_URL=https://api.mexc.com
MEXC_WS_URL=wss://wbs-api.mexc.com/ws
LBANK_WS_V3_URL=wss://openapi.lbank.com/wss/openapi/public
LBANK_WS_V2_URL=wss://api.lbank.info/ws/V2/
```

`MEXC_API_BASE_URL` must be an exact HTTPS origin. The three WebSocket settings
must be exact `wss:` URLs without credentials, query strings or fragments. LBank
V3 is the primary stream; the V2 URL is a temporary compatibility path before REST
fallback. Keep the V2 override available only while the exchange still supports it.

Protocol references:

- [Hyperliquid WebSocket subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions)
- [Kraken Spot WebSocket v2 ticker](https://docs.kraken.com/exchange/api-reference/spot-websocket-v2/ticker)
- [LBank WebSocket subscription](https://www.lbank.com/apidocs/websocket/subscription/), [order book](https://www.lbank.com/apidocs/websocket/public/order-book/) and [V2-to-V3 migration](https://www.lbank.com/apidocs/guides/v2-to-v3/)
- [MEXC protobuf integration](https://www.mexc.com/api-docs/spot-v3/websocket-market-streams/protocol-buffers-integration) and [official protobuf schemas](https://github.com/mexcdevelop/websocket-proto)

Run the market feed parser and lifecycle tests with `npm run market:test`.

Run `npm run market:metadata:verify` for an opt-in drift review of the five
configured source metadata routes. The command makes four bounded, read-only HTTPS
requests to the official Hyperliquid, LBank, MEXC and Kraken metadata endpoints
and classifies each configured source as `match`, `drift` or `unavailable`. It
prints one versioned JSON document and exits non-zero unless all five sources
match. It has no timer, database dependency, persistent output or ability to
change the running quote/quality policy; run it manually when reviewing source
configuration or before a release. Network/HTTP/malformed-response failures are
reported as `unavailable`, never as a successful metadata match.

The LBank check uses the public V3 trading-product endpoint
`POST https://openapi.lbank.com/api/v3/market/symbols` with the configured
`tbc_usdt` identifier. It verifies the returned category, base/quote assets,
online status and trading state. LBank's public V3 request also receives the
documented nanosecond `ex-timestamp` header; it contains no credential or secret.
The runtime quote path remains independent:
LBank V3 WebSocket is primary, V2 WebSocket is temporary compatibility, and the
legacy V2 REST order book is only a bounded quote fallback while it is available.

This page is a learning/reference quote, not a signed production oracle. Exchange
symbols, asset identity, source freshness and deviation still need independent
verification before any borrowing, liquidation or other value-moving decision.

### Signed report v1 foundation

The repository now defines and tests the next trust boundary without changing
the meaning of the unsigned learning-round API. `market-report-v1` uses an
EIP-712 message whose domain binds the report to one chain and one deployed
verifier contract. The message binds all of the following values:

- schema, `TBC/USD` pair, formula and quality-policy identifiers;
- signer-set identifier and epoch-minute round ID;
- oldest accepted-source observation, issued and expiry times;
- strict status, exact 12-decimal fixed-point price and source counts; and
- a 32-byte hash of the canonical source evidence.

The codec accepts only plain decimal strings and converts them to integers; it
does not sign `JSON.stringify()` output or JavaScript floating-point values.
Available reports require all five configured sources and a positive price.
Suspended reports carry a zero price and can never supply a consumer price.

The canonical builder derives the signer-set ID from the configured exact-three
allowlist; callers cannot supply an arbitrary ID. The commitment includes the
quorum plus sorted key IDs and addresses, so a report cannot claim one set while
being checked against another. The off-chain verifier then requires at least two
valid signatures from those three unique, authorized Oracle identities. It
rejects duplicate key IDs, duplicate
identities, unknown keys, signer mismatches, wrong EIP-712 domains, stale
observations, expired/future reports, suspended reports and non-increasing round
IDs. The Bridge Admin and Minter identities are intentionally outside this set.

### Optional process-isolated signer runtime

Compose now includes an **opt-in local learning deployment** for the next
off-chain stage. It is disabled by default and is started only with the
`oracle-signers` profile:

```text
quality-gated market snapshot
              |
              v
 deterministic evidence + EIP-712 candidate
              |
              v
       backend coordinator
        /        |        \
       v         v         v
 signer 1    signer 2    signer 3       (internal POST /sign only)
 one key     one key     one key
 one state   one state   one state
       \         |         /
        +---- verify each ----+
                   |
                   v
          first 2 valid of 3
                   |
                   v
       sanitized signed-report status
```

Each signer runs in its own container, loads exactly one read-only private-key
file, recomputes and validates the candidate evidence before signing, and writes
its per-round anti-equivocation commitment to a dedicated persistent volume.
Before listening, it proves that volume supports an exclusive write, file
`fsync`, same-directory hard link and directory `fsync`, then removes and syncs
the probe names. `/health` returns success only after that probe; a later commit
I/O failure revokes readiness until the process restarts. Filesystems that do
not support hard links or directory `fsync` therefore fail closed instead of
silently weakening anti-equivocation durability.
The backend never mounts these Oracle key files. It calls the three internal
origins concurrently with a bounded timeout and verifies every returned
signature against the configured exact-three public allowlist. Signer `/health`
and `/sign` ports are exposed only on the Compose network; there is no host port.

The backend activation set consists of the report domain plus all three numbered
key IDs, addresses and URLs below. They must be supplied together. If that whole
set is blank, the backend leaves signed-report coordination disabled. A partial
set is rejected at startup rather than silently reducing the quorum. The local
signer profile additionally requires the shared signer-set JSON:

| Root `.env` variable | Purpose |
| --- | --- |
| `ORACLE_REPORT_CHAIN_ID` | Positive EIP-712 domain chain ID |
| `ORACLE_REPORT_VERIFYING_CONTRACT` | Non-zero checksummed address bound into the EIP-712 domain |
| `ORACLE_SIGNER_1_KEY_ID` … `ORACLE_SIGNER_3_KEY_ID` | Three distinct public signer identifiers |
| `ORACLE_SIGNER_1_ADDRESS` … `ORACLE_SIGNER_3_ADDRESS` | Three distinct checksummed addresses derived from the signer keys |
| `ORACLE_SIGNER_1_URL` … `ORACLE_SIGNER_3_URL` | Exact internal origins; for Compose use `http://oracle-signer-1:3101` through `http://oracle-signer-3:3101` |
| `ORACLE_SIGNER_TIMEOUT_MS` | Optional per-round request timeout, 100–5000 ms; default `2000` |
| `ORACLE_SIGNER_SET_JSON` | Exact JSON array of the same three `{ "keyId", "address" }` public identities, supplied to every signer |

Each key file must contain exactly one 32-byte hex private key, optionally with a
`0x` prefix. Store the three owner-only files (`chmod 600`) at
`.secrets/oracle-signer-1.key`, `.secrets/oracle-signer-2.key` and
`.secrets/oracle-signer-3.key`. Compose exposes each one as a read-only secret to
only its matching service. Never put a private key in `.env` or in
`ORACLE_SIGNER_SET_JSON`. The signer refuses to start unless the key derives the
configured expected address and that identity appears in the shared signer-set
JSON. Compose injects the remaining service-local variables:
`ORACLE_SIGNER_KEY_ID`, `ORACLE_SIGNER_EXPECTED_ADDRESS`,
`ORACLE_SIGNER_PRIVATE_KEY_FILE`, `ORACLE_SIGNER_STATE_DIR`,
`ORACLE_SIGNER_HOST` and `ORACLE_SIGNER_PORT`.

After the public identities and three ignored `.secrets/` key files have been
prepared outside source control, validate and start the opt-in profile:

```bash
docker compose config --quiet
docker compose --profile oracle-signers config --quiet
docker compose --profile oracle-signers up --build -d
```

`compose.production.yaml` deliberately contains no signer services and never
mounts Oracle private keys. Its backend accepts only the same public coordinator
variables. A future production deployment should point the three URLs at
separately operated HTTPS signer endpoints behind authenticated private
transport (for example an mTLS gateway or private service mesh), not at three
containers on the application VPS. Until that authenticated transport is
implemented and validated, the local profile remains a learning/test topology.

Do not expose the signer services outside the private Compose network. Their HTTP
API currently has **no mTLS or application-level request authentication**. The
profile also does not create keys, deploy a verifier, submit a report on-chain or
connect a TuringUSD consumer. `ORACLE_REPORT_VERIFYING_CONTRACT` binds the signed
domain; configuring an address does not prove that code is deployed there.

This local profile provides key/process isolation and durable anti-equivocation
state, but three containers controlled by the same host and operator are still
**one operational trust boundary, not a decentralized Oracle**. Production-grade
independence requires separate operators/hosts or KMS/HSM boundaries, mutually
authenticated transport, immutable report/signature persistence, a deployed
on-chain verifier with replay protection, and the official consumer interface.
The signers independently recompute every derived midpoint, quality decision and
weighted result, but they still receive the raw bid/ask evidence from the same
coordinator. That catches tampered calculations; it does not prove that the raw
exchange observations are authentic. Independent data collection or verifiable
source attestations remains required before production use.

Run the deterministic codec, golden digest, quorum and consumer-gate vectors:

```bash
node --import tsx --test src/market/market-report-v1.test.ts
```

## Current limits

- Run one backend replica: build contexts, display caches and bounded queues are
  in memory. Database advisory locks protect persistent merges across processes,
  but this is not a distributed transaction worker.
- `wallet_identities.role` is reserved for later management features. No admin
  dashboard or privilege-elevation API is supplied.
- Bridge orders retain frozen terms and owner-scoped history. Each has unique
  encrypted custody; payment details require explicit acknowledgement. The backend
  verifies source transfers and can automatically mint after the confirmation
  threshold when `V15_MINTER_KEY_FILE` points to an owner-only (`chmod 600`) key
  matching `V15_MINTER_ADDRESS`. Without that file, the MetaMask mint flow remains
  available. Automatic attempts persist the signed raw transaction before broadcast
  and only retry that exact nonce/hash.
- With Compose, set the host path in the root `.env`, for example
  `V15_MINTER_KEY_FILE=./.secrets/v15-minter.key`. Compose mounts it read-only at
  `/run/secrets/v15_minter_key`; the host file must be mode `600`. Leave the
  variable unset to keep automatic minting disabled.
- Optional testnet Admin automation uses two separate owner-only files:
  `V15_ADMIN_SIGNER_1_KEY_FILE=./.secrets/v15-admin-signer-1.key` and
  `V15_ADMIN_SIGNER_2_KEY_FILE=./.secrets/v15-admin-signer-2.key`. Both must be
  set, mode `600`, and match the configured signer addresses. The backend saves
  each exact signed proposal/approval before broadcasting and waits for six
  canonical confirmations between them. Leave both unset to retain the manual
  MetaMask activation flow. Keeping both keys in one backend preserves the
  on-chain 2-of-2 sequence but intentionally places both signers in one trust
  boundary; use this only for the configured test networks.
- Sepolia burn-return payouts do not use those Admin signers. After the user's
  irreversible burn reaches six confirmations, the custody signer freezes one
  exact TBC payout and the backend now broadcasts and reconciles it automatically.
- Authentication and funded flows need user wallet acceptance after the migration.

## Reverse bridge preparation

The user selected permanent escrow of the existing lwFT; supply does not decrease.
`POST /api/bridge/orders/:id/redemption/preview` accepts `{ from }` and requires the
original TBC session, CSRF, a completed forward settlement and its saved admin.
`BridgeRedemptionService` checks custody recovery and unspent MT deposit evidence,
then the existing token binding, canonical target block, nonce, balance and a new
paused escrow's constructor simulation. It returns a 60-second read-only fee quote.
No database records or transactions are created by preview. Temporary source read
failures follow the same bounded retry rules as forward verification.

The compiled escrow artifact is independent of the existing wrapped-token artifact.
Escrow creation is now persisted and wallet-confirmed. These additional authenticated,
CSRF-protected write routes live under `/api/bridge/orders/:id/redemption`:

| Endpoint | Purpose |
| --- | --- |
| `GET deployments` | Restore the original order's saved escrows |
| `POST deployments` | Fresh reserve/fee check and immutable deployment preparation (`{ from }`) |
| `POST deployments/:deployment/begin` | Fresh preflight and single-use wallet send slot |
| `POST deployments/:deployment/submit` | Attach the public creation hash (`{ txHash }`) |
| `POST deployments/:deployment/check` | Verify canonical creation, runtime/initial state and 6 confirmations |
| `POST deployments/:deployment/cancel` | Discard unused preparation; awaiting-wallet also requires `{ notSent: true }` |

`RedemptionEscrowRepository` freezes intent fields and uses sender locks shared with
other deployment/mint calls. PostgreSQL limits runtime updates to observations and
forbids record deletion. No EVM signing key or automatic deployment exists. Status
unavailability retains prior evidence; hash recovery does not open another wallet send.
The additive migration is `202610290001_redemption_escrow_deployments`.

Token approval/locking and source release routes remain disabled. Redemption orders,
TBC fee funding, unique UTXO reservation, custody signing and release recovery are next.

## Prepared bridge orders

All routes use the authenticated TBC Testnet identity; writes also require CSRF.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/bridge/orders/setup` | Custody readiness and this identity's verified deployments |
| `GET /api/bridge/orders` | Prepared orders first, then recent closed preparations, at most 20 |
| `POST /api/bridge/orders` | Freeze reviewed terms and allocate encrypted custody atomically |
| `POST /api/bridge/orders/:id/cancel` | Close an unused preparation, retaining its custody record |

The preparation DTO accepts only `idempotencyKey`, `deploymentId`, `amount` and
`recipient`. The service gets the sender from the signed-in identity and the FT,
decimals, target contract and confirmation policy from server configuration and
verified records. A repeated request ID with identical terms returns the same
record; different terms return a conflict. At most 3 open preparations per identity.
Custody private keys and WIFs are never returned. Payment details and unsigned
wallet calls are exposed separately after their validation gates. See the
architecture guide for the independent custody encryption key and backups.

## Wallet-confirmed settlement

All routes are under `/api/bridge/orders/:id/settlement`, scoped to the original
TBC identity. POSTs require Origin/CSRF; quote/begin/check use bounded source/RPC
queries. GET reads saved progress without opening a wallet prompt.

| Suffix | Method | Purpose |
| --- | --- | --- |
| `/` | GET | Saved source proof, custody payment address after activation, wallet attempts |
| `/open` | POST | Acknowledge custody, authenticate the saved encrypted key, check source checkpoint and target, reveal payment details |
| `/deposit` | POST | Attach a TXID or recheck the existing exact MT output |
| `/calls` | POST | Fresh source/target verification and a 60-second unpause/mint fee quote |
| `/calls/:attemptId/begin` | POST | Recheck proof, role, fees and nonce; reserve one wallet send slot |
| `/calls/:attemptId/submit` | POST | Save the MetaMask transaction hash without assuming success |
| `/calls/:attemptId/check` | POST | Verify exact transaction, receipt, canonical block, event and 6 confirmations |
| `/calls/:attemptId/cancel` | POST | Discard an unused quote or a user-confirmed rejected/unsent wallet request |

Unknown sends require Activity-hash recovery. Discarding local state cannot cancel
an on-chain transaction. Source outpoints have a database-wide unique reservation,
including across target deployments. Mint calldata is derived from frozen terms;
the browser independently compares every ABI word before opening MetaMask.
The contract also rejects replayed order/deposit keys. Invalid or reorganized
evidence after a send requires reconciliation. Failed node reads retain history;
neither payment nor mint is automatically retried.

### Redemption preparation

After a verified escrow deployment, `GET/POST /api/bridge/orders/:id/redemption/orders` lists or saves preparation terms; `POST /api/bridge/orders/:id/redemption/orders/:redemption/cancel` closes an unused preparation. Original TBC session and mutation CSRF apply. POST accepts `{escrowId,idempotencyKey,holder,tbcRecipient,amount}`. Only the original lwFT holder is supported. A fresh unspent reserve and target check precedes a serialized aggregate reservation (maximum 3 preparations). `redemption_orders` terms/evidence are immutable to the runtime role; only status/cancelledAt may change. This is preparation only: no token approvals/locking, fee funding, custody signing or broadcasts. See learning-bridge.md section 12.

### Native fee funding and MT release

The full-original-deposit return now has persisted fee details, an immutable unsigned plan, unique source/fee input reservations, permanent-lock receipt verification, gated custody signing and fixed-TXID broadcast/reconciliation. Routes are under `/api/bridge/orders/:id/redemption/orders/:redemption/release`: GET progress; POST `open`, `funding {txid}`, `lock {txHash}`, `sign {planHash,authorize:true}`, `broadcast {planHash,authorize:true}`, `check`. Native funding needs 6 confirmations, a sufficient single P2PKH output and unspent status. Plans and signed bytes are insert-only to the runtime role; no signed raw or keys enter public DTOs. Signing and sending are explicit actions after a freshly verified exact permanent lock. After funding, the browser now provides wallet unpause, exact allowance and permanent locking (section 14). Partial releases are rejected. See learning-bridge.md section 13.

### Wallet-confirmed redemption locking

`GET .../redemption/orders/:redemption/wallet` loads saved requests; POST `wallet/state` checks the next live step; `wallet/quote {kind,from}` persists a 60-second reviewed call; `wallet/:call/begin`, `submit {txHash}`, `cancel {notSent?}`, `check` reserve/send/recover/verify it. Kinds are unpause, reset, approve, lock. All require the original TBC session and mutation CSRF. Full source/fee/plan preflight gates quote/begin; exact allowance and calldata are independently validated. Original sender locks now include these requests. After a lock receipt/event reaches 6 canonical confirmations, the saved release becomes locked and the existing explicit custody signing/broadcast flow applies. See learning-bridge.md section 14.
