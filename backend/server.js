require("dotenv").config();

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const Database = require("better-sqlite3");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const DATABASE_PATH = process.env.DATABASE_PATH || "./data/ozlovilka.sqlite";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",").map((x) => x.trim()).filter(Boolean);

if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);

fs.mkdirSync(path.dirname(path.resolve(DATABASE_PATH)), { recursive: true });
const db = new Database(DATABASE_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT PRIMARY KEY,
    settings_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hunt_state (
    user_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error("Origin is not allowed"));
  }
}));
app.use(express.json({ limit: "32kb" }));

function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN || typeof initData !== "string" || !initData) return null;

  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  if (!receivedHash || !Number.isFinite(authDate)) return null;

  // Reject stale Mini App authorization data (24 hours).
  const now = Math.floor(Date.now() / 1000);
  if (authDate > now + 60 || now - authDate > 86400) return null;

  params.delete("hash");
  params.sort();
  const dataCheckString = [...params.entries()]
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData")
    .update(BOT_TOKEN)
    .digest();
  const calculatedHash = crypto.createHmac("sha256", secretKey)
    .update(dataCheckString)
    .digest("hex");

  const a = Buffer.from(calculatedHash, "hex");
  const b = Buffer.from(receivedHash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const user = JSON.parse(params.get("user") || "null");
    if (!user || user.id == null) return null;
    return { id: String(user.id) };
  } catch {
    return null;
  }
}

function requireTelegramUser(req, res, next) {
  const initData = req.get("X-Telegram-Init-Data");
  const user = verifyTelegramInitData(initData);
  if (!user) {
    return res.status(401).json({
      ok: false,
      error: "telegram_auth_required",
      message: "Открой Mini App через Telegram. Данные авторизации отсутствуют или устарели."
    });
  }
  req.user = user;
  next();
}

function addEvent(userId, message) {
  db.prepare("INSERT INTO events (user_id, message, created_at) VALUES (?, ?, ?)")
    .run(userId, message, new Date().toISOString());
}

function readSettings(userId) {
  const row = db.prepare("SELECT settings_json FROM user_settings WHERE user_id = ?").get(userId);
  if (!row) return null;
  try { return JSON.parse(row.settings_json); } catch { return null; }
}

function validateSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "settings_must_be_object";
  const allowedProcesses = [
    "Размещение", "Подбор", "Приемка", "Упаковка",
    "Сортировка крупного товара", "Сортировка мелкого товара",
    "Консолидация", "Обработка проблемного товара",
    "Производство непрофиль", "Сортировка непрофиль",
    "Погрузка и разгрузка", "Инвентаризация", "Возвраты", "Подбор возвратов"
  ];
  if (!Array.isArray(value.processes) || value.processes.length > allowedProcesses.length ||
      value.processes.some((x) => !allowedProcesses.includes(x))) return "invalid_processes";
  if (!Array.isArray(value.durations) || value.durations.length < 1 ||
      value.durations.some((x) => !["4", "6", "8", "12"].includes(String(x)))) return "invalid_durations";
  if (!Array.isArray(value.times) || value.times.length < 1 ||
      value.times.some((x) => !["day", "night"].includes(x))) return "invalid_times";
  return null;
}

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "ozlovilka-api", time: new Date().toISOString() });
});

app.get("/api/v1/status", requireTelegramUser, (req, res) => {
  const row = db.prepare("SELECT state, updated_at FROM hunt_state WHERE user_id = ?").get(req.user.id);
  res.json({
    ok: true,
    backend: "online",
    worker: "not_configured",
    hunt: row?.state || "stopped",
    booking: "not_configured",
    successfulBookings: 0,
    limit: 1
  });
});

app.get("/api/v1/settings", requireTelegramUser, (req, res) => {
  res.json({ ok: true, settings: readSettings(req.user.id) });
});

app.put("/api/v1/settings", requireTelegramUser, (req, res) => {
  const error = validateSettings(req.body);
  if (error) return res.status(400).json({ ok: false, error });

  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO user_settings (user_id, settings_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      settings_json = excluded.settings_json,
      updated_at = excluded.updated_at
  `).run(req.user.id, JSON.stringify(req.body), now);

  addEvent(req.user.id, "Настройки сохранены на сервере");
  res.json({ ok: true, saved: true, updatedAt: now });
});

app.post("/api/v1/hunt/start", requireTelegramUser, (_req, res) => {
  // Deliberately fail closed until an authorized Ozon Job adapter is implemented.
  res.status(409).json({
    ok: false,
    state: "not_configured",
    error: "ozon_job_adapter_not_configured",
    message: "Движок Ozon Job ещё не подключён. Охота не запускалась."
  });
});

app.post("/api/v1/hunt/stop", requireTelegramUser, (req, res) => {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO hunt_state (user_id, state, updated_at) VALUES (?, 'stopped', ?)
    ON CONFLICT(user_id) DO UPDATE SET state = 'stopped', updated_at = excluded.updated_at
  `).run(req.user.id, now);
  addEvent(req.user.id, "Охота остановлена");
  res.json({ ok: true, state: "stopped" });
});

app.get("/api/v1/events", requireTelegramUser, (req, res) => {
  const rows = db.prepare(
    "SELECT message, created_at AS createdAt FROM events WHERE user_id = ? ORDER BY id DESC LIMIT 50"
  ).all(req.user.id);
  res.json({ ok: true, events: rows });
});

app.use((err, _req, res, _next) => {
  console.error("API error:", err.message);
  res.status(500).json({ ok: false, error: "internal_error" });
});

app.listen(PORT, HOST, () => {
  console.log(`OZLOVILKA API listening on ${HOST}:${PORT}`);
  if (!BOT_TOKEN) console.warn("BOT_TOKEN is missing: Telegram-authenticated endpoints will reject requests.");
});
