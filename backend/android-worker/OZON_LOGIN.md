# Screenless Ozon Job login worker

This worker signs the user into the **official** `ru.ozon.hire` Android app on a server-side Android instance. The user enters their phone number and one-time code in the OZLOVILKA Mini App; the Android instance enters them into the official app through UI Automator. No remote screen is shown to the user.

## Important scope

- The worker only interacts with visible controls in the official app.
- It does not inspect app-private files, SharedPreferences, cookies, access tokens, network traffic, or TLS.
- It does not bypass CAPTCHA, anti-bot checks, device checks, or rate limits.
- If Ozon requests an additional challenge that cannot be completed in the official app, the job fails with a message. The worker does not claim that login succeeded.
- This implements the **login step only**. The shift-monitoring and booking adapter is a separate component and is not enabled by this change.

## Host requirements

- Linux host with Android SDK Platform Tools and a running Android emulator/device.
- Android emulator must have the official Ozon Job app installed from an official source.
- Python 3.10+.
- The existing OZLOVILKA backend must be deployed over HTTPS.
- The Android instance must already be registered and assigned to the user through the existing Android manager.

## Install

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements-ozon-login.txt
python -m uiautomator2 init
```

Set these environment variables for the worker process:

- `OZLOVILKA_API_BASE` — public HTTPS URL of the OZLOVILKA backend, without a trailing slash.
- `ANDROID_MANAGER_TOKEN` — the same secret configured in the backend.
- `ANDROID_INSTANCE_ID` — the registered instance ID assigned to the user.
- `ADB_SERIAL` — the emulator/device serial visible to `adb devices`.

Then run:

```bash
python ozon-login-worker.py
```

Keep the existing Node.js Android host agent running as well if it is used for registration and heartbeat.

## User flow

1. User opens OZLOVILKA in Telegram and submits their Ozon phone number.
2. Backend creates a short-lived login job for that user's assigned Android instance.
3. Worker launches Ozon Job and enters the phone number.
4. When the official app requests a one-time code, the Mini App displays the code input.
5. The user submits the code; the backend holds it only until the worker retrieves it.
6. Worker enters the code into Ozon Job and waits for an authenticated app screen.
7. Only then is the job marked `authenticated`.

Phone numbers and one-time codes are transient login-job data. The OTP is deleted when the worker retrieves it; phone and OTP fields are cleared when the job succeeds, fails, is cancelled, or expires.
