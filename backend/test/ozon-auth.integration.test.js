const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const port = 41000 + (process.pid % 10000);
const origin = "https://mini.example.test";
const botToken = "integration-test-bot-token";
const managerToken = "integration-test-manager-token";
const instanceId = "test-instance-001";
const hostId = "test-host-001";
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ozlovilka-test-"));
const databasePath = path.join(tempDir, "test.sqlite");
let server;
let cookie;

function telegramInitData(userId) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: "integration-test-query",
    user: JSON.stringify({ id: userId })
  });
  const data = [...params.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => \`\${key}=\${value}\`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = crypto.createHmac("sha256", secret).update(data).digest("hex");
  params.set("hash", hash);
  return params.toString();
}

async function request(route, options = {}) {
  const headers = new Headers(options.headers || {});
  if (cookie) headers.set("cookie", cookie);
  if (options.userWrite || options.telegramInit) headers.set("Origin", origin);
  if (options.telegramInit) headers.set("X-Telegram-Init-Data", options.telegramInit);
  if (options.manager) {
    headers.set("Authorization", \`Bearer \${managerToken}\`);
    headers.set("X-Android-Instance-Id", instanceId);
  }
  if (options.body !== undefined) headers.set("content-type", "application/json");
  return fetch(\`http://127.0.0.1:\${port}\${route}\`, {
    method: options.method || "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });
}

test("Ozon login task lifecycle is isolated to its assigned Android instance", async (t) => {
  server = spawn(process.execPath, ["server.js"], {
    cwd: path.resolve(__dirname, ".."),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      BOT_TOKEN: botToken,
      ANDROID_MANAGER_TOKEN: managerToken,
      ALLOWED_ORIGINS: origin,
      DATABASE_PATH: databasePath
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let serverOutput = "";
  server.stdout.on("data", chunk => { serverOutput += chunk.toString(); });
  server.stderr.on("data", chunk => { serverOutput += chunk.toString(); });
  t.after(() => {
    if (server && !server.killed) server.kill("SIGTERM");
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  let healthy = false;
  for (let i = 0; i < 80; i++) {
    try {
      const response = await fetch(\`http://127.0.0.1:\${port}/health\`);
      if (response.ok) { healthy = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(healthy, true, \`Backend did not start. Output: \${serverOutput}\`);

  const login = await request("/api/v1/auth/session", {
    method: "POST",
    telegramInit: telegramInitData(987654321)
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get("set-cookie");
  assert.ok(setCookie, "OZLOVILKA session cookie must be issued");
  cookie = setCookie.split(";")[0];

  const registration = await request("/internal/android/instances/register", {
    method: "POST",
    manager: true,
    body: { instanceId, hostId, imageVersion: "ci-test" }
  });
  assert.equal(registration.status, 201);

  const allocation = await request("/api/v1/android/allocate", {
    method: "POST", userWrite: true
  });
  assert.equal(allocation.status, 201);

  const authRequest = await request("/api/v1/ozon-auth/request", {
    method: "POST", userWrite: true, body: { phone: "+358401234567" }
  });
  assert.equal(authRequest.status, 202);
  const { requestId } = await authRequest.json();
  assert.ok(requestId);

  const nextPhone = await request("/internal/ozon-auth/next", { manager: true });
  const phoneTask = (await nextPhone.json()).task;
  assert.equal(phoneTask.type, "enter_phone");
  assert.equal(phoneTask.phone, "+358401234567");

  const smsRequired = await request("/internal/ozon-auth/result", {
    method: "POST", manager: true, body: { requestId, result: "sms_required" }
  });
  assert.equal(smsRequired.status, 200);

  const submitCode = await request(\`/api/v1/ozon-auth/code/\${requestId}\`, {
    method: "POST", userWrite: true, body: { code: "123456" }
  });
  assert.equal(submitCode.status, 202);

  const nextCode = await request("/internal/ozon-auth/next", { manager: true });
  const codeTask = (await nextCode.json()).task;
  assert.equal(codeTask.type, "enter_sms_code");
  assert.equal(codeTask.code, "123456");

  const authenticated = await request("/internal/ozon-auth/result", {
    method: "POST", manager: true, body: { requestId, result: "authenticated" }
  });
  assert.equal(authenticated.status, 200);

  const status = await request(\`/api/v1/ozon-auth/status/\${requestId}\`);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status, "authenticated");
});
