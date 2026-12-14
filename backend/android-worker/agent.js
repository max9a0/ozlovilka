require("dotenv").config();

const { spawn } = require("node:child_process");

const API_BASE = (process.env.OZLOVILKA_API || "").replace(/\/$/, "");
const MANAGER_TOKEN = process.env.ANDROID_MANAGER_TOKEN || "";
const INSTANCE_ID = process.env.ANDROID_INSTANCE_ID || "";
const HOST_ID = process.env.ANDROID_HOST_ID || "";
const ADB_PATH = process.env.ADB_PATH || "adb";
const ADB_SERIAL = process.env.ADB_SERIAL || "";
const IMAGE_VERSION = process.env.ANDROID_IMAGE_VERSION || "unverified";
const HEARTBEAT_MS = Math.max(15000, Number(process.env.HEARTBEAT_MS || 30000));

if (!API_BASE || !MANAGER_TOKEN || !INSTANCE_ID || !HOST_ID || !ADB_SERIAL) {
  console.error("Missing required config: OZLOVILKA_API, ANDROID_MANAGER_TOKEN, ANDROID_INSTANCE_ID, ANDROID_HOST_ID, ADB_SERIAL");
  process.exit(1);
}

async function api(path, body) {
  const response = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "authorization": `Bearer ${MANAGER_TOKEN}`
    },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`API ${response.status}: ${payload.error || "request_failed"}`);
  return payload;
}

function adbDeviceIsOnline() {
  return new Promise((resolve) => {
    const child = spawn(ADB_PATH, ["-s", ADB_SERIAL, "get-state"], { stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0 && stdout.trim() === "device"));
  });
}

async function heartbeat() {
  const online = await adbDeviceIsOnline();
  const state = online ? "ready" : "offline";
  await api(`/internal/android/instances/${encodeURIComponent(INSTANCE_ID)}/heartbeat`, { state });
  console.log(`[${new Date().toISOString()}] ${INSTANCE_ID}: ${state}`);
}

async function main() {
  await api("/internal/android/instances/register", {
    instanceId: INSTANCE_ID,
    hostId: HOST_ID,
    imageVersion: IMAGE_VERSION
  });
  await heartbeat();
  setInterval(() => {
    heartbeat().catch((error) => console.error("Heartbeat failed:", error.message));
  }, HEARTBEAT_MS);
}

main().catch((error) => {
  console.error("Android host agent failed:", error.message);
  process.exit(1);
});
