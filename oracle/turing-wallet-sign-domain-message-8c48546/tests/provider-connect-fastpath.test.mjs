import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const providerPath = new URL("../content-scripts/provider.js", import.meta.url);
const providerSource = readFileSync(providerPath, "utf8");

// Compile the complete bundle to catch syntax damage without executing browser APIs.
new Function(providerSource);

const propertyMarker = "connect:";
const startMarker = "connect:async e=>";
const endMarker = ",decrypt:";
const start = providerSource.indexOf(startMarker);
const end = providerSource.indexOf(endMarker, start);

assert.notEqual(start, -1, "provider connect implementation is missing");
assert.notEqual(end, -1, "provider connect implementation terminator is missing");
assert.equal(
  providerSource.indexOf(startMarker, start + startMarker.length),
  -1,
  "provider must expose exactly one authorized-connect fast-path",
);

const connectSource = providerSource.slice(start + propertyMarker.length, end);

function createHarness(responses) {
  const actions = [];
  const paramsByAction = new Map();
  const queues = new Map(
    Object.entries(responses).map(([action, values]) => [
      action,
      Array.isArray(values) ? [...values] : [values],
    ]),
  );

  const n = (action) => async (params) => {
    actions.push(action);
    paramsByAction.set(action, params);
    const queue = queues.get(action) ?? [];
    return queue.shift();
  };

  return {
    actions,
    connect: new Function("n", `return (${connectSource});`)(n),
    paramsByAction,
    signMessage: n("signMessage"),
  };
}

test("authorized origin skips redundant connect approval before signing", async () => {
  const address = { tbcAddress: "test-address" };
  const harness = createHarness({
    getAddress: address,
    isConnected: true,
    signMessage: { sig: "test-signature" },
  });

  assert.deepEqual(await harness.connect({ appName: "Faucet" }), address);
  await harness.signMessage({ message: "challenge" });

  assert.deepEqual(harness.actions, ["isConnected", "getAddress", "signMessage"]);
  assert.equal(harness.actions.includes("connect"), false);
});

test("unauthorized origin keeps the original connect approval path", async () => {
  const connected = { tbcAddress: "new-address" };
  const harness = createHarness({ connect: connected, isConnected: false });
  const params = { appName: "New dApp" };

  assert.deepEqual(await harness.connect(params), connected);
  assert.deepEqual(harness.actions, ["isConnected", "connect"]);
  assert.deepEqual(harness.paramsByAction.get("connect"), params);
});

test("isConnected errors do not bypass the original approval path", async () => {
  const connected = { tbcAddress: "fallback-address" };
  const harness = createHarness({
    connect: connected,
    isConnected: { error: "bridge unavailable" },
  });

  assert.deepEqual(await harness.connect({}), connected);
  assert.deepEqual(harness.actions, ["isConnected", "connect"]);
});

test("authorized origin with no usable address falls back to connect", async () => {
  const connected = { tbcAddress: "recovered-address" };
  const harness = createHarness({
    connect: connected,
    getAddress: { error: "wallet locked" },
    isConnected: true,
  });

  assert.deepEqual(await harness.connect({}), connected);
  assert.deepEqual(harness.actions, ["isConnected", "getAddress", "connect"]);
});
