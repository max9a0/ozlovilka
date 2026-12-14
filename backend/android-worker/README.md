# OZLOVILKA Android Host Agent

This small Node.js agent registers one pre-provisioned Android instance and reports whether its ADB target is online.

## What it does
- Registers `ANDROID_INSTANCE_ID` under `ANDROID_HOST_ID`.
- Checks the configured ADB serial with `adb get-state`.
- Sends a heartbeat to the OZLOVILKA backend every 30 seconds.
- Reports only `ready` or `offline`.

The separate `ozon-login-worker.py` process can also run on this host. It launches the official Ozon Job app and enters a user's phone number and one-time code through UI Automator, without showing the device screen to the user. Setup is documented in [OZON_LOGIN.md](OZON_LOGIN.md).

## Security boundary
- The login worker interacts only with visible controls in the official app.
- It does not read app-private storage, cookies, access tokens, or network traffic.
- It does not bypass CAPTCHA, anti-bot checks, device checks, or rate limits.
- It reports success only after detecting an authenticated app screen.
- Shift monitoring and booking are not implemented by the login worker.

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
