# Sepolia Faucet address prefill

This local Chrome extension fills the Google Sepolia Faucet wallet-address field when the LearningMaterials reminder opens it. It never clicks the claim button.

## One-time Chrome setup

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder:
   `/Applications/XAMPP/xamppfiles/htdocs/LearningMaterials/browser-extensions/sepolia-faucet-prefill`

The reminder reads `METAMASK_TESTER_ADDRESS` from the project `.env` file. Reload this extension from `chrome://extensions` after changing its source files; changing only the address in `.env` does not require an extension reload.
