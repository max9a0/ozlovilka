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
const ANDROID_MANAGER_TOKEN = process.env.ANDROID_MANAGER_TOKEN || "";
const DATABASE_PATH = process.env.DATABASE_PATH || "./data/ozlovilka.sqlite";
const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME || "ozlovilka_session";
const SESSION_TTL_DAYS = Math.min(90, Math.max(1, Number(process.env.SESSION_TTL_DAYS || 30)));
const SESSION_COOKIE_SAMESITE = (process.env.SESSION_COOKIE_SAMESITE || "Lax").toLowerCase();
const SESSION_COOKIE_DOMAIN = process.env.SESSION_COOKIE_DOMAIN || "";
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
  CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS android_instances (
    instance_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ready'
      CHECK (state IN ('provisioning','ready','assigned','running','stopping','cleanup','offline','error','quarantined','retired')),
    image_version TEXT,
    last_seen_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS android_assignments (
    user_id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL UNIQUE REFERENCES android_instances(instance_id),
    state TEXT NOT NULL DEFAULT 'assigned'
      CHECK (state IN ('assigned','running','releasing','cleanup','error')),
    assigned_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://telegram.org", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'self'"]
    }
  },
  crossOriginOpenerPolicy: false
}));
app.use(cors({
  credentials: true,
  origin(origin, callback) {
    // Requests without an Origin header (for example, server-to-server health checks) are allowed.
    // Browser origins must be explicitly allow-listed; never reflect arbitrary origins with cookies.
    if (!origin) return callback(null, true);
    if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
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

function readCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key !== name) continue;
    try { return decodeURIComponent(part.slice(index + 1).trim()); } catch { return null; }
  }
  return null;
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function sessionCookieOptions() {
  const sameSite = ["lax", "strict", "none"].includes(SESSION_COOKIE_SAMESITE)
    ? SESSION_COOKIE_SAMESITE : "lax";
  return { sameSite, domain: SESSION_COOKIE_DOMAIN };
}

function setSessionCookie(res, token, maxAgeSeconds) {
  const options = sessionCookieOptions();
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "Secure",
    `SameSite=${options.sameSite[0].toUpperCase()}${options.sameSite.slice(1)}`,
    `Max-Age=${Math.max(0, maxAgeSeconds)}`
  ];
  if (options.domain) parts.push(`Domain=${options.domain}`);
  res.append("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(res) {
  setSessionCookie(res, "", 0);
}

function requireTelegramUser(req, res, next) {
  const token = readCookie(req, SESSION_COOKIE_NAME);
  if (token) {
    const now = new Date().toISOString();
    const session = db.prepare(`
      SELECT user_id AS userId, expires_at AS expiresAt
      FROM auth_sessions
      WHERE token_hash = ? AND revoked_at IS NULL
    `).get(hashSessionToken(token));

    if (session && session.expiresAt > now) {
      // Cookie-authenticated writes require a trusted Mini App Origin (CSRF protection).
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        const origin = req.get("Origin");
        if (!origin || !ALLOWED_ORIGINS.includes(origin)) {
          return res.status(403).json({ ok: false, error: "untrusted_origin" });
        }
      }
      db.prepare("UPDATE auth_sessions SET last_seen_at = ? WHERE token_hash = ?")
        .run(now, hashSessionToken(token));
      req.user = { id: session.userId, auth: "session" };
      return next();
    }
  }

  // Telegram initData remains a bootstrap/fallback path; it is validated server-side.
  const user = verifyTelegramInitData(req.get("X-Telegram-Init-Data"));
  if (!user) {
    return res.status(401).json({
      ok: false,
      error: "authentication_required",
      message: "Открой OZLOVILKA через Telegram и обнови авторизацию."
    });
  }
  req.user = { ...user, auth: "telegram" };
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

app.get("/", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.sendFile(path.resolve(__dirname, "..", "index.html"));
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "ozlovilka-api", time: new Date().toISOString() });
});

