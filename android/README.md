# Android app

A thin shell (Trusted Web Activity) that opens the dashboard full screen.
The app shows the live website, so **dashboard changes need no new app release**.
Only rebuild when something in this folder changes (name, icon, version).

## Change something

| What | Where |
|---|---|
| App name, website address, colours, version | `gradle.properties` (one place) |
| Icon (web + Android) | edit `../brand/icon.svg`, then `python tools/make_icons.py` |

## Build (Android Studio)

1. **File › Open** → choose this `android` folder. If it asks to create the Gradle wrapper, say yes.
2. Wait for "Gradle sync" to finish.
3. **Run ▶** to try it on a phone or emulator.
4. For Google Play: **Build › Generate Signed App Bundle**, create a new key store.
   Keep the `.jks` file and its passwords safe and private; never commit them
   (`.gitignore` blocks them). Losing the key means you can't update the app.

## Full screen (no address bar)

Android checks that the website trusts the app. That needs
`https://itemancer.github.io/.well-known/assetlinks.json`, which is
`docs/.well-known/assetlinks.json` in this repo (the Pages workflow uploads hidden
folders for it). It lists the app's SHA-256 signing fingerprint (Play Console ›
App integrity, or `keytool -list -v -keystore your.jks`), for the current package and the
old one:

```json
[{"relation": ["delegate_permission/common.handle_all_urls"],
  "target": {"namespace": "android_app", "package_name": "io.github.itemancer.app",
             "sha256_cert_fingerprints": ["AA:BB:...your fingerprint..."]}}]
```

Until then the app works, with a small address bar at the top.
