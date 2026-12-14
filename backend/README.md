# OZLOVILKA Backend API

Node.js 20+ API for the Telegram Mini App. It validates Telegram `initData`, issues OZLOVILKA-owned session cookies, stores user settings and allocates pre-provisioned Android instances.

## Local run

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set `BOT_TOKEN` to the token from BotFather. Never commit `.env`.
4. Set `ALLOWED_ORIGINS` to the exact Mini App origin.
5. Configure `ANDROID_MANAGER_TOKEN` with a long random secret shared only with trusted Android host agents.
6. Run `npm install` and `npm start`.

Health check: `GET /health`.

## Authentication

`POST /api/v1/auth/session` validates the unmodified Telegram `initData` from `X-Telegram-Init-Data` and issues an opaque OZLOVILKA HttpOnly session cookie. This cookie authenticates only to OZLOVILKA; it is not an Ozon cookie and does not authenticate to Ozon Job.

## Android login bridge

- `POST /api/v1/android/allocate` — allocate a pre-registered Android instance to the authenticated user.
- `GET /api/v1/android/status` — show the user's assigned instance.
- `POST /api/v1/ozon-auth/request` — queue the user's phone number for the assigned instance.
- `GET /api/v1/ozon-auth/status/:id` — read the state of the user's own login request.
- `POST /api/v1/ozon-auth/code/:id` — submit the six-digit code entered by the user.
- `DELETE /api/v1/ozon-auth/request/:id` — cancel the login request.
- `GET /internal/ozon-auth/next` and `POST /internal/ozon-auth/result` — private Android-agent task endpoints. Both require the manager token and the matching `X-Android-Instance-Id`; tasks are restricted to users assigned to that instance.

Login tasks and one-time codes are short-lived in-memory data. The backend does not read SMS messages or extract Ozon cookies, tokens, or private app storage. The Android agent interacts only with visible controls in the official Ozon Job app and stops when the expected UI cannot be identified. Deploy the agent described in `backend/android-worker/README.md` on a host with ADB access.

## Hunt engine status

- `GET /api/v1/status` — backend and hunt state.
- `GET /api/v1/settings` / `PUT /api/v1/settings` — user filters.
- `POST /api/v1/hunt/start` — deliberately returns `409 ozon_job_adapter_not_configured` until a real shift-discovery and booking adapter exists.
- `POST /api/v1/hunt/stop` — stop state.
- `GET /api/v1/events` — latest user events.

**Important:** implementing phone/SMS login does not by itself provide shift data or booking. The hunt engine is still not implemented and the app must not claim that a shift was found or booked without a real confirmation.

## Deployment

- Put the service behind HTTPS.
- Keep `.env` and SQLite outside the public web root.
- Set `TRUST_PROXY=true` only behind a trusted reverse proxy.
- Restrict `ALLOWED_ORIGINS` to the exact Mini App origin.
- Prefer serving the Mini App and API from the same registrable domain for iOS cookie reliability.
- Register one isolated Android instance per concurrent user; do not share an emulator between accounts.
- Back up the database securely and never expose the Android manager token to the Mini App.