// OZLOVILKA's own login session. This cookie authenticates only to OZLOVILKA,
// not to Ozon Job. Telegram initData is exchanged for a random opaque session token.
app.post("/api/v1/auth/session", (req, res) => {
  if (ALLOWED_ORIGINS.length === 0 || !ALLOWED_ORIGINS.includes(req.get("Origin") || "")) {
    return res.status(403).json({ ok: false, error: "origin_not_configured" });
  }
  const user = verifyTelegramInitData(req.get("X-Telegram-Init-Data"));
  if (!user) return res.status(401).json({ ok: false, error: "telegram_auth_required" });

  const token = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 86400000);
  db.prepare(`
    INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(hashSessionToken(token), user.id, expires.toISOString(), now.toISOString(), now.toISOString());

  setSessionCookie(res, token, SESSION_TTL_DAYS * 86400);
  res.json({
    ok: true,
    authenticated: true,
    auth: "ozlovilka_session",
    expiresAt: expires.toISOString()
  });
});

app.get("/api/v1/auth/session", requireTelegramUser, (req, res) => {
  res.json({ ok: true, authenticated: true, userId: req.user.id, auth: req.user.auth });
});

app.delete("/api/v1/auth/session", requireTelegramUser, (req, res) => {
  const token = readCookie(req, SESSION_COOKIE_NAME);
  if (token) {
    db.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")
      .run(new Date().toISOString(), hashSessionToken(token));
  }
  clearSessionCookie(res);
  res.json({ ok: true, authenticated: false, loggedOut: true });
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

// Android instance registry. User routes are Telegram-authenticated;
// host registration/heartbeat routes require a separate server-side secret.
function requireAndroidManager(req, res, next) {
  const token = req.get("Authorization") || "";
  if (!ANDROID_MANAGER_TOKEN || token !== `Bearer ${ANDROID_MANAGER_TOKEN}`) {
    return res.status(401).json({ ok: false, error: "android_manager_auth_required" });
  }
  next();
}

app.get("/api/v1/android/status", requireTelegramUser, (req, res) => {
  const row = db.prepare(`
    SELECT a.instance_id AS instanceId, a.state AS assignmentState,
           a.assigned_at AS assignedAt, i.state AS instanceState,
           i.image_version AS imageVersion, i.last_seen_at AS lastSeenAt
    FROM android_assignments a
    JOIN android_instances i ON i.instance_id = a.instance_id
    WHERE a.user_id = ?
  `).get(req.user.id);
  res.json({ ok: true, android: row || null });
});

app.post("/api/v1/android/allocate", requireTelegramUser, (req, res) => {
  const existing = db.prepare(`
    SELECT a.instance_id AS instanceId, a.state AS assignmentState,
           i.state AS instanceState
    FROM android_assignments a
    JOIN android_instances i ON i.instance_id = a.instance_id
    WHERE a.user_id = ?
  `).get(req.user.id);
  if (existing) return res.json({ ok: true, allocated: true, android: existing });

  const now = new Date().toISOString();
  const allocate = db.transaction(() => {
    const free = db.prepare(`
      SELECT instance_id FROM android_instances
      WHERE state = 'ready'
        AND instance_id NOT IN (SELECT instance_id FROM android_assignments)
      ORDER BY created_at ASC LIMIT 1
    `).get();
    if (!free) return null;

    db.prepare(`
      INSERT INTO android_assignments (user_id, instance_id, state, assigned_at, updated_at)
      VALUES (?, ?, 'assigned', ?, ?)
    `).run(req.user.id, free.instance_id, now, now);
    db.prepare(`
      UPDATE android_instances SET state = 'assigned', updated_at = ?
      WHERE instance_id = ? AND state = 'ready'
    `).run(now, free.instance_id);
    return free.instance_id;
  });

  const instanceId = allocate();
  if (!instanceId) {
    return res.status(503).json({
      ok: false, allocated: false, error: "no_android_capacity",
      message: "Свободной Android-среды пока нет. Новая среда автоматически не создавалась."
    });
  }
  addEvent(req.user.id, "Выделена отдельная Android-среда");
  res.status(201).json({
    ok: true, allocated: true,
    android: { instanceId, assignmentState: "assigned", instanceState: "assigned" }
  });
});

app.post("/api/v1/android/release", requireTelegramUser, (req, res) => {
  const assignment = db.prepare(
    "SELECT instance_id FROM android_assignments WHERE user_id = ?"
  ).get(req.user.id);
  if (!assignment) return res.json({ ok: true, released: false, message: "Среда не назначена." });

  const now = new Date().toISOString();
  const release = db.transaction(() => {
    db.prepare("DELETE FROM android_assignments WHERE user_id = ?").run(req.user.id);
    // Released instances are quarantined until a host-side cleanup verifies data removal.
    db.prepare(`
      UPDATE android_instances SET state = 'quarantined', updated_at = ?
      WHERE instance_id = ?
    `).run(now, assignment.instance_id);
  });
  release();
  addEvent(req.user.id, "Android-среда освобождена и отправлена на проверку очистки");
  res.json({ ok: true, released: true, cleanupRequired: true });
});

app.post("/internal/android/instances/register", requireAndroidManager, (req, res) => {
  const { instanceId, hostId, imageVersion } = req.body || {};
  if (typeof instanceId !== "string" || !/^[a-zA-Z0-9._-]{3,100}$/.test(instanceId) ||
      typeof hostId !== "string" || !/^[a-zA-Z0-9._-]{2,100}$/.test(hostId)) {
    return res.status(400).json({ ok: false, error: "invalid_instance_registration" });
  }
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO android_instances (instance_id, host_id, state, image_version, last_seen_at, created_at, updated_at)
    VALUES (?, ?, 'ready', ?, ?, ?, ?)
    ON CONFLICT(instance_id) DO UPDATE SET
      host_id = excluded.host_id,
      image_version = excluded.image_version,
      last_seen_at = excluded.last_seen_at,
      updated_at = excluded.updated_at,
      state = CASE WHEN android_instances.state IN ('retired','quarantined','assigned','running') THEN android_instances.state ELSE 'ready' END
  `).run(instanceId, hostId, typeof imageVersion === "string" ? imageVersion.slice(0, 80) : null, now, now, now);
  res.status(201).json({ ok: true, instanceId });
});

