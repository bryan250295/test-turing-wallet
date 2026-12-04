-- PostgreSQL foundation for an independently deployed replay-head witness.
-- Configured scopes and retained receipts are immutable. Each scope is bound
-- to one simple PostgreSQL login role; that role and the witness process are
-- one trust domain. The replay-head service transaction locks the scope row,
-- reads the highest revision and appends one exact canonical request/receipt
-- pair.

CREATE TABLE "market_quality_replay_head_scopes" (
	"id" UUID NOT NULL,
	"runtimeRole" VARCHAR(63) NOT NULL,
	"storeId" CHAR(66) NOT NULL,
	"environmentId" CHAR(66) NOT NULL,
	"namespaceId" CHAR(66) NOT NULL,
	"ledgerId" CHAR(66) NOT NULL,
	"deploymentId" CHAR(66) NOT NULL,
	"checkpointSignerKeyId" VARCHAR(96) NOT NULL,
	"checkpointSignerAddress" CHAR(42) NOT NULL,
	"witnessKeyId" VARCHAR(96) NOT NULL,
	"witnessAddress" CHAR(42) NOT NULL,
	"createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

	CONSTRAINT "mq_replay_head_scopes_pkey" PRIMARY KEY ("id"),
	CONSTRAINT "mq_replay_head_scope_identity_key" UNIQUE (
		"storeId", "environmentId", "namespaceId", "ledgerId", "deploymentId"
	),
	CONSTRAINT "mq_replay_head_scope_runtime_role_check" CHECK (
		"runtimeRole" ~ '^[a-z_][a-z0-9_]{0,62}$'
	),
	CONSTRAINT "mq_replay_head_scope_bytes32_check" CHECK (
		"storeId" ~ '^0x[0-9a-f]{64}$'
		AND "environmentId" ~ '^0x[0-9a-f]{64}$'
		AND "namespaceId" ~ '^0x[0-9a-f]{64}$'
		AND "ledgerId" ~ '^0x[0-9a-f]{64}$'
		AND "deploymentId" ~ '^0x[0-9a-f]{64}$'
	),
	CONSTRAINT "mq_replay_head_scope_key_ids_check" CHECK (
		"checkpointSignerKeyId" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$'
		AND "witnessKeyId" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$'
	),
	CONSTRAINT "mq_replay_head_scope_addresses_check" CHECK (
		"checkpointSignerAddress" ~ '^0x[0-9A-Fa-f]{40}$'
		AND "witnessAddress" ~ '^0x[0-9A-Fa-f]{40}$'
		AND lower("checkpointSignerAddress") <> '0x0000000000000000000000000000000000000000'
		AND lower("witnessAddress") <> '0x0000000000000000000000000000000000000000'
	),
	CONSTRAINT "mq_replay_head_scope_separation_check" CHECK (
		"checkpointSignerKeyId" <> "witnessKeyId"
		AND lower("checkpointSignerAddress") <> lower("witnessAddress")
	)
);

CREATE TABLE "market_quality_replay_head_receipts" (
	"receiptId" CHAR(66) NOT NULL,
	"scopeId" UUID NOT NULL,
	-- Protocol uint64 values require NUMERIC: PostgreSQL BIGINT is signed.
	"revision" NUMERIC(20,0) NOT NULL,
	"checkpointId" CHAR(66) NOT NULL,
	"previousReceiptId" CHAR(66) NOT NULL,
	"previousCheckpointId" CHAR(66) NOT NULL,
	"committedAt" NUMERIC(20,0) NOT NULL,
	-- TEXT preserves the exact canonical JSON bytes used for idempotency and
	-- authenticated recovery; JSONB would normalize those bytes.
	"canonicalRequest" TEXT NOT NULL,
	"canonicalReceipt" TEXT NOT NULL,
	"recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

	CONSTRAINT "mq_replay_head_receipts_pkey" PRIMARY KEY ("receiptId"),
	CONSTRAINT "mq_replay_head_receipt_scope_revision_key" UNIQUE ("scopeId", "revision"),
	CONSTRAINT "mq_replay_head_receipt_scope_checkpoint_key" UNIQUE ("scopeId", "checkpointId"),
	CONSTRAINT "mq_replay_head_receipt_scope_fkey" FOREIGN KEY ("scopeId")
		REFERENCES "market_quality_replay_head_scopes"("id")
		ON DELETE RESTRICT ON UPDATE CASCADE,
	CONSTRAINT "mq_replay_head_receipt_uint64_check" CHECK (
		"revision" BETWEEN 1 AND 18446744073709551615
		AND "committedAt" BETWEEN 1 AND 18446744073709551615
	),
	CONSTRAINT "mq_replay_head_receipt_ids_check" CHECK (
		"receiptId" ~ '^0x[0-9a-f]{64}$'
		AND "receiptId" <> '0x0000000000000000000000000000000000000000000000000000000000000000'
		AND "checkpointId" ~ '^0x[0-9a-f]{64}$'
		AND "checkpointId" <> '0x0000000000000000000000000000000000000000000000000000000000000000'
		AND "previousReceiptId" ~ '^0x[0-9a-f]{64}$'
		AND "previousCheckpointId" ~ '^0x[0-9a-f]{64}$'
	),
	CONSTRAINT "mq_replay_head_receipt_predecessor_check" CHECK (
		(
			"revision" = 1
			AND "previousReceiptId" = '0x0000000000000000000000000000000000000000000000000000000000000000'
			AND "previousCheckpointId" = '0x0000000000000000000000000000000000000000000000000000000000000000'
		)
		OR
		(
			"revision" > 1
			AND "previousReceiptId" <> '0x0000000000000000000000000000000000000000000000000000000000000000'
			AND "previousCheckpointId" <> '0x0000000000000000000000000000000000000000000000000000000000000000'
		)
	),
	CONSTRAINT "mq_replay_head_receipt_canonical_size_check" CHECK (
		octet_length("canonicalRequest") BETWEEN 1 AND 65536
		AND octet_length("canonicalReceipt") BETWEEN 1 AND 32768
		AND right("canonicalRequest", 1) = chr(10)
		AND right("canonicalReceipt", 1) = chr(10)
	)
);

