-- Freeze the cursor and version metadata that define the public learning-round
-- contract. Kept as a follow-up migration so already-applied v1 migrations are
-- never rewritten in place.
ALTER TABLE "market_learning_rounds"
	ADD CONSTRAINT "market_learning_rounds_round_id_check" CHECK ("roundId" > 0),
	ADD CONSTRAINT "market_learning_rounds_formula_check" CHECK ("formulaVersion" = 'weighted-midpoint-50-40-10-v1'),
	ADD CONSTRAINT "market_learning_rounds_quality_policy_check" CHECK ("qualityPolicyVersion" = 'learning-v1');