app.post("/internal/android/instances/:id/heartbeat", requireAndroidManager, (req, res) => {
  const now = new Date().toISOString();
  const instance = db.prepare("SELECT state FROM android_instances WHERE instance_id = ?").get(req.params.id);
  if (!instance) return res.status(404).json({ ok: false, error: "instance_not_found" });
  if (["retired", "quarantined"].includes(instance.state)) {
    return res.status(409).json({ ok: false, error: "instance_not_available", state: instance.state });
  }
  const requestedState = ["ready", "offline", "error"].includes(req.body?.state)
    ? req.body.state : instance.state;
  // A host heartbeat must not erase a user's assignment.
  const assignment = db.prepare("SELECT state FROM android_assignments WHERE instance_id = ?").get(req.params.id);
  const nextState = assignment
    ? (requestedState === "offline" || requestedState === "error" ? requestedState : "assigned")
    : requestedState;
  db.prepare("UPDATE android_instances SET state = ?, last_seen_at = ?, updated_at = ? WHERE instance_id = ?")
    .run(nextState, now, now, req.params.id);
  res.json({ ok: true, instanceId: req.params.id, state: nextState, lastSeenAt: now });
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

// Ozon Job login bridge: short-lived tasks are kept in process memory; OTPs are never written to SQLite or logs.
const ozonAuthTasks = new Map();
function installOzonAuthRoutes(app, requireTelegramUser, requireAndroidManager) {
  const cleanExpired = () => {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [id, task] of ozonAuthTasks) {
      if (task.createdAt < cutoff || task.status === "cancelled") {
        task.code = null;
        task.phone = null;
        ozonAuthTasks.delete(id);
        continue;
      }
      // Recover a task if the Android agent died after claiming it.
      if ((task.status === "phone_assigned" || task.status === "code_assigned") &&
          Date.now() - task.updatedAt > 90000) {
        task.status = task.status === "phone_assigned" ? "queued" : "code_queued";
        task.updatedAt = Date.now();
      }
    }
  };
  app.post("/api/v1/ozon-auth/request", requireTelegramUser, (req, res) => {
    cleanExpired();
    const phone = String(req.body?.phone || "").replace(/[\s()-]/g, "");
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) return res.status(400).json({ok:false,error:"invalid_phone",message:"Укажи номер в международном формате, например +79990000000."});
    const assignment = db.prepare("SELECT instance_id FROM android_assignments WHERE user_id = ?").get(req.user.id);
    if (!assignment) return res.status(409).json({ok:false,error:"android_instance_required",message:"Сначала выдели отдельную Android-среду для своего аккаунта."});
    const id = crypto.randomUUID();
    ozonAuthTasks.set(id, {id,userId:req.user.id,phone,status:"queued",createdAt:Date.now(),updatedAt:Date.now(),code:null});
    res.status(202).json({ok:true,requestId:id,status:"queued"});
  });
  app.get("/api/v1/ozon-auth/status/:id", requireTelegramUser, (req,res) => {
    const t=ozonAuthTasks.get(req.params.id);
    if(!t || t.userId!==req.user.id) return res.status(404).json({ok:false,error:"request_not_found"});
    res.json({ok:true,status:t.status,message:t.message||null});
  });
  app.post("/api/v1/ozon-auth/code/:id", requireTelegramUser, (req,res) => {
    const t=ozonAuthTasks.get(req.params.id);
    if(!t || t.userId!==req.user.id) return res.status(404).json({ok:false,error:"request_not_found"});
    if(t.status!=="sms_required") return res.status(409).json({ok:false,error:"sms_not_requested"});
    const code=String(req.body?.code||"").replace(/\s/g,"");
    if(!/^\d{6}$/.test(code)) return res.status(400).json({ok:false,error:"invalid_code"});
    t.code=code; t.status="code_queued"; t.updatedAt=Date.now();
    res.status(202).json({ok:true,status:"code_sent_to_device"});
  });
  app.delete("/api/v1/ozon-auth/request/:id", requireTelegramUser, (req,res) => {
    const t=ozonAuthTasks.get(req.params.id);
    if(!t || t.userId!==req.user.id) return res.status(404).json({ok:false,error:"request_not_found"});
    t.code=null; t.phone=null; t.status="cancelled";
    res.json({ok:true,cancelled:true});
  });
  app.get("/internal/ozon-auth/next", requireAndroidManager, (req,res) => {
    cleanExpired();
    const instanceId = String(req.get("X-Android-Instance-Id") || "");
    if (!instanceId) return res.status(400).json({ok:false,error:"android_instance_id_required"});
    const t=[...ozonAuthTasks.values()].find(x => {
      if (x.status !== "queued" && x.status !== "code_queued") return false;
      const assignment = db.prepare("SELECT instance_id FROM android_assignments WHERE user_id = ?").get(x.userId);
      return assignment && assignment.instance_id === instanceId;
    });
    if(!t) return res.json({ok:true,task:null});
    const task={id:t.id,type:t.status==="queued"?"enter_phone":"enter_sms_code"};
    if(task.type==="enter_phone") task.phone=t.phone;
    if(task.type==="enter_sms_code") task.code=t.code;
    t.status=task.type==="enter_phone"?"phone_assigned":"code_assigned";
    t.updatedAt=Date.now();
    res.json({ok:true,task});
  });
  app.post("/internal/ozon-auth/result", requireAndroidManager, (req,res) => {
    const t=ozonAuthTasks.get(String(req.body?.requestId||""));
    if(!t) return res.status(404).json({ok:false,error:"request_not_found"});
    const instanceId = String(req.get("X-Android-Instance-Id") || "");
    const assignment = db.prepare("SELECT instance_id FROM android_assignments WHERE user_id = ?").get(t.userId);
    if (!instanceId || !assignment || assignment.instance_id !== instanceId) {
      return res.status(403).json({ok:false,error:"android_instance_assignment_mismatch"});
    }
    const result=req.body?.result;
    if(result==="sms_required") t.status="sms_required";
    else if(result==="authenticated") { t.status="authenticated"; t.phone=null; t.code=null; }
    else if(result==="invalid_code" || result==="failed") { t.status=result; t.code=null; t.message=String(req.body?.message||"Вход не выполнен").slice(0,160); }
    else return res.status(400).json({ok:false,error:"invalid_result"});
    t.updatedAt=Date.now();
    res.json({ok:true,status:t.status});
  });
}
installOzonAuthRoutes(app, requireTelegramUser, requireAndroidManager);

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
  if (SESSION_COOKIE_SAMESITE === "None" && !ALLOWED_ORIGINS.length) {
    console.warn("Cross-site cookies require an explicit ALLOWED_ORIGINS allow-list.");
  }
  if (!BOT_TOKEN) console.warn("BOT_TOKEN is missing: Telegram-authenticated endpoints will reject requests.");
});