CREATE INDEX "mq_replay_head_receipt_scope_revision_desc_idx"
	ON "market_quality_replay_head_receipts"("scopeId", "revision" DESC);

-- The application should receive EXECUTE on this function, not direct table
-- mutation privileges. Its login role must equal the immutable scope binding;
-- the database login and witness process therefore remain one trust domain.
-- Linearization relies on the scope-row lock together with the unique
-- (scopeId, revision) constraint and bounded SERIALIZABLE retry in the service,
-- rather than on the row lock alone.
CREATE FUNCTION append_market_quality_replay_head_receipt(
	p_scope_id UUID,
	p_expected_revision NUMERIC(20,0),
	p_expected_receipt_id TEXT,
	p_expected_checkpoint_id TEXT,
	p_receipt_id TEXT,
	p_revision NUMERIC(20,0),
	p_checkpoint_id TEXT,
	p_previous_receipt_id TEXT,
	p_previous_checkpoint_id TEXT,
	p_committed_at NUMERIC(20,0),
	p_canonical_request TEXT,
	p_canonical_receipt TEXT
) RETURNS TABLE ("insertedReceiptId" CHAR(66), "insertedRevision" NUMERIC(20,0))
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
	v_scope "public"."market_quality_replay_head_scopes"%ROWTYPE;
	v_current_revision NUMERIC(20,0);
	v_current_receipt_id CHAR(66);
	v_current_checkpoint_id CHAR(66);
	v_current_committed_at NUMERIC(20,0);
	v_request JSONB;
	v_receipt JSONB;
	v_zero CONSTANT TEXT := '0x0000000000000000000000000000000000000000000000000000000000000000';
