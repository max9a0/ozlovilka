# OZLOVILKA: production deployment

This setup serves the Mini App and its API from the **same HTTPS origin**. That is important for reliable HttpOnly session cookies in Telegram's iOS webview.

## What you need

- A Linux VPS with Docker Engine and the Docker Compose plugin.
- A domain name or subdomain that you control.
- The Telegram bot token from BotFather.
- DNS access for that domain.

Do not send bot tokens, SSH passwords, private keys, or Ozon credentials in chat.

## 1. Point the domain to the VPS

Create an `A` record for the chosen hostname pointing to the VPS public IPv4 address. If using IPv6, configure the matching `AAAA` record too. Wait until DNS resolves to the VPS.

Allow inbound TCP ports **80** and **443** in the VPS firewall. SSH should remain restricted to your own access.

## 2. Install Docker

Install Docker Engine and the Docker Compose plugin using the official instructions for the VPS operating system. Verify:

```bash
docker --version
docker compose version
```

## 3. Get the project onto the VPS

Clone the repository and enter it:

```bash
git clone https://github.com/max9a0/ozlovilka.git
cd ozlovilka
```

## 4. Create the private environment file

Create a file named `.env` in the project root. Do not commit it to GitHub.

```dotenv
DOMAIN=your-domain.example
BOT_TOKEN=PASTE_TELEGRAM_BOT_TOKEN_HERE
ANDROID_MANAGER_TOKEN=GENERATE_A_LONG_RANDOM_SECRET
```

Replace the example domain and values. Generate the manager secret on the server with:

```bash
openssl rand -hex 32
```

Keep `BOT_TOKEN` private. It is used only by the backend to validate Telegram Mini App initData.

## 5. Start the service

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f app caddy
```

Caddy obtains and renews the HTTPS certificate automatically after DNS and ports are correct.

Check:

```bash
curl https://your-domain.example/health
```

Open `https://your-domain.example/` in a browser. The Mini App and API are now same-origin; the frontend uses its relative API URL and the backend issues a Secure, HttpOnly, SameSite=Lax cookie.

## 6. Set the Telegram Mini App URL

In **@BotFather**, update the bot's Menu Button / Mini App URL to:

`https://your-domain.example/`

Use the exact HTTPS hostname configured in `.env`. Reopen the bot and launch the Mini App from its menu button.

## 7. Check login

When opened from Telegram:
1. Telegram supplies signed `initData`.
2. The backend validates it with the bot token.
3. The backend issues an OZLOVILKA-only HttpOnly session cookie.
4. The cookie is checked on later API requests and can be revoked at logout.

The cookie is not an Ozon Job cookie and does not sign in to Ozon Job.

## Data and updates

SQLite data is stored in the persistent Docker volume `ozlovilka_data`. Do not delete that volume when updating the app.

To update:

```bash
git pull
docker compose up -d --build
```

Back up the volume before upgrades. Keep Docker and the VPS operating system updated.

## Current limitations

- The API and cookie login can be deployed with this setup, but the Ozon Job adapter / shift booking engine is not implemented.
- No Ozon phone number, SMS code, password, cookie, or token is requested by OZLOVILKA.
- The VPS and domain must be supplied/controlled by the project owner. This repository does not provision paid infrastructure or DNS automatically.
