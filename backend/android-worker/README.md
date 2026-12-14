# OZLOVILKA Android Host Agent

The host agent registers one pre-provisioned Android device/emulator, sends health heartbeats, and processes short-lived Ozon Job login tasks from the OZLOVILKA backend.

## Login flow

1. A user starts login in the Telegram Mini App and enters their own phone number.
2. The agent launches the official Ozon Job app (`ru.ozon.hire`) and looks for visible phone-entry controls using Android UIAutomator.
3. When the app visibly reaches its code-entry screen, the backend asks the user to enter the six-digit code they received.
4. The agent types that user-supplied code into the visible code field and reports success only if the app UI shows a recognized signed-in screen.

The agent does not read SMS messages, intercept notifications, extract cookies/tokens, inspect private app storage, or bypass CAPTCHA/anti-bot checks. It does not tap arbitrary screen coordinates: if expected visible controls cannot be identified, it stops the task and reports an error.

## Requirements

- Linux host with Node.js 20+.
- Android SDK Platform Tools (`adb`) installed.
- A pre-provisioned Android emulator/device with a stable ADB serial and the official Ozon Job app installed.
- A deployed OZLOVILKA backend reachable over HTTPS.
- A strong `ANDROID_MANAGER_TOKEN` configured on both backend and host.

## Setup

1. Copy `.env.example` to `.env` and fill the values on the host.
2. Ensure the device is visible with `adb devices`.
3. Run `npm install`.
4. Run `npm start`.
5. Check backend `GET /api/v1/android/status` from the authenticated Mini App.

## Important limitations

- UI selectors depend on the current Ozon Job screen and Android accessibility tree. The login flow must be tested against a real emulator/device and the currently installed app version before production use.
- The agent reports failure rather than guessing if the expected screen is not exposed through UIAutomator.
- This is not yet a booking engine. It does not retrieve available shifts or book them.
- The host agent does not provision virtual machines or create emulator instances. Validate provider virtualization support and capacity before scaling.
- Never commit the real `.env` file or expose the manager token in the Mini App.
