const crypto = require("node:crypto");

const ACTIVE_STATES = ["queued", "processing", "otp_waiting", "otp_submitted"];
const TERMINAL_STATES = ["authenticated", "failed", "cancelled"];

function nowIso() {
  return new Date().toISOString();
}

function normalizePhone(value) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!(digits.length === 10 || (digits.length === 11 && (digits[0] === "7" || digits[0] === "8")))) return null;
  return digits;
}

function maskPhone(value) {
  const digits = String(value || "");
  return digits.length >= 4 ? `••••${digits.slice(-4)}` : "••••";
}

function registerOzonAuthRoutes(app, deps) {
  const { db, requireTelegramUser, requireAndroidManager, addEvent } = deps;

  db.exec(`
    CREATE TABLE IF NOT EXISTS ozon_auth_jobs (
      job_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      instance_id TEXT,
      phone TEXT,
      otp_code TEXT,
      state TEXT NOT NULL CHECK (state IN (
        'queued','processing','otp_waiting','otp_submitted',
        'authenticated','failed','cancelled'
      )),
      message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ozon_auth_user
      ON ozon_auth_jobs(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_ozon_auth_queue
      ON ozon_auth_jobs(state, created_at);
  `);

  function expireOldJobs() {
    const now = nowIso();
    db.prepare(`
      UPDATE ozon_auth_jobs
      SET state = 'failed', phone = NULL, otp_code = NULL,
          message = 'Время входа истекло', updated_at = ?
      WHERE state IN ('queued','processing','otp_waiting','otp_submitted')
        AND expires_at <= ?
    `).run(now, now);
  }

  app.post("/api/v1/ozon-auth/start", requireTelegramUser, (req, res) => {
    expireOldJobs();
    const phone = normalizePhone(req.body?.phone);
    if (!phone) {
      return res.status(400).json({
        ok: false, error: "invalid_phone",
        message: "Пока поддерживаются российские номера +7."
      });
    }

    const assignment = db.prepare(`
      SELECT a.instance_id AS instanceId, i.state AS instanceState,
             i.last_seen_at AS lastSeenAt
      FROM android_assignments a
      JOIN android_instances i ON i.instance_id = a.instance_id
      WHERE a.user_id = ?
    `).get(req.user.id);

    if (!assignment || !["assigned", "running"].includes(assignment.instanceState)) {
      return res.status(409).json({
        ok: false, error: "android_not_ready",
        message: "Для входа ещё не выделена рабочая Android-среда."
      });
    }

    const active = db.prepare(`
      SELECT job_id AS jobId, state, message
      FROM ozon_auth_jobs
      WHERE user_id = ? AND state IN ('queued','processing','otp_waiting','otp_submitted')
      ORDER BY created_at DESC LIMIT 1
    `).get(req.user.id);
    if (active) {
      return res.json({ ok: true, jobId: active.jobId, state: active.state, reused: true });
    }

    const jobId = crypto.randomUUID();
    const now = nowIso();
    const expires = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    db.prepare(`
      INSERT INTO ozon_auth_jobs
        (job_id, user_id, instance_id, phone, state, created_at, updated_at, expires_at)
      VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)
    `).run(jobId, req.user.id, assignment.instanceId, phone, now, now, expires);

    addEvent(req.user.id, "Запрошен вход в Ozon Job");
    res.status(202).json({ ok: true, jobId, state: "queued", expiresAt: expires });
  });

  app.get("/api/v1/ozon-auth/status", requireTelegramUser, (req, res) => {
    expireOldJobs();
    const job = db.prepare(`
      SELECT job_id AS jobId, state, message, phone, updated_at AS updatedAt
      FROM ozon_auth_jobs WHERE user_id = ?
      ORDER BY created_at DESC LIMIT 1
    `).get(req.user.id);
    res.json({
      ok: true,
      auth: job ? {
        jobId: job.jobId,
        state: job.state,
        message: job.message || null,
        phone: maskPhone(job.phone),
        updatedAt: job.updatedAt
      } : null
    });
  });

  app.post("/api/v1/ozon-auth/otp", requireTelegramUser, (req, res) => {
    expireOldJobs();
    const code = String(req.body?.code || "").trim();
    if (!/^\d{4,8}$/.test(code)) {
      return res.status(400).json({ ok: false, error: "invalid_otp" });
    }
    const job = db.prepare(`
      SELECT job_id AS jobId, state FROM ozon_auth_jobs
      WHERE user_id = ? AND state = 'otp_waiting'
      ORDER BY created_at DESC LIMIT 1
    `).get(req.user.id);
    if (!job) {
      return res.status(409).json({
        ok: false, error: "otp_not_expected",
        message: "Сейчас приложение не ожидает код подтверждения."
      });
    }
    db.prepare(`
      UPDATE ozon_auth_jobs
      SET otp_code = ?, state = 'otp_submitted', message = NULL, updated_at = ?
      WHERE job_id = ?
    `).run(code, nowIso(), job.jobId);
    addEvent(req.user.id, "Код подтверждения передан рабочей среде");
    res.json({ ok: true, state: "otp_submitted" });
  });

  app.delete("/api/v1/ozon-auth", requireTelegramUser, (req, res) => {
    const now = nowIso();
    const result = db.prepare(`
      UPDATE ozon_auth_jobs
      SET state = 'cancelled', phone = NULL, otp_code = NULL,
          message = 'Вход отменён пользователем', updated_at = ?
      WHERE user_id = ? AND state IN ('queued','processing','otp_waiting','otp_submitted')
    `).run(now, req.user.id);
    res.json({ ok: true, cancelled: result.changes > 0 });
  });

  // Worker endpoints. These never return Ozon cookies or access tokens.
  app.get("/internal/android/instances/:id/ozon-auth/next", requireAndroidManager, (req, res) => {
    expireOldJobs();
    const instanceId = req.params.id;
    const validInstance = db.prepare(
      "SELECT instance_id FROM android_instances WHERE instance_id = ?"
    ).get(instanceId);
    if (!validInstance) return res.status(404).json({ ok: false, error: "instance_not_found" });

    const job = db.prepare(`
      SELECT j.job_id AS jobId, j.phone, j.state
      FROM ozon_auth_jobs j
      JOIN android_assignments a
        ON a.user_id = j.user_id AND a.instance_id = j.instance_id
      WHERE j.instance_id = ? AND j.state = 'queued'
      ORDER BY j.created_at ASC LIMIT 1
    `).get(instanceId);

    if (!job) return res.json({ ok: true, job: null });
    db.prepare("UPDATE ozon_auth_jobs SET state = 'processing', updated_at = ? WHERE job_id = ? AND state = 'queued'")
      .run(nowIso(), job.jobId);
    res.json({ ok: true, job: { jobId: job.jobId, phone: job.phone } });
  });

  app.post("/internal/android/ozon-auth/:jobId/state", requireAndroidManager, (req, res) => {
    const state = String(req.body?.state || "");
    const allowed = ["otp_waiting", "authenticated", "failed"];
    if (!allowed.includes(state)) return res.status(400).json({ ok: false, error: "invalid_state" });

    const message = typeof req.body?.message === "string" ? req.body.message.slice(0, 180) : null;
    const now = nowIso();
    const job = db.prepare("SELECT job_id AS jobId, user_id AS userId, state FROM ozon_auth_jobs WHERE job_id = ?")
      .get(req.params.jobId);
    if (!job) return res.status(404).json({ ok: false, error: "job_not_found" });
    if (["authenticated", "failed", "cancelled"].includes(job.state)) {
      return res.status(409).json({ ok: false, error: "job_already_finished" });
    }

    const update = db.prepare(`
      UPDATE ozon_auth_jobs
      SET state = ?, message = ?, updated_at = ?,
          phone = CASE WHEN ? IN ('authenticated','failed') THEN NULL ELSE phone END,
          otp_code = CASE WHEN ? IN ('authenticated','failed') THEN NULL ELSE otp_code END
      WHERE job_id = ? AND state IN ('processing','otp_waiting','otp_submitted')
    `).run(state, message, now, state, state, req.params.jobId);
    if (!update.changes) return res.status(409).json({ ok: false, error: "job_state_conflict" });

    if (state === "authenticated") addEvent(job.userId, "Вход в Ozon Job подтверждён приложением");
    if (state === "failed") addEvent(job.userId, "Не удалось выполнить вход в Ozon Job");
    res.json({ ok: true, state });
  });

  app.get("/internal/android/ozon-auth/:jobId/otp", requireAndroidManager, (req, res) => {
    const job = db.prepare("SELECT otp_code AS code, state FROM ozon_auth_jobs WHERE job_id = ?")
      .get(req.params.jobId);
    if (!job) return res.status(404).json({ ok: false, error: "job_not_found" });
    if (job.state !== "otp_submitted" || !job.code) {
      return res.json({ ok: true, code: null, state: job.state });
    }
    db.prepare("UPDATE ozon_auth_jobs SET otp_code = NULL, updated_at = ? WHERE job_id = ?")
      .run(nowIso(), req.params.jobId);
    res.json({ ok: true, code: job.code, state: "otp_submitted" });
  });
}

module.exports = { registerOzonAuthRoutes };
