# OZLOVILKA Android Host Agent

This small Node.js agent registers one pre-provisioned Android instance and reports whether its ADB target is online.

## What it does
- Registers `ANDROID_INSTANCE_ID` under `ANDROID_HOST_ID`.
- Checks the configured ADB serial with `adb get-state`.
- Sends a heartbeat to the OZLOVILKA backend every 30 seconds.
- Reports only `ready` or `offline`.

## What it deliberately does not do
- It does not install or launch Ozon Job.
- It does not collect phone numbers, SMS codes, passwords, cookies, or app session data.
- It does not inspect app screens or automate booking.
- It does not bypass app protections or platform restrictions.

## Requirements
- Linux host with Node.js 20+.
- Android SDK Platform Tools (`adb`) installed.
- A pre-provisioned Android emulator/device with a stable ADB serial.
- A deployed OZLOVILKA backend reachable over HTTPS.
- A strong `ANDROID_MANAGER_TOKEN` configured on both backend and host.

## Setup
1. Copy `.env.example` to `.env` and fill the values on the host.
2. Run `npm install`.
3. Run `npm start`.
4. Check backend `GET /api/v1/android/status` from the authenticated Mini App.

Never commit the real `.env` file or expose the manager token in the Mini App.

This is an infrastructure health-check prototype, not a production emulator orchestrator. It does not provision virtual machines or create emulator instances. Validate provider virtualization support and capacity before scaling.
