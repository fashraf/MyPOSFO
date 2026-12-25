"""Check-up of the Android app (the APKs people install), straight from the files: which server it opens, how it is
signed, whether it can be debugged or talk unencrypted to the internet, its permissions and the oldest Android it
runs on. Uses the Android SDK's aapt2 and apksigner (present on GitHub's ubuntu runners)."""
from __future__ import annotations

import glob, os, re, subprocess, zipfile
from pathlib import Path

from .common import Check, Result

C = {c.id: c for c in [
    Check("APP-MAJ-01", "Major", "Device", "The app opens the wrong server",
          "The address built into the app (POS_URL)", "Search the app's code for the expected https address",
          "Production APKs open the production address; staging APKs never do",
          "MyPOSFO · .github/workflows/android-app.yml (server input, POS_URL_PRODUCTION variable)"),
    Check("APP-MOD-01", "Moderate", "Device", "The app can be debugged on any phone",
          "android:debuggable", "aapt2 dump badging", "Not debuggable",
          "App · android/app/build.gradle (release build type)"),
    Check("APP-MOD-02", "Moderate", "Device", "The app may send data unencrypted over the internet",
          "usesCleartextTraffic / network security config", "aapt2 dump xmltree AndroidManifest.xml",
          "Cleartext only to the till itself (localhost) or not at all",
          "App · android/app/src/main/AndroidManifest.xml, res/xml/network_security_config.xml"),
    Check("APP-MOD-03", "Moderate", "Device", "The APKs are not signed with the release key",
          "Signing certificate of each APK", "apksigner verify --print-certs",
          "The same release certificate as ANDROID_CERT_SHA256 (updates install over each other)",
          "MyPOSFO · secrets ANDROID_KEYSTORE_B64 / ANDROID_KEYSTORE_PASSWORD / ANDROID_KEY_ALIAS"),
    Check("APP-MOD-04", "Moderate", "Device", "The app does not install on SUNMI V2 (Android 7.1)",
          "minSdkVersion", "aapt2 dump badging", "minSdk 25 or lower", "App · android/app/build.gradle minSdkVersion"),
    Check("APP-MIN-01", "Minor", "Device", "The app asks for permissions it does not need",
          "Requested permissions", "aapt2 dump permissions", "Only network, printer/Bluetooth, camera (QR), notifications, wake",
          "App · AndroidManifest.xml and plugins"),
]}

ALLOWED = {"INTERNET", "ACCESS_NETWORK_STATE", "ACCESS_WIFI_STATE", "CHANGE_WIFI_STATE", "BLUETOOTH", "BLUETOOTH_ADMIN",
           "BLUETOOTH_CONNECT", "BLUETOOTH_SCAN", "CAMERA", "VIBRATE", "WAKE_LOCK", "FOREGROUND_SERVICE",
           "RECEIVE_BOOT_COMPLETED", "POST_NOTIFICATIONS", "REQUEST_INSTALL_PACKAGES", "DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"}


def tool(name):
    home = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT") or ""
    found = sorted(glob.glob(f"{home}/build-tools/*/{name}"))
    return found[-1] if found else None


def sh(*a):
    return subprocess.run(a, capture_output=True, text=True, timeout=120).stdout


def run(apks: list[Path], expected_url: str, other_urls: list[str], release_cert: str | None) -> list[Result]:
    aapt2, signer = tool("aapt2"), tool("apksigner")
    res: dict[str, list[str]] = {k: [] for k in C}
    certs = {}
    if not apks:
        return [Result(C[k], "skip", "No APK to check.") for k in C]
    for apk in apks:
        name = apk.name
        with zipfile.ZipFile(apk) as z:
            blob = b"".join(z.read(n) for n in z.namelist() if n.endswith("libapp.so") or n.endswith(".js") and "assets/web" in n)
        if expected_url.encode() not in blob:
            res["APP-MAJ-01"].append(f"{name}: {expected_url} not found")
        for u in other_urls:
            if u and u.encode() in blob and u != expected_url:
                res["APP-MAJ-01"].append(f"{name}: also contains {u}")
        if aapt2:
            badging = sh(aapt2, "dump", "badging", str(apk))
            if "application-debuggable" in badging:
                res["APP-MOD-01"].append(name)
            m = re.search(r"sdkVersion:'(\d+)'", badging)
            if m and int(m.group(1)) > 25:
                res["APP-MOD-04"].append(f"{name}: minSdk {m.group(1)}")
            perms = set(re.findall(r"uses-permission: name='android\.permission\.([A-Z_]+)'", badging))
            extra = sorted(p for p in perms if p not in ALLOWED)
            if extra:
                res["APP-MIN-01"].append(f"{name}: {', '.join(extra)}")
            manifest = sh(aapt2, "dump", "xmltree", "--file", "AndroidManifest.xml", str(apk))
            if re.search(r"usesCleartextTraffic.*=(true|0xffffffff)", manifest) and "networkSecurityConfig" not in manifest:
                res["APP-MOD-02"].append(f"{name}: cleartext allowed to every address")
        if signer:
            out = sh(signer, "verify", "--print-certs", str(apk))
            m = re.search(r"SHA-256 digest: ([0-9a-f]+)", out)
            certs[name] = m.group(1) if m else "unsigned"
    if certs:
        distinct = set(certs.values())
        if release_cert and any(c != release_cert.lower() for c in distinct):
            res["APP-MOD-03"].append("Not the release key: " + ", ".join(f"{n} {c[:12]}…" for n, c in certs.items()))
        elif not release_cert:
            res["APP-MOD-03"].append("No release key yet (debug-signed: " + ", ".join(sorted(c[:12] + "…" for c in distinct)) +
                                     "). Updates over an older build fail until the release key is added.")
    out = []
    for k, chk in C.items():
        if k in ("APP-MOD-01", "APP-MOD-02", "APP-MOD-04", "APP-MIN-01") and not aapt2:
            out.append(Result(chk, "skip", "aapt2 not found (Android SDK build-tools).")); continue
        if k == "APP-MOD-03" and not signer:
            out.append(Result(chk, "skip", "apksigner not found.")); continue
        problems = res[k]
        r = Result(chk, "fail" if problems else "pass", "; ".join(problems[:4]) if problems else f"{len(apks)} APK(s): OK.")
        if k == "APP-MOD-03" and problems and not release_cert:
            r.extra["owner_action"] = "Add the Android release key secrets in MyPOSFO (guide, section J)."
        out.append(r)
    return out
