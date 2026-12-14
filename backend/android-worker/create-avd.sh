#!/usr/bin/env bash
set -euo pipefail

# Creates one Android Virtual Device on a Linux host with working KVM.
# Run as the normal user that will own the emulator; do not run as root.

ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
ANDROID_API="${ANDROID_API:-35}"
ANDROID_IMAGE="${ANDROID_IMAGE:-google_apis_playstore}"
ANDROID_ABI="${ANDROID_ABI:-x86_64}"
AVD_NAME="${AVD_NAME:-ozlovilka-test}"
DEVICE_PROFILE="${DEVICE_PROFILE:-pixel_6}"

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "This script requires Linux." >&2
  exit 1
fi

if [[ ! -e /dev/kvm ]]; then
  echo "KVM device /dev/kvm is missing. Enable hardware virtualization/nested virtualization with the VPS provider first." >&2
  exit 2
fi

if ! command -v adb >/dev/null 2>&1 || ! command -v emulator >/dev/null 2>&1 || ! command -v sdkmanager >/dev/null 2>&1 || ! command -v avdmanager >/dev/null 2>&1; then
  echo "Missing Android SDK tools. Install Android command-line tools, platform-tools, emulator, and cmdline-tools; then add their bin directories to PATH." >&2
  exit 3
fi

export ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"

sdkmanager "platform-tools" "emulator" "system-images;android-${ANDROID_API};${ANDROID_IMAGE};${ANDROID_ABI}"

if ! avdmanager list avd | grep -q "Name: ${AVD_NAME}"; then
  printf "no\n" | avdmanager create avd \
    --name "${AVD_NAME}" \
    --package "system-images;android-${ANDROID_API};${ANDROID_IMAGE};${ANDROID_ABI}" \
    --device "${DEVICE_PROFILE}"
fi

emulator -accel-check
echo "AVD ${AVD_NAME} is ready."
echo "Start it with:"
echo "emulator -avd ${AVD_NAME} -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect"
