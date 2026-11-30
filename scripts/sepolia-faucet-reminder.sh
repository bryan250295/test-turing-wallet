#!/bin/bash

set -u

FAUCET_URL="https://cloud.google.com/application/web3/faucet/ethereum/sepolia"
WALLET_ADDRESS="0x8221fae04189F1f2f50268495ED95d1a9b220432"
CLAIM_INTERVAL_SECONDS="${SEPOLIA_FAUCET_INTERVAL_SECONDS:-86400}"
STATE_DIRECTORY="${SEPOLIA_FAUCET_STATE_DIRECTORY:-${HOME}/Library/Application Support/LearningMaterials}"
STATE_FILE="${STATE_DIRECTORY}/sepolia-faucet-reminder.last-opened"
LOCK_DIRECTORY="${STATE_DIRECTORY}/sepolia-faucet-reminder.lock"

if ! [[ "${CLAIM_INTERVAL_SECONDS}" =~ ^[1-9][0-9]*$ ]]; then
	logger -t learning-materials-sepolia-faucet "Invalid SEPOLIA_FAUCET_INTERVAL_SECONDS; reminder skipped."
	exit 0
fi

mkdir -p "${STATE_DIRECTORY}"
if ! mkdir "${LOCK_DIRECTORY}" 2>/dev/null; then
	exit 0
fi
trap 'rmdir "${LOCK_DIRECTORY}" 2>/dev/null || true' EXIT

NOW_SECONDS="$(date +%s)"
LAST_OPENED_SECONDS=0
if [[ -f "${STATE_FILE}" ]]; then
	read -r LAST_OPENED_SECONDS < "${STATE_FILE}" || LAST_OPENED_SECONDS=0
	if ! [[ "${LAST_OPENED_SECONDS}" =~ ^[0-9]+$ ]]; then
		LAST_OPENED_SECONDS=0
	fi
fi

ELAPSED_SECONDS=$((NOW_SECONDS - LAST_OPENED_SECONDS))
if (( ELAPSED_SECONDS >= 0 && ELAPSED_SECONDS < CLAIM_INTERVAL_SECONDS )); then
	exit 0
fi

# navigator.onLine is not sufficient here. Only notify after the actual Faucet
# endpoint responds, then let launchd try again later if the connection is down.
if [[ "${SEPOLIA_FAUCET_SKIP_CONNECTIVITY_CHECK:-0}" != "1" ]] && \
	! /usr/bin/curl --fail --silent --head --max-time 10 --output /dev/null "${FAUCET_URL}"; then
	logger -t learning-materials-sepolia-faucet "Google Sepolia Faucet is not reachable; waiting for the next bounded check."
	exit 0
fi

if [[ "${SEPOLIA_FAUCET_DRY_RUN:-0}" == "1" ]]; then
	printf 'Due: %s\nAddress: %s\n' "${FAUCET_URL}" "${WALLET_ADDRESS}"
	exit 0
fi

if ! printf '%s' "${WALLET_ADDRESS}" | /usr/bin/pbcopy; then
	logger -t learning-materials-sepolia-faucet "Could not copy the wallet address; reminder timestamp was not advanced."
	exit 0
fi
if ! /usr/bin/open "${FAUCET_URL}"; then
	logger -t learning-materials-sepolia-faucet "Could not open Google Sepolia Faucet; reminder timestamp was not advanced."
	exit 0
fi

# Opening the page is the visible notification. Play a short system sound without
# invoking Script Editor or displaying another application window.
/usr/bin/afplay /System/Library/Sounds/Glass.aiff >/dev/null 2>&1 &

TEMP_STATE_FILE="${STATE_FILE}.tmp.$$"
printf '%s\n' "${NOW_SECONDS}" > "${TEMP_STATE_FILE}"
chmod 600 "${TEMP_STATE_FILE}"
mv -f "${TEMP_STATE_FILE}" "${STATE_FILE}"
logger -t learning-materials-sepolia-faucet "Opened Google Sepolia Faucet and copied the configured wallet address."

