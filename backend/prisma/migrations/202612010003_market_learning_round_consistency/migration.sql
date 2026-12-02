-- A strict quote is the complete 100%-coverage composite. Keep the public
-- strict/indicative equality invariant enforceable below the TypeScript layer
-- so an immutable row cannot later become unparsable by the history UI.
ALTER TABLE "market_learning_rounds"
	ADD CONSTRAINT "market_learning_rounds_available_consistency_check" CHECK (
		"strictStatus" <> 'available'
		OR (
			"indicativeTbcUsdt" = "strictTbcUsdt"
			AND "indicativeTbcUsd" = "strictTbcUsd"
		)
	),
	ADD CONSTRAINT "market_learning_rounds_v1_source_catalog_check" CHECK (
		"sourceCount" = 5
		AND jsonb_typeof("snapshot"->'sources') = 'array'
		AND jsonb_array_length("snapshot"->'sources') = 5
		AND "snapshot" @> '{"sources":[{"key":"hyperliquid-tbc-usdc"},{"key":"lbank-tbc-usdt"},{"key":"mexc-tbc-usdt"},{"key":"kraken-usdc-usdt"},{"key":"kraken-usdt-usd"}]}'::jsonb
	),
	ADD CONSTRAINT "market_learning_rounds_capture_clock_check" CHECK (
		"bucketStart" >= "recordedAt" - INTERVAL '5 minutes'
		AND "bucketStart" <= "recordedAt" + INTERVAL '1 minute'
	);

-- Retention follows the database-owned recording time, not a timestamp supplied
-- by the recorder process. A clock-skewed runtime therefore cannot make a row
-- evade the fixed 30-day bound.
CREATE OR REPLACE FUNCTION prune_market_learning_rounds() RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
	removed integer;
BEGIN
	DELETE FROM public.market_learning_rounds
	WHERE "recordedAt" < date_trunc('minute', clock_timestamp() - INTERVAL '30 days');
	GET DIAGNOSTICS removed = ROW_COUNT;
	RETURN removed;
END;
$$;
