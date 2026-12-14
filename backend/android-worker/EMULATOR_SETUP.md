# One Android Emulator on a Linux host

This is a manual, one-device bring-up procedure. It does not create cloud VMs and cannot be run from an iPhone or GitHub Pages.

## VPS prerequisites
- Ubuntu 24.04 or another supported 64-bit Linux distribution.
- KVM exposed to the guest: `/dev/kvm` must exist and be accessible to the service user.
- For a nested VM, the provider must explicitly support nested virtualization. A normal VPS with KVM as its own hypervisor is not automatically enough to expose KVM inside the guest.
- Start with one emulator only. Do not estimate 500 concurrent emulators from this test.

## Install host packages (Ubuntu)
```bash
sudo apt update
sudo apt install -y openjdk-17-jre-headless unzip curl qemu-kvm libvirt-daemon-system libvirt-clients
sudo usermod -aG kvm,libvirt "$USER"
```
Log out and back in after changing groups. Confirm:
```bash
ls -l /dev/kvm
` ` `
```
If `/dev/kvm` does not exist, stop. Do not try to emulate KVM in software for this test.

## Install Android command-line tools
Download the current Linux command-line tools from the official Android developer site:
https://developer.android.com/studio#command-line-tools-only

Unpack them under `$HOME/Android/Sdk/cmdline-tools/latest` so that `sdkmanager` and `avdmanager` are in:
`$HOME/Android/Sdk/cmdline-tools/latest/bin`

Add these paths to your shell profile:
```bash
export ANDROID_HOME="$HOME/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator"
```
Then accept Android SDK licenses:
```bash
yes | sdkmanager --licenses
```

## Create one test AVD
From this directory:
```bash
chmod +x create-avd.sh
./create-avd.sh
```
Defaults: Android API 35, Google Play x86_64 image, AVD name `ozlovilka-test`. These can be overridden with environment variables.

Start the emulator:
```bash
emulator -avd ozlovilka-test -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect
```
In another shell:
```bash
adb devices
adb -s emulator-5554 get-state
```

## Connect the host agent
Set `ADB_SERIAL=emulator-5554` and the other values from `../android-worker/.env.example`. The backend must already be deployed over HTTPS and have the same strong `ANDROID_MANAGER_TOKEN`.

## Important
- This is a technical smoke test only. It does not install Ozon Job or automate login/booking.
- Install and use apps only through their official distribution and permitted workflows.
- Do not bypass app integrity checks, CAPTCHA, anti-bot controls, queues, or service limits.
- Do not expose ADB over the public internet. Keep it bound locally or behind a private network.
- A Google Play system image may require additional setup and may not be accepted by every app. This must be tested on the actual host before scaling.
