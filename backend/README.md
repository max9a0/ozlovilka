# OZLOVILKA Backend API

Node.js 20+ API scaffold. It stores per-user settings in SQLite, validates Telegram's signed `initData`, and can exchange it for an OZLOVILKA-owned HttpOnly session cookie.

## Local run

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set `BOT_TOKEN` to the token from BotFather. Never commit `.env`.
4. Set `ALLOWED_ORIGINS` to the exact Mini App origin (required for browser cookie sessions).
5. Configure `SESSION_COOKIE_*` values. Keep `SameSite=Lax` when the Mini App and API share the same site.
6. Run:

```bash
npm install
npm start
```

Health check: `GET /health`.

## API

Authentication bootstrap: `POST /api/v1/auth/session` accepts the unmodified `Telegram.WebApp.initData` in `X-Telegram-Init-Data`, validates it, and issues a random opaque OZLOVILKA session cookie. The cookie is `HttpOnly; Secure`; only its SHA-256 hash is stored in SQLite. It expires after `SESSION_TTL_DAYS` and can be revoked with `DELETE /api/v1/auth/session`. `GET /api/v1/auth/session` reports the current session.

Protected API routes accept either this session cookie or valid Telegram initData. Cookie-authenticated write requests require an allow-listed `Origin` as CSRF protection. Browser CORS credentials are enabled only for exact origins in `ALLOWED_ORIGINS`. Never accept a client-supplied user ID.

- `POST /api/v1/auth/session` — exchange validated Telegram identity for an OZLOVILKA session cookie.
- `GET /api/v1/auth/session` — current authentication status.
- `DELETE /api/v1/auth/session` — revoke current OZLOVILKA session.
- `GET /api/v1/status` — backend, worker and hunt state.
- `GET /api/v1/settings` — settings for the authenticated Telegram user.
- `PUT /api/v1/settings` — save settings.
- `POST /api/v1/ozon-auth/start` — queue a short-lived login job for the user's assigned Android instance.
- `GET /api/v1/ozon-auth/status` — current Ozon Job login state.
- `POST /api/v1/ozon-auth/otp` — deliver the user's one-time code to the worker; it is cleared after retrieval.
- `DELETE /api/v1/ozon-auth` — cancel the current login job.
- `POST /api/v1/hunt/start` — currently returns `409 not_configured`. No hunt is started.
- `POST /api/v1/hunt/stop` — records stopped state.
- `GET /api/v1/events` — latest 50 events.

## Current safety boundary

The OZLOVILKA session cookie is only for logging in to this service. It is not an Ozon cookie and does not authenticate to Ozon Job. The Ozon Job adapter and worker are intentionally not implemented. The API does not collect phone numbers, SMS codes, passwords, Ozon cookies or Ozon session tokens. It does not claim that a shift was found or booked. Booking must only be reported after a real confirmation from a supported, authorized Ozon Job integration.

## Deployment notes

- Put the service behind HTTPS.
- Keep `.env` and the SQLite database outside the public web root.
- Set `TRUST_PROXY=true` only behind a trusted reverse proxy.
- Restrict `ALLOWED_ORIGINS` to the exact Mini App origin; an empty list disables browser-origin cookie login.
- For reliable iOS behavior, serve the Mini App and API under the same registrable domain (for example, `app.example.com` and `api.example.com`) and keep `SameSite=Lax`. A GitHub Pages frontend calling an unrelated API domain is cross-site; even with `SameSite=None; Secure`, iOS Safari may block third-party cookies.
- Back up the database securely.
- Do not expose port 3000 directly to the public internet without a reverse proxy/firewall.


## Screenless Ozon Job login

The experimental login flow is documented in [android-worker/OZON_LOGIN.md](android-worker/OZON_LOGIN.md). It requires an assigned Android instance and the separate Python UI Automator worker. It signs in through visible controls in the official app and does not extract cookies or access tokens. The flow has not been validated against a live device yet.

**Important:** login is not the shift-hunting engine. `/api/v1/hunt/start` remains disabled until a separate supported shift-monitoring adapter is implemented and tested.
