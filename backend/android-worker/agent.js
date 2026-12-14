require("dotenv").config();

const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const runFile = promisify(execFile);

const API_BASE = (process.env.OZLOVILKA_API || "").replace(/\/$/, "");
const MANAGER_TOKEN = process.env.ANDROID_MANAGER_TOKEN || "";
const INSTANCE_ID = process.env.ANDROID_INSTANCE_ID || "";
const HOST_ID = process.env.ANDROID_HOST_ID || "";
const ADB_PATH = process.env.ADB_PATH || "adb";
const ADB_SERIAL = process.env.ADB_SERIAL || "";
const IMAGE_VERSION = process.env.ANDROID_IMAGE_VERSION || "unverified";
const HEARTBEAT_MS = Math.max(15000, Number(process.env.HEARTBEAT_MS || 30000));
const TASK_POLL_MS = Math.max(2000, Number(process.env.TASK_POLL_MS || 3000));
const APP_PACKAGE = process.env.OZON_JOB_PACKAGE || "ru.ozon.hire";

if (!API_BASE || !MANAGER_TOKEN || !INSTANCE_ID || !HOST_ID || !ADB_SERIAL) {
  console.error("Missing required config: OZLOVILKA_API, ANDROID_MANAGER_TOKEN, ANDROID_INSTANCE_ID, ANDROID_HOST_ID, ADB_SERIAL");
  process.exit(1);
}

