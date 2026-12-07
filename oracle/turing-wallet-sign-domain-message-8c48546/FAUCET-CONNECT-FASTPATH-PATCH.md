# Faucet authorized-connect fast-path

## Problem

Wallet 3.2.2 opened a new `connectRequest` even when the requesting origin was
already in the wallet whitelist. The approval page automatically accepted that
request, returned the address to the dApp, and only cleared the wallet's global
pending-approval state afterwards. A Faucet that called `signMessage()`
immediately after `connect()` could therefore receive `Another wallet request is
pending` before the signing request was created.

The brief `Connect Request` display was the wallet's authorized auto-approval
screen. It was not a user rejection.

## Patch

The MAIN-world provider now treats `connect()` as idempotent for an origin that
the wallet itself reports as connected:

1. Call the existing background-backed `isConnected()` method.
2. Only when the result is the exact boolean `true`, call `getAddress()` and
   return the same address-object shape as a successful approved connection.
3. If the origin is not authorized, the check fails, or no usable address is
   available, use the original `connect()` approval path.

This avoids creating global approval state for a valid existing authorization.
It does not add an origin to the whitelist, expose a new API, or bypass the
separate `signMessage` approval.

## Automated regression test

Run from the repository root:

```bash
node --test oracle/turing-wallet-sign-domain-message-8c48546/tests/provider-connect-fastpath.test.mjs
```

The test compiles the real provider bundle and exercises its extracted
`connect()` implementation. It verifies the authorized, unauthorized,
bridge-error, and missing-address paths.

## Reload and live verification

Because Chrome keeps the old content script in already-open tabs:

1. Open `chrome://extensions` and click **Reload** on the unpacked Turing Wallet
   3.2.2 extension.
2. Close and reopen the Wallet side panel.
3. Hard-refresh the Faucet tab.
4. Click **Connect with a testnet wallet**.

For an already-authorized Faucet origin, no new `Connect Request` should flash.
The next wallet approval should be `Sign Message Request`. After approving it,
the Faucet should complete its session-login request.

The patch is a narrow compatibility fix for already-authorized origins. A new
origin still uses the original approval lifecycle; a future source-level Wallet
release should clear or avoid its background pending state before returning any
approved connection response.
