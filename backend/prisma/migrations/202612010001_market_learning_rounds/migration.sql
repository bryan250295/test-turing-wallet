-- One immutable learning observation per UTC minute. These rows are unsigned
-- evidence for calibration and replay; they are not lending-safe Oracle data.
CREATE TABLE "market_learning_rounds" (
	"roundId" BIGSERIAL NOT NULL,
	"pair" VARCHAR(16) NOT NULL,
	"bucketStart" TIMESTAMPTZ(3) NOT NULL,
	"generatedAt" TIMESTAMPTZ(3) NOT NULL,
	"recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
	"schemaVersion" VARCHAR(32) NOT NULL,
	"formulaVersion" VARCHAR(64) NOT NULL,
	"qualityPolicyVersion" VARCHAR(64) NOT NULL,
	"strictStatus" VARCHAR(16) NOT NULL,
	"strictTbcUsdt" DECIMAL(30,12),
	"strictTbcUsd" DECIMAL(30,12),
	"indicativeTbcUsdt" DECIMAL(30,12),
	"indicativeTbcUsd" DECIMAL(30,12),
	"coverageWeight" DECIMAL(6,5) NOT NULL,
	"sourceCount" SMALLINT NOT NULL,
	"acceptedSourceCount" SMALLINT NOT NULL,
	"snapshot" JSONB NOT NULL,
	CONSTRAINT "market_learning_rounds_pkey" PRIMARY KEY ("roundId"),
	CONSTRAINT "market_learning_rounds_pair_check" CHECK ("pair" = 'TBC/USD'),
	CONSTRAINT "market_learning_rounds_schema_check" CHECK ("schemaVersion" = 'learning-round-v1'),
	CONSTRAINT "market_learning_rounds_bucket_check" CHECK (
		date_trunc('minute', "bucketStart") = "bucketStart"
		AND "generatedAt" >= "bucketStart"
		AND "generatedAt" < "bucketStart" + INTERVAL '1 minute'
	),
	CONSTRAINT "market_learning_rounds_status_check" CHECK (
		("strictStatus" = 'available'
			AND "strictTbcUsdt" IS NOT NULL AND "strictTbcUsdt" > 0
			AND "strictTbcUsd" IS NOT NULL AND "strictTbcUsd" > 0)
		OR
		("strictStatus" = 'suspended' AND "strictTbcUsdt" IS NULL AND "strictTbcUsd" IS NULL)
	),
	CONSTRAINT "market_learning_rounds_indicative_check" CHECK (
		("indicativeTbcUsdt" IS NULL OR "indicativeTbcUsdt" > 0)
		AND ("indicativeTbcUsd" IS NULL OR "indicativeTbcUsd" > 0)
		AND ("indicativeTbcUsd" IS NULL OR "indicativeTbcUsdt" IS NOT NULL)
		AND (("coverageWeight" = 0 AND "indicativeTbcUsdt" IS NULL)
			OR ("coverageWeight" > 0 AND "indicativeTbcUsdt" IS NOT NULL AND "indicativeTbcUsdt" > 0))
	),
	CONSTRAINT "market_learning_rounds_counts_check" CHECK (
		"coverageWeight" BETWEEN 0 AND 1
		AND "sourceCount" > 0
		AND "acceptedSourceCount" BETWEEN 0 AND "sourceCount"
		AND ("strictStatus" <> 'available'
			OR ("coverageWeight" = 1 AND "acceptedSourceCount" = "sourceCount"))
	)
);

CREATE UNIQUE INDEX "market_learning_rounds_pair_bucketStart_key"
	ON "market_learning_rounds"("pair", "bucketStart");
CREATE INDEX "market_learning_rounds_pair_roundId_idx"
	ON "market_learning_rounds"("pair", "roundId" DESC);

-- Defence in depth: even the migration owner cannot accidentally rewrite a
-- frozen observation without deliberately removing this trigger first.
CREATE FUNCTION reject_market_learning_round_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION 'market learning rounds are append-only';
END;
$$;

CREATE TRIGGER "market_learning_rounds_reject_update"
	BEFORE UPDATE ON "market_learning_rounds"
	FOR EACH ROW EXECUTE FUNCTION reject_market_learning_round_update();

-- Retention is fixed in database code so the runtime role cannot submit an
-- arbitrary DELETE cutoff. The recorder invokes this at most once per day.
CREATE FUNCTION prune_market_learning_rounds() RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
	removed integer;
BEGIN
	DELETE FROM public.market_learning_rounds
	WHERE "bucketStart" < date_trunc('minute', clock_timestamp() - INTERVAL '30 days');
	GET DIAGNOSTICS removed = ROW_COUNT;
	RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION prune_market_learning_rounds() FROM PUBLIC;