async function api(path, method = "GET", body) {
  const options = {
    method,
    headers: {
      authorization: `Bearer ${MANAGER_TOKEN}`,
      "X-Android-Instance-Id": INSTANCE_ID
    }
  };
  if (body !== undefined) {
    options.headers["content-type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const response = await fetch(`${API_BASE}${path}`, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`API ${response.status}: ${payload.error || "request_failed"}`);
  return payload;
}

async function adb(args, timeout = 12000) {
  return runFile(ADB_PATH, ["-s", ADB_SERIAL, ...args], {
    timeout,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true
  });
}

async function adbOnline() {
  try {
    const { stdout } = await adb(["get-state"], 5000);
    return stdout.trim() === "device";
  } catch {
    return false;
  }
}

async function heartbeat() {
  const online = await adbOnline();
  const state = online ? "ready" : "offline";
  await api(`/internal/android/instances/${encodeURIComponent(INSTANCE_ID)}/heartbeat`, "POST", { state });
  console.log(`[${new Date().toISOString()}] ${INSTANCE_ID}: ${state}`);
}

function decodeXml(value) {
  return String(value || "")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

async function readUi() {
  await adb(["shell", "uiautomator", "dump", "/sdcard/ozlovilka-window.xml"], 15000);
  const { stdout } = await adb(["shell", "cat", "/sdcard/ozlovilka-window.xml"], 8000);
  const xml = stdout || "";
  const nodes = [];
  for (const match of xml.matchAll(/<node\b([^>]*)\/?>/g)) {
    const attrs = {};
    for (const a of match[1].matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]] = decodeXml(a[2]);
    const bounds = (attrs.bounds || "").match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    if (bounds) attrs.center = {
      x: Math.round((Number(bounds[1]) + Number(bounds[3])) / 2),
      y: Math.round((Number(bounds[2]) + Number(bounds[4])) / 2)
    };
    nodes.push(attrs);
  }
  return { xml, nodes };
}

function visibleText(ui) {
  return ui.nodes.map(n => [n.text, n["content-desc"], n.hint].filter(Boolean).join(" ")).filter(Boolean).join(" | ");
}

function editableFields(ui) {
  return ui.nodes.filter(n =>
    n.class === "android.widget.EditText" &&
    n.center &&
    n.enabled !== "false"
  );
}

function findEdit(ui, purpose = "any") {
  const fields = editableFields(ui);
  if (purpose === "phone") {
    return fields.find(n => /(телефон|номер|phone)/i.test([n.text, n.hint, n["content-desc"]].filter(Boolean).join(" "))) ||
      (fields.length === 1 ? fields[0] : null);
  }
  if (purpose === "code") {
    return fields.find(n => /(код|code|sms|смс)/i.test([n.text, n.hint, n["content-desc"]].filter(Boolean).join(" "))) ||
      (fields.length === 1 ? fields[0] : null);
  }
  return fields.length === 1 ? fields[0] : fields[0];
}

function findButton(ui, pattern) {
  return ui.nodes.find(n => {
    const value = `${n.text || ""} ${n["content-desc"] || ""}`.trim();
    return n.center && n.enabled !== "false" && pattern.test(value);
  });
}

async function tap(point) {
  if (!point) throw new Error("Не найден элемент управления на экране");
  await adb(["shell", "input", "tap", String(point.x), String(point.y)]);
}

async function enterText(value) {
  // Values are passed as an argument to execFile (no shell interpolation).
  await adb(["shell", "input", "text", String(value)]);
}

async function waitForUi(predicate, timeoutMs = 25000) {
  const until = Date.now() + timeoutMs;
  let last = { xml: "", nodes: [] };
  while (Date.now() < until) {
    last = await readUi();
    if (predicate(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
  return last;
}

async function report(requestId, result, message) {
  // Never include phone numbers, one-time codes, or raw UI XML in logs or status messages.
  await api("/internal/ozon-auth/result", "POST", {
    requestId,
    result,
    ...(message ? { message } : {})
  });
}

async function startPhoneLogin(task) {
  if (!(await adbOnline())) throw new Error("Android-устройство недоступно по ADB");
  await adb(["shell", "monkey", "-p", APP_PACKAGE, "1"], 15000);

  let ui = await waitForUi(x => Boolean(findEdit(x, "phone")) || /Присоединиться/i.test(visibleText(x)), 30000);
  if (!findEdit(ui, "phone")) {
    const join = findButton(ui, /^(Присоединиться|Войти|Начать)$/i);
    if (join) {
      await tap(join.center);
      ui = await waitForUi(x => Boolean(findEdit(x, "phone")), 20000);
    }
  }

  const field = findEdit(ui, "phone");
  if (!field) throw new Error("Не удалось безопасно определить поле телефона в Ozon Job; автоматический ввод остановлен");
  await tap(field.center);
  await enterText(task.phone);
  const afterInput = await readUi();
  const loginButton = findButton(afterInput, /^(Войти|Получить код|Продолжить)$/i);
  if (!loginButton) throw new Error("Не найдена кнопка отправки номера; экран приложения отличается от ожидаемого");
  await tap(loginButton.center);

  const codeUi = await waitForUi(x => {
    const text = visibleText(x);
    return Boolean(findEdit(x)) && /(код|sms|смс|телефон|сообщени)/i.test(text);
  }, 30000);
  if (!findEdit(codeUi)) throw new Error("Ozon Job не показал поле подтверждения; запрос SMS не подтверждён");
  await report(task.id, "sms_required");
}

async function submitSmsCode(task) {
  if (!(await adbOnline())) throw new Error("Android-устройство недоступно по ADB");
  const ui = await waitForUi(x => Boolean(findEdit(x, "code")) || editableFields(x).length >= 6, 12000);
  const text = visibleText(ui);
  const fields = editableFields(ui);
  if ((!findEdit(ui, "code") && fields.length < 6) || !/(код|sms|смс|сообщени)/i.test(text)) {
    throw new Error("Экран ввода кода не распознан; код не вводился");
  }
  if (fields.length >= 6) {
    for (let i = 0; i < 6; i++) {
      await tap(fields[i].center);
      await enterText(task.code[i]);
    }
  } else {
    const field = findEdit(ui, "code");
    await tap(field.center);
    await enterText(task.code);
  }
  const afterInput = await readUi();
  const confirm = findButton(afterInput, /^(Подтвердить|Войти|Продолжить|Далее)$/i);
  if (confirm) await tap(confirm.center);

  const resultUi = await waitForUi(x => {
    const t = visibleText(x);
    return /(слоты|главная|мои задания|расписание|выберите тип сотрудничества)/i.test(t) ||
      /(неверный код|код невер|попробуйте ещё раз|попробуйте снова)/i.test(t);
  }, 30000);
  const resultText = visibleText(resultUi);
  if (/(неверный код|код невер|попробуйте ещё раз|попробуйте снова)/i.test(resultText)) {
    await report(task.id, "invalid_code", "Ozon Job отклонил код подтверждения.");
  } else if (/(слоты|главная|мои задания|расписание)/i.test(resultText)) {
    await report(task.id, "authenticated");
  } else {
    throw new Error("Код отправлен, но успешный вход не подтверждён интерфейсом Ozon Job");
  }
}

let busy = false;
async function pollTasks() {
  if (busy) return;
  busy = true;
  try {
    if (!(await adbOnline())) return;
    const response = await api("/internal/ozon-auth/next");
    const task = response.task;
    if (!task) return;
    try {
      if (task.type === "enter_phone") {
        await startPhoneLogin(task);
      } else if (task.type === "enter_sms_code") {
        await submitSmsCode(task);
      } else {
        await report(task.id, "failed", "Неизвестный тип команды Android-инстанса.");
      }
    } catch (error) {
      await report(task.id, "failed", error.message.slice(0, 150)).catch(() => {});
      console.error("Ozon Job task failed:", error.message);
    }
  } catch (error) {
    console.error("Task polling failed:", error.message);
  } finally {
    busy = false;
  }
}

async function main() {
  await api("/internal/android/instances/register", "POST", {
    instanceId: INSTANCE_ID,
    hostId: HOST_ID,
    imageVersion: IMAGE_VERSION
  });
  await heartbeat();
  setInterval(() => heartbeat().catch(error => console.error("Heartbeat failed:", error.message)), HEARTBEAT_MS);
  setInterval(() => pollTasks(), TASK_POLL_MS);
  console.log("Android agent started; Ozon Job UI automation is enabled in fail-closed mode.");
}

main().catch(error => {
  console.error("Android host agent failed:", error.message);
  process.exit(1);
});
