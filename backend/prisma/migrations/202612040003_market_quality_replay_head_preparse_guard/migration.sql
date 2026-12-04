-- Reject oversized canonical evidence before taking the scope lock or asking
-- PostgreSQL to materialize JSONB. The HTTP/service layer already enforces the
-- same protocol limits, but the restricted runtime credential can invoke this
-- SECURITY DEFINER function directly and therefore needs a database boundary.
--
-- This limits JSON parsing amplification. PostgreSQL must still receive the
-- TEXT parameters, so connection, statement-timeout and rate controls remain
-- part of the deployment boundary.

CREATE OR REPLACE FUNCTION append_market_quality_replay_head_receipt(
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
	IF p_canonical_request IS NULL
		OR octet_length(p_canonical_request) NOT BETWEEN 1 AND 65536
		OR p_canonical_receipt IS NULL
		OR octet_length(p_canonical_receipt) NOT BETWEEN 1 AND 32768 THEN
		RAISE EXCEPTION 'replay-head canonical evidence exceeds the protocol size limit'
			USING ERRCODE = '22023';
	END IF;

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

REVOKE ALL ON FUNCTION append_market_quality_replay_head_receipt(
	UUID, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT
) FROM PUBLIC;