BEGIN
	SELECT * INTO v_scope
	FROM "public"."market_quality_replay_head_scopes"
	WHERE "id" = p_scope_id
	FOR UPDATE;
	IF NOT FOUND THEN
		RAISE EXCEPTION 'replay-head scope is not configured' USING ERRCODE = 'P0002';
	END IF;
	IF SESSION_USER::TEXT IS DISTINCT FROM v_scope."runtimeRole" THEN
		RAISE EXCEPTION 'replay-head runtime role is not authorized for this scope'
			USING ERRCODE = '42501';
	END IF;

	SELECT "revision", "receiptId", "checkpointId", "committedAt"
	INTO v_current_revision, v_current_receipt_id, v_current_checkpoint_id, v_current_committed_at
	FROM "public"."market_quality_replay_head_receipts"
	WHERE "scopeId" = p_scope_id
	ORDER BY "revision" DESC
	LIMIT 1;

	IF v_current_revision IS NULL THEN
		IF p_expected_revision IS DISTINCT FROM 0
			OR p_expected_receipt_id IS DISTINCT FROM v_zero
			OR p_expected_checkpoint_id IS DISTINCT FROM v_zero THEN
			RAISE EXCEPTION 'replay-head bootstrap expectation does not match the empty scope' USING ERRCODE = 'P0001';
		END IF;
	ELSE
		IF p_expected_revision IS DISTINCT FROM v_current_revision
			OR p_expected_receipt_id IS DISTINCT FROM v_current_receipt_id::TEXT
			OR p_expected_checkpoint_id IS DISTINCT FROM v_current_checkpoint_id::TEXT THEN
			RAISE EXCEPTION 'replay-head expectation does not match the current tuple' USING ERRCODE = 'P0001';
		END IF;
	END IF;

	IF p_revision IS DISTINCT FROM p_expected_revision + 1
		OR p_previous_receipt_id IS DISTINCT FROM p_expected_receipt_id
		OR p_previous_checkpoint_id IS DISTINCT FROM p_expected_checkpoint_id THEN
		RAISE EXCEPTION 'replay-head candidate is not the exact successor' USING ERRCODE = '23514';
	END IF;
	-- Keep the database append bound aligned with authenticated recovery in the
	-- service (MARKET_QUALITY_REPLAY_HEAD_MAX_CHAIN_ENTRIES_V1).
	IF p_revision > 100000 THEN
		RAISE EXCEPTION 'replay-head authenticated recovery bound is exhausted' USING ERRCODE = '23514';
	END IF;
	IF v_current_committed_at IS NOT NULL AND p_committed_at < v_current_committed_at THEN
		RAISE EXCEPTION 'replay-head committedAt precedes the current receipt' USING ERRCODE = '23514';
	END IF;

	BEGIN
		v_request := p_canonical_request::JSONB;
		v_receipt := p_canonical_receipt::JSONB;
	EXCEPTION WHEN OTHERS THEN
		RAISE EXCEPTION 'replay-head canonical evidence is not valid JSON' USING ERRCODE = '22023';
	END;

	IF v_request->>'storeId' IS DISTINCT FROM v_scope."storeId"::TEXT
		OR v_request->>'environmentId' IS DISTINCT FROM v_scope."environmentId"::TEXT
		OR v_request->>'namespaceId' IS DISTINCT FROM v_scope."namespaceId"::TEXT
		OR v_request->>'ledgerId' IS DISTINCT FROM v_scope."ledgerId"::TEXT
		OR v_request->>'deploymentId' IS DISTINCT FROM v_scope."deploymentId"::TEXT
		OR v_request->'expected'->>'revision' IS DISTINCT FROM p_expected_revision::TEXT
		OR v_request->'expected'->>'receiptId' IS DISTINCT FROM p_expected_receipt_id
		OR v_request->'expected'->>'checkpointId' IS DISTINCT FROM p_expected_checkpoint_id
		OR v_request->'candidate'->>'checkpointId' IS DISTINCT FROM p_checkpoint_id
		OR v_receipt->>'receiptId' IS DISTINCT FROM p_receipt_id
		OR v_receipt->'message'->>'storeId' IS DISTINCT FROM v_scope."storeId"::TEXT
		OR v_receipt->'message'->>'environmentId' IS DISTINCT FROM v_scope."environmentId"::TEXT
		OR v_receipt->'message'->>'namespaceId' IS DISTINCT FROM v_scope."namespaceId"::TEXT
		OR v_receipt->'message'->>'ledgerId' IS DISTINCT FROM v_scope."ledgerId"::TEXT
		OR v_receipt->'message'->>'deploymentId' IS DISTINCT FROM v_scope."deploymentId"::TEXT
		OR v_receipt->'message'->>'revision' IS DISTINCT FROM p_revision::TEXT
		OR v_receipt->'message'->>'previousReceiptId' IS DISTINCT FROM p_previous_receipt_id
		OR v_receipt->'message'->>'previousCheckpointId' IS DISTINCT FROM p_previous_checkpoint_id
		OR v_receipt->'message'->>'checkpointId' IS DISTINCT FROM p_checkpoint_id
		OR v_receipt->'message'->>'committedAt' IS DISTINCT FROM p_committed_at::TEXT THEN
		RAISE EXCEPTION 'replay-head canonical evidence does not match its relational tuple' USING ERRCODE = '23514';
	END IF;

	RETURN QUERY
	INSERT INTO "public"."market_quality_replay_head_receipts" (
		"receiptId", "scopeId", "revision", "checkpointId",
		"previousReceiptId", "previousCheckpointId", "committedAt",
		"canonicalRequest", "canonicalReceipt"
	) VALUES (
		p_receipt_id, p_scope_id, p_revision, p_checkpoint_id,
		p_previous_receipt_id, p_previous_checkpoint_id, p_committed_at,
		p_canonical_request, p_canonical_receipt
	)
	RETURNING "receiptId", "revision";
END;
$$;

-- Defence in depth: neither configured trust identities nor retained evidence
-- may be rewritten or removed after insertion. The owner can only bypass this
-- by making an explicit schema change, which is an auditable control action.
CREATE FUNCTION reject_market_quality_replay_head_mutation() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
	RAISE EXCEPTION '% is immutable', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "mq_replay_head_scopes_reject_mutation"
	BEFORE UPDATE OR DELETE ON "market_quality_replay_head_scopes"
	FOR EACH ROW EXECUTE FUNCTION reject_market_quality_replay_head_mutation();

CREATE TRIGGER "mq_replay_head_receipts_reject_mutation"
	BEFORE UPDATE OR DELETE ON "market_quality_replay_head_receipts"
	FOR EACH ROW EXECUTE FUNCTION reject_market_quality_replay_head_mutation();

REVOKE ALL ON TABLE "market_quality_replay_head_scopes" FROM PUBLIC;
REVOKE ALL ON TABLE "market_quality_replay_head_receipts" FROM PUBLIC;
REVOKE ALL ON FUNCTION reject_market_quality_replay_head_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION append_market_quality_replay_head_receipt(
	UUID, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT
) FROM PUBLIC;
