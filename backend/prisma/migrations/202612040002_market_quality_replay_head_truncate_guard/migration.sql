-- Complete the append-only mutation guard for table owners. Runtime roles do
-- not receive TRUNCATE, but these statement triggers also force an explicit,
-- auditable schema-control action before an owner can remove retained evidence.

CREATE TRIGGER "mq_replay_head_scopes_reject_truncate"
	BEFORE TRUNCATE ON "market_quality_replay_head_scopes"
	FOR EACH STATEMENT EXECUTE FUNCTION reject_market_quality_replay_head_mutation();

CREATE TRIGGER "mq_replay_head_receipts_reject_truncate"
	BEFORE TRUNCATE ON "market_quality_replay_head_receipts"
	FOR EACH STATEMENT EXECUTE FUNCTION reject_market_quality_replay_head_mutation();
