-- The runtime role has no direct INSERT privilege. This narrow append function
-- fixes identity/version metadata inside database-owned code and lets the
-- unique pair+bucket constraint provide first-write-wins semantics.
CREATE FUNCTION insert_market_learning_round(
	p_bucket_start timestamptz,
	p_generated_at timestamptz,
	p_strict_status text,
	p_strict_tbc_usdt numeric,
	p_strict_tbc_usd numeric,
	p_indicative_tbc_usdt numeric,
	p_indicative_tbc_usd numeric,
	p_coverage_weight numeric,
	p_source_count smallint,
	p_accepted_source_count smallint,
	p_snapshot jsonb
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
	inserted_rows integer;
BEGIN
	INSERT INTO public.market_learning_rounds (
		"pair", "bucketStart", "generatedAt", "schemaVersion",
		"formulaVersion", "qualityPolicyVersion", "strictStatus",
		"strictTbcUsdt", "strictTbcUsd", "indicativeTbcUsdt",
		"indicativeTbcUsd", "coverageWeight", "sourceCount",
		"acceptedSourceCount", "snapshot"
	) VALUES (
		'TBC/USD', p_bucket_start, p_generated_at, 'learning-round-v1',
		'weighted-midpoint-50-40-10-v1', 'learning-v1', p_strict_status,
		p_strict_tbc_usdt, p_strict_tbc_usd, p_indicative_tbc_usdt,
		p_indicative_tbc_usd, p_coverage_weight, p_source_count,
		p_accepted_source_count, p_snapshot
	)
	ON CONFLICT ("pair", "bucketStart") DO NOTHING;
	GET DIAGNOSTICS inserted_rows = ROW_COUNT;
	RETURN inserted_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION insert_market_learning_round(
	timestamptz, timestamptz, text, numeric, numeric, numeric, numeric,
	numeric, smallint, smallint, jsonb
) FROM PUBLIC;
