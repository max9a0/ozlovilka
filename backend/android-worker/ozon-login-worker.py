#!/usr/bin/env python3
"""
Screenless Ozon Job login worker.

Runs the official Ozon Job Android app on a server-side Android instance.
The user enters their own phone number and one-time code in OZLOVILKA.
This worker only drives visible app controls through UI Automator. It does not
read app storage, cookies, access tokens, network traffic, or private app data.
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request

import uiautomator2 as u2

API_BASE = os.environ["OZLOVILKA_API_BASE"].rstrip("/")
MANAGER_TOKEN = os.environ["ANDROID_MANAGER_TOKEN"]
INSTANCE_ID = os.environ["ANDROID_INSTANCE_ID"]
ADB_SERIAL = os.environ["ADB_SERIAL"]
PACKAGE = "ru.ozon.hire"
POLL_SECONDS = 2
OTP_TIMEOUT_SECONDS = 150


def api(method: str, path: str, payload: dict | None = None) -> dict:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(
        API_BASE + path,
        data=data,
        method=method,
        headers={
            "Authorization": "Bearer " + MANAGER_TOKEN,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")[:200]
        raise RuntimeError(f"backend_http_{exc.code}: {body}") from exc


def has_main_screen(device) -> bool:
    for label in ("Смены", "Главная", "Профиль", "Расписание", "Мои смены"):
        if device(textContains=label).exists(timeout=0.15):
            return True
    return False


def click_first(device, labels: tuple[str, ...]) -> bool:
    for label in labels:
        target = device(text=label)
        if target.exists(timeout=0.25):
            target.click()
            time.sleep(0.35)
            return True
    return False


def prepare_phone_screen(device) -> bool:
    for _ in range(8):
        if device(resourceId=PACKAGE + ":id:inputEditText").exists(timeout=0.2):
            # If the country prefix is visible, this is the phone-entry step.
            if device(textMatches=r"\+\d{1,3}").exists(timeout=0.1) or device(text="Телефон").exists(timeout=0.1):
                return True
        if has_main_screen(device):
            return False
        click_first(device, ("Присоединиться", "Начать", "Далее", "Продолжить", "Разрешить", "Allow", "Пропустить"))
        time.sleep(0.3)
    return device(resourceId=PACKAGE + ":id:inputEditText").exists(timeout=0.5)


def enter_phone(device, phone: str) -> None:
    digits = re.sub(r"\D", "", phone)
    if len(digits) == 11 and digits[0] in "78":
        local = digits[1:]
    elif 10 <= len(digits) <= 15:
        local = digits
    else:
        raise RuntimeError("Неверный формат номера телефона")

    # The Ozon Job phone screen uses +7 for Russian numbers.
    prefix = device(resourceId=PACKAGE + ":id:codeTextView")
    if prefix.exists(timeout=0.2) and len(digits) == 11 and digits[0] in "78":
        if prefix.get_text().strip() != "+7":
            prefix.click()
            time.sleep(0.3)
            click_first(device, ("Россия", "Russia", "+7"))
    field = device(resourceId=PACKAGE + ":id:inputEditText")
    if not field.exists(timeout=1):
        field = device(className="android.widget.EditText")
    if not field.exists(timeout=1):
        raise RuntimeError("Не найдено поле номера в приложении Ozon Job")
    field.click()
    field.clear_text()
    field.set_text(local)
    device.press("back")
    if not click_first(device, ("Продолжить", "Далее", "Войти", "Получить код", "Получить звонок", "Отправить")):
        device.press("enter")


def wait_for_otp_screen(device, timeout: int = 45) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if device(textMatches=r"(?i).*превышено.*попыток.*").exists(timeout=0.1):
            raise RuntimeError("Ozon ограничил число попыток входа")
        if device(textMatches=r"(?i).*капч.*|.*подтвердите, что вы не робот.*").exists(timeout=0.1):
            raise RuntimeError("Ozon запросил дополнительную проверку в официальном приложении")
        if device(textMatches=r"(?i).*введите код.*|.*код отправлен.*|.*последние.*цифр.*|.*проверочный код.*").exists(timeout=0.2):
            return True
        if device(resourceId=PACKAGE + ":id:inputEditText").exists(timeout=0.2):
            if not device(text="+7").exists(timeout=0.1):
                return True
        if has_main_screen(device):
            return False
        click_first(device, ("Ввести код вручную", "Ввести код", "Другой способ", "СМС", "SMS"))
        time.sleep(0.5)
    return False


def wait_for_otp(job_id: str) -> str:
    deadline = time.monotonic() + OTP_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        result = api("GET", f"/internal/android/ozon-auth/{job_id}/otp")
        code = result.get("code")
        if code:
            return str(code)
        if result.get("state") in ("cancelled", "failed", "authenticated"):
            raise RuntimeError("Вход отменён или завершён")
        time.sleep(POLL_SECONDS)
    raise RuntimeError("Истекло время ожидания кода подтверждения")


def enter_otp(device, code: str) -> None:
    field = device(resourceId=PACKAGE + ":id:inputEditText")
    if not field.exists(timeout=1):
        field = device(className="android.widget.EditText")
    if field.exists(timeout=1):
        field.click()
        field.clear_text()
        field.set_text(code)
    else:
        device.send_keys(code)
    device.press("back")
    if not click_first(device, ("Продолжить", "Далее", "Подтвердить", "Войти", "Отправить")):
        device.press("enter")


def process_job(device, job: dict) -> None:
    job_id = str(job["jobId"])
    try:
        if has_main_screen(device):
            api("POST", f"/internal/android/ozon-auth/{job_id}/state", {"state": "authenticated"})
            return

        if not prepare_phone_screen(device):
            if has_main_screen(device):
                api("POST", f"/internal/android/ozon-auth/{job_id}/state", {"state": "authenticated"})
                return
            raise RuntimeError("Не удалось открыть форму входа Ozon Job")

        enter_phone(device, str(job["phone"]))
        if not wait_for_otp_screen(device):
            if has_main_screen(device):
                api("POST", f"/internal/android/ozon-auth/{job_id}/state", {"state": "authenticated"})
                return
            raise RuntimeError("Приложение не перешло к подтверждению номера")

        api("POST", f"/internal/android/ozon-auth/{job_id}/state", {"state": "otp_waiting"})
        code = wait_for_otp(job_id)
        enter_otp(device, code)

        deadline = time.monotonic() + 40
        while time.monotonic() < deadline:
            if has_main_screen(device):
                api("POST", f"/internal/android/ozon-auth/{job_id}/state", {"state": "authenticated"})
                return
            if device(textMatches=r"(?i).*неверн.*код.*|.*код.*истёк.*|.*попробуйте ещё раз.*").exists(timeout=0.1):
                raise RuntimeError("Ozon не принял код подтверждения")
            time.sleep(0.5)
        raise RuntimeError("Не удалось подтвердить вход в приложении")
    except Exception as exc:
        # Never include phone numbers, OTPs, cookies, or tokens in logs/status.
        safe_message = str(exc)[:160]
        api("POST", f"/internal/android/ozon-auth/{job_id}/state", {
            "state": "failed",
            "message": safe_message,
        })


def main() -> None:
    device = u2.connect(ADB_SERIAL)
    device.implicitly_wait(1)
    device.app_start(PACKAGE)
    print("OZLOVILKA screenless Ozon Job worker started")
    while True:
        try:
            result = api("GET", f"/internal/android/instances/{INSTANCE_ID}/ozon-auth/next")
            job = result.get("job")
            if job:
                process_job(device, job)
            else:
                time.sleep(POLL_SECONDS)
        except KeyboardInterrupt:
            break
        except Exception as exc:
            print("Worker loop error:", str(exc)[:160])
            time.sleep(5)


if __name__ == "__main__":
    main()
