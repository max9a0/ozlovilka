# OZLOVILKA Backend API

Node.js 20+ API scaffold. It stores per-user settings in SQLite and authenticates Mini App requests using Telegram's signed `initData`.

## Local run

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set `BOT_TOKEN` to the token from BotFather. Never commit `.env`.
4. Optionally set `ALLOWED_ORIGINS` to the exact GitHub Pages origin.
5. Run:

```bash
npm install
npm start
```

Health check: `GET /health`.

## API

All `/api/v1/*` endpoints require the header `X-Telegram-Init-Data` containing the unmodified `Telegram.WebApp.initData` string. The backend validates its signature and freshness and derives the user ID from the signed Telegram payload. Never accept a client-supplied user ID.

- `GET /api/v1/status` — backend, worker and hunt state.
- `GET /api/v1/settings` — settings for the authenticated Telegram user.
- `PUT /api/v1/settings` — save settings.
- `POST /api/v1/hunt/start` — currently returns `409 not_configured`. No hunt is started.
- `POST /api/v1/hunt/stop` — records stopped state.
- `GET /api/v1/events` — latest 50 events.

## Current safety boundary

The Ozon Job adapter and worker are intentionally not implemented. The API does not collect phone numbers, SMS codes, passwords, cookies or session tokens. It does not claim that a shift was found or booked. Booking must only be reported after a real confirmation from a supported, authorized Ozon Job integration.

## Deployment notes

- Put the service behind HTTPS.
- Keep `.env` and the SQLite database outside the public web root.
- Set `TRUST_PROXY=true` only behind a trusted reverse proxy.
- Restrict `ALLOWED_ORIGINS` to the Mini App origin.
- Back up the database securely.
- Do not expose port 3000 directly to the public internet without a reverse proxy/firewall.
