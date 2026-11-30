# Session unlock behaviour

This unpacked extension has been patched so that disabling **Auto Lock** keeps
the wallet unlocked while the same Chrome browser session is still running.

## Expected behaviour

- Closing and reopening the wallet popup or side panel does not request the
  password again when Auto Lock is disabled.
- Restarting Chrome, reloading/updating the extension, pressing Lock, or
  logging out still requires the password again.
- Enabling Auto Lock clears the session-unlocked marker.

## Security boundary

Only a boolean session marker is stored in `chrome.storage.session`. The
password, mnemonic, private keys, and decrypted wallet material are not stored
by this patch. Chrome clears the session marker when the extension/browser
session ends.

## Test after editing

1. Open `chrome://extensions` and reload Turing Wallet.
2. Unlock once and ensure Auto Lock is disabled.
3. Close and reopen the wallet side panel: it should remain unlocked.
4. Fully quit and reopen Chrome: the wallet should request the password again.
