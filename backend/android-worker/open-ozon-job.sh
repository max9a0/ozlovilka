#!/usr/bin/env bash
set -euo pipefail

ADB_BIN="${ADB_PATH:-adb}"
SERIAL="${ADB_SERIAL:-}"
PACKAGE_ID="ru.ozon.hire"

ADB=("$ADB_BIN")
if [[ -n "$SERIAL" ]]; then ADB+=("-s" "$SERIAL"); fi

if ! "${ADB[@]}" get-state >/dev/null 2>&1; then
  echo "ERROR: Android device is not connected to ADB."
  exit 2
fi

if ! "${ADB[@]}" shell pm path "$PACKAGE_ID" >/dev/null 2>&1; then
  echo "NOT_INSTALLED: Ozon Job ($PACKAGE_ID) is not installed."
  echo "Install the official Ozon Job app from an official store on this Android device."
  echo "Official download page: https://www.ozon.ru/app/ozon_job"
  exit 3
fi

echo "INSTALLED: Ozon Job package $PACKAGE_ID"
"${ADB[@]}" shell monkey -p "$PACKAGE_ID" -c android.intent.category.LAUNCHER 1 >/dev/null
echo "LAUNCHED: Ozon Job is open."
echo "Complete phone/SMS verification yourself in the official app UI."
