#!/usr/bin/env python3
"""Adds the "share to B.E.T.A." feature to the generated android/ project.

Run from the repo root after `npx cap add android` / `npx cap sync android`.
Copies the Java files into the app's package and adds the share intent-filters
to the manifest. Safe to run more than once.
"""
import json, os, re, sys

root = os.getcwd()
cfg = json.load(open(os.path.join(root, "capacitor.config.json"), encoding="utf-8"))
pkg = cfg.get("appId", "com.beta.app")
manifest = os.path.join(root, "android/app/src/main/AndroidManifest.xml")
if not os.path.exists(manifest):
    sys.exit("No android manifest found: run `npx cap add android` first.")

# 1. Java files
dest = os.path.join(root, "android/app/src/main/java", *pkg.split("."))
os.makedirs(dest, exist_ok=True)
here = os.path.dirname(os.path.abspath(__file__))
for name in ("ShareTargetPlugin.java", "MainActivity.java"):
    src = open(os.path.join(here, name), encoding="utf-8").read().replace("__PACKAGE__", pkg)
    open(os.path.join(dest, name), "w", encoding="utf-8").write(src)
    print("wrote", os.path.join(dest, name))

# 2. Manifest
m = open(manifest, encoding="utf-8").read()
if "WRITE_EXTERNAL_STORAGE" not in m:      # only needed on Android 9 and older, to save downloads
    perm = '    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />\n'
    i = m.index("<application")
    m = m[:i] + perm + "\n    " + m[i:]
    open(manifest, "w", encoding="utf-8").write(m)
    print("Storage permission (old Android only) added.")
# Live voice: the web view only hands the microphone to a page when BOTH of these are declared (Capacitor asks for both).
for name in ("RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS"):
    if "android.permission." + name not in m:
        perm = '    <uses-permission android:name="android.permission.%s" />\n' % name
        i = m.index("<application")
        m = m[:i] + perm + "\n    " + m[i:]
        open(manifest, "w", encoding="utf-8").write(m)
        print(name, "permission added.")
if "android.intent.action.SEND" in m:
    print("Share filters already present.")
else:
    filters = (
        '            <intent-filter>\n'
        '                <action android:name="android.intent.action.SEND" />\n'
        '                <category android:name="android.intent.category.DEFAULT" />\n'
        '                <data android:mimeType="text/plain" />\n'
        '                <data android:mimeType="image/*" />\n'
        '                <data android:mimeType="application/pdf" />\n'
        '            </intent-filter>\n'
        '            <intent-filter>\n'
        '                <action android:name="android.intent.action.SEND_MULTIPLE" />\n'
        '                <category android:name="android.intent.category.DEFAULT" />\n'
        '                <data android:mimeType="image/*" />\n'
        '            </intent-filter>\n')
    pat = re.compile(r'(<activity\b[^>]*android:name="(?:\.MainActivity|' + re.escape(pkg) + r'\.MainActivity)"[^>]*?)(/?>)', re.S)
    mo = pat.search(m)
    if not mo:
        sys.exit("MainActivity element not found in the manifest.")
    start, tag_end, selfclose = mo.start(1), mo.end(1), mo.group(2)
    head = mo.group(1)
    if "android:launchMode" in head:
        head = re.sub(r'android:launchMode="[^"]*"', 'android:launchMode="singleTask"', head)
    else:
        head += '\n            android:launchMode="singleTask"'
    if selfclose == "/>":
        m = m[:start] + head + ">\n" + filters + "        </activity>" + m[mo.end():]
    else:
        close = m.index("</activity>", mo.end())
        m = m[:start] + head + ">" + m[mo.end():close] + filters + "        " + m[close:]
    open(manifest, "w", encoding="utf-8").write(m)
    print("Share filters added.")
