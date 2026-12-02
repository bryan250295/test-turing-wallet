#!/usr/bin/env python3
"""Independent stdlib verifier for the Quality Gate v2 golden vectors.

This intentionally does not import or execute the TypeScript implementation.
It independently reproduces the fixed-point arithmetic and complete five-feed
assessment policy so the language-neutral vectors exercise both primitives and
end-to-end acceptance decisions.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any


DECIMALS = 12
SCALE = 10**DECIMALS
BPS_SCALE = 10_000
FIXED_12 = re.compile(r"^(?:0|[1-9][0-9]*)\.[0-9]{12}$")
VECTORS = Path(__file__).resolve().parents[1] / "src/market/market-quality-v2.golden.json"

POLICY_VERSION = "learning-fixed-point-v2"
MAX_SOURCE_AGE_MS = 90_000
MAX_FUTURE_SKEW_MS = 10_000
MAX_RECEIPT_LAG_MS = 30_000
MAX_OBSERVATION_SKEW_MS = 30_000
MAX_TBC_SPREAD_BPS = 100
MAX_CONVERSION_SPREAD_BPS = 50
MAX_TBC_DEVIATION_BPS = 300
MAX_STABLECOIN_PEG_DEVIATION_BPS = 300

SOURCE_SPECS = (
    ("hyperliquid-tbc-usdc", "tbc-market"),
    ("lbank-tbc-usdt", "tbc-market"),
    ("mexc-tbc-usdt", "tbc-market"),
    ("kraken-usdc-usdt", "conversion"),
    ("kraken-usdt-usd", "conversion"),
)
SOURCE_KEYS = tuple(key for key, _role in SOURCE_SPECS)
SOURCE_ROLES = dict(SOURCE_SPECS)
REJECTION_ORDER = (
    "unavailable",
    "stale-source",
    "future-timestamp",
    "receipt-lag",
    "observation-skew",
    "wide-spread",
    "tbc-deviation",
    "stablecoin-depeg",
)


def parse_fixed_12(value: str) -> int:
    if len(value) > 96 or FIXED_12.fullmatch(value) is None:
        raise ValueError(f"non-canonical fixed-12 value: {value!r}")
    whole, fraction = value.split(".")
    return int(whole) * SCALE + int(fraction)


def format_fixed_12(units: int) -> str:
    if units < 0:
        raise ValueError("fixed-point units must be non-negative")
    whole, fraction = divmod(units, SCALE)
    return f"{whole}.{fraction:012d}"


def round_half_up(numerator: int, denominator: int) -> int:
    if numerator < 0 or denominator <= 0:
        raise ValueError("invalid unsigned rounding operands")
    return (numerator + denominator // 2) // denominator


def midpoint(bid: int, ask: int) -> int:
    if bid <= 0 or ask <= 0 or ask < bid:
        raise ValueError("invalid or crossed quote")
    return round_half_up(bid + ask, 2)


def basis_points(distance: int, reference: int, limit_bps: int) -> tuple[str, bool]:
    if distance < 0 or reference <= 0 or limit_bps < 0:
        raise ValueError("invalid basis-point operands")
    numerator = distance * BPS_SCALE
    display_units = round_half_up(numerator * SCALE, reference)
    return format_fixed_12(display_units), numerator > limit_bps * reference


def ordered_rejections(rejections: set[str]) -> list[str]:
    unknown = rejections.difference(REJECTION_ORDER)
    if unknown:
        raise AssertionError(f"unknown rejection codes: {sorted(unknown)!r}")
    return [code for code in REJECTION_ORDER if code in rejections]


def _parse_candidate(candidate: dict[str, Any]) -> dict[str, Any]:
    key = candidate.get("key")
    if key not in SOURCE_ROLES:
        raise ValueError(f"unknown source key: {key!r}")
    status = candidate.get("status")
    values = (
        candidate.get("bid"),
        candidate.get("ask"),
        candidate.get("observedAtMs"),
        candidate.get("receivedAtMs"),
    )
    if status == "unavailable":
        if any(value is not None for value in values):
            raise ValueError(f"unavailable source {key} carries quote or timestamp data")
        return {
            **candidate,
            "bidUnits": None,
            "askUnits": None,
            "midpointUnits": None,
            "observedAtMsInt": None,
            "receivedAtMsInt": None,
        }
    if status != "available":
        raise ValueError(f"source {key} has invalid status: {status!r}")
    if any(value is None for value in values):
        raise ValueError(f"available source {key} is incomplete")

    bid_units = parse_fixed_12(candidate["bid"])
    ask_units = parse_fixed_12(candidate["ask"])
    observed_at_ms = int(candidate["observedAtMs"])
    received_at_ms = int(candidate["receivedAtMs"])
    if observed_at_ms < 0 or received_at_ms < 0:
        raise ValueError(f"source {key} has a negative timestamp")
    return {
        **candidate,
        "bidUnits": bid_units,
        "askUnits": ask_units,
        "midpointUnits": midpoint(bid_units, ask_units),
        "observedAtMsInt": observed_at_ms,
        "receivedAtMsInt": received_at_ms,
    }


def assess_market_quality(candidates: list[dict[str, Any]], now_ms: int) -> list[dict[str, Any]]:
    """Independently apply the complete Quality Gate v2 policy."""
    if now_ms < 0:
        raise ValueError("nowMs must be non-negative")
    if len(candidates) != len(SOURCE_KEYS):
        raise ValueError("assessment requires the complete market source catalog")
    input_by_key: dict[str, dict[str, Any]] = {}
    for candidate in candidates:
        key = candidate.get("key")
        if key not in SOURCE_ROLES:
            raise ValueError(f"unknown source key: {key!r}")
        if key in input_by_key:
            raise ValueError(f"duplicate source key: {key}")
        input_by_key[key] = candidate
    missing = [key for key in SOURCE_KEYS if key not in input_by_key]
    if missing:
        raise ValueError(f"missing source keys: {missing!r}")

    parsed = [_parse_candidate(input_by_key[key]) for key in SOURCE_KEYS]
    by_key = {candidate["key"]: candidate for candidate in parsed}
    quality_by_key: dict[str, dict[str, Any]] = {}

    for candidate in parsed:
        key = candidate["key"]
        available = candidate["status"] == "available"
        rejections: set[str] = set()
        source_age: int | None = None
        receipt_lag: int | None = None
        spread_value: str | None = None
        stablecoin_peg_deviation: str | None = None

        if not available:
            rejections.add("unavailable")
        else:
            observed_at_ms = candidate["observedAtMsInt"]
            received_at_ms = candidate["receivedAtMsInt"]
            oldest_timestamp = min(observed_at_ms, received_at_ms)
            source_age = max(0, now_ms - oldest_timestamp)
            receipt_lag = received_at_ms - observed_at_ms
            spread_limit = (
                MAX_CONVERSION_SPREAD_BPS
                if SOURCE_ROLES[key] == "conversion"
                else MAX_TBC_SPREAD_BPS
            )
            spread_value, spread_exceeds = basis_points(
                candidate["askUnits"] - candidate["bidUnits"],
                candidate["midpointUnits"],
                spread_limit,
            )

            if source_age > MAX_SOURCE_AGE_MS:
                rejections.add("stale-source")
            if (
                observed_at_ms > now_ms + MAX_FUTURE_SKEW_MS
                or received_at_ms > now_ms + MAX_FUTURE_SKEW_MS
            ):
                rejections.add("future-timestamp")
            if receipt_lag < -MAX_FUTURE_SKEW_MS or receipt_lag > MAX_RECEIPT_LAG_MS:
                rejections.add("receipt-lag")
            if spread_exceeds:
                rejections.add("wide-spread")

            if SOURCE_ROLES[key] == "conversion":
                stablecoin_peg_deviation, peg_exceeds = basis_points(
                    abs(candidate["midpointUnits"] - SCALE),
                    SCALE,
                    MAX_STABLECOIN_PEG_DEVIATION_BPS,
                )
                if peg_exceeds:
                    rejections.add("stablecoin-depeg")

        quality_by_key[key] = {
            "key": key,
            "midpoint": (
                format_fixed_12(candidate["midpointUnits"])
                if candidate["midpointUnits"] is not None
                else None
            ),
            "spreadBps": spread_value,
            "sourceAgeMs": str(source_age) if source_age is not None else None,
            "receiptLagMs": str(receipt_lag) if receipt_lag is not None else None,
            "observationSkewMs": None,
            "deviationFromMedianBps": None,
            "stablecoinPegDeviationBps": stablecoin_peg_deviation,
            "rejections": rejections,
        }

    time_eligible = [
        candidate
        for candidate in parsed
        if candidate["status"] == "available"
        and SOURCE_ROLES[candidate["key"]] == "tbc-market"
        and not quality_by_key[candidate["key"]]["rejections"]
    ]
    if time_eligible:
        newest_observation = max(candidate["observedAtMsInt"] for candidate in time_eligible)
        for candidate in time_eligible:
            skew = newest_observation - candidate["observedAtMsInt"]
            quality = quality_by_key[candidate["key"]]
            quality["observationSkewMs"] = str(skew)
            if skew > MAX_OBSERVATION_SKEW_MS:
                quality["rejections"].add("observation-skew")

    def preliminarily_accepted(key: str) -> bool:
        return by_key[key]["status"] == "available" and not quality_by_key[key]["rejections"]

    normalized_tbc_numerators: dict[str, int] = {}
    if preliminarily_accepted("hyperliquid-tbc-usdc") and preliminarily_accepted("kraken-usdc-usdt"):
        normalized_tbc_numerators["hyperliquid-tbc-usdc"] = (
            by_key["hyperliquid-tbc-usdc"]["midpointUnits"]
            * by_key["kraken-usdc-usdt"]["midpointUnits"]
        )
    for key in ("lbank-tbc-usdt", "mexc-tbc-usdt"):
        if preliminarily_accepted(key):
            normalized_tbc_numerators[key] = by_key[key]["midpointUnits"] * SCALE

    if len(normalized_tbc_numerators) == 3:
        median_numerator = sorted(normalized_tbc_numerators.values())[1]
        for key, price_numerator in normalized_tbc_numerators.items():
            deviation, deviation_exceeds = basis_points(
                abs(price_numerator - median_numerator),
                median_numerator,
                MAX_TBC_DEVIATION_BPS,
            )
            quality_by_key[key]["deviationFromMedianBps"] = deviation
            if deviation_exceeds:
                quality_by_key[key]["rejections"].add("tbc-deviation")

    sources: list[dict[str, Any]] = []
    for key in SOURCE_KEYS:
        quality = quality_by_key[key]
        rejection_codes = ordered_rejections(quality.pop("rejections"))
        sources.append(
            {
                **quality,
                "accepted": by_key[key]["status"] == "available" and not rejection_codes,
                "rejectionCodes": rejection_codes,
            }
        )
    return sources


def verify_assessment_vectors(payload: dict[str, Any]) -> int:
    base = payload["assessmentBase"]
    now_ms = int(base["nowMs"])
    checked = 0
    for vector in payload["assessmentVectors"]:
        overrides_by_key = vector["overridesByKey"]
        candidates = [
            {**candidate, **overrides_by_key.get(candidate["key"], {})}
            for candidate in base["candidates"]
        ]
        sources = assess_market_quality(candidates, now_ms)
        accepted_keys = [source["key"] for source in sources if source["accepted"]]
        if accepted_keys != vector["expectedAcceptedKeys"]:
            raise AssertionError(
                f"{vector['id']}: accepted keys mismatch: {accepted_keys!r}"
            )

        expected_rejections = vector["expectedRejectionCodesByKey"]
        for source in sources:
            expected = expected_rejections.get(source["key"], [])
            if source["rejectionCodes"] != expected:
                raise AssertionError(
                    f"{vector['id']} {source['key']}: rejection codes mismatch: "
                    f"{source['rejectionCodes']!r}"
                )

        source_by_key = {source["key"]: source for source in sources}
        for key, expected_metrics in vector["expectedMetricsByKey"].items():
            for metric, expected in expected_metrics.items():
                actual = source_by_key[key].get(metric)
                if actual != expected:
                    raise AssertionError(
                        f"{vector['id']} {key} {metric}: expected {expected!r}, got {actual!r}"
                    )
        checked += 1
    return checked


def verify() -> tuple[int, int]:
    payload = json.loads(VECTORS.read_text(encoding="utf-8"))
    if payload["schemaVersion"] != "market-quality-v2-golden-v1":
        raise AssertionError("unexpected golden-vector schema")
    if payload["policyVersion"] != POLICY_VERSION:
        raise AssertionError("unexpected quality-policy version")
    if payload["priceDecimals"] != DECIMALS:
        raise AssertionError("unexpected decimal scale")
    if payload["rounding"] != "round-half-up-for-display-only":
        raise AssertionError("unexpected rounding policy")
    if payload["thresholdRule"] != "distance*10000 > limitBps*reference":
        raise AssertionError("unexpected threshold rule")

    primitive_checked = 0
    for vector in payload["quoteVectors"]:
        bid = parse_fixed_12(vector["bid"])
        ask = parse_fixed_12(vector["ask"])
        derived_midpoint = midpoint(bid, ask)
        if format_fixed_12(derived_midpoint) != vector["expectedMidpoint"]:
            raise AssertionError(f"{vector['id']}: midpoint mismatch")
        value, exceeds = basis_points(ask - bid, derived_midpoint, int(vector["limitBps"]))
        if value != vector["expectedBps"] or exceeds != vector["expectedExceeds"]:
            raise AssertionError(f"{vector['id']}: basis-point result mismatch")
        primitive_checked += 1

    for vector in payload["ratioVectors"]:
        value, exceeds = basis_points(
            int(vector["distanceUnits"]),
            int(vector["referenceUnits"]),
            int(vector["limitBps"]),
        )
        if value != vector["expectedBps"] or exceeds != vector["expectedExceeds"]:
            raise AssertionError(f"{vector['id']}: ratio result mismatch")
        primitive_checked += 1

    assessment_checked = verify_assessment_vectors(payload)
    return primitive_checked, assessment_checked


if __name__ == "__main__":
    primitive_total, assessment_total = verify()
    print(
        f"Verified {primitive_total} primitive vectors and {assessment_total} full assessment vectors "
        f"({primitive_total + assessment_total} total) with independent Python integer arithmetic."
    )
