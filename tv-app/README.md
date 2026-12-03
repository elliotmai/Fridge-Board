# Hive TV (Android TV app)

A tiny app (one Activity, no libraries) that opens Hive's TV page,
`https://hive.flyingdoublemranch.com/tv`, full screen on a Google TV,
Chromecast with Google TV, Fire TV or Android TV, keeps the screen awake,
reconnects when the network drops, and opens itself when the TV starts
(where the TV allows it). Everything on screen is the web page
(`src/hive/TV.jsx`), so it changes with normal Hive deploys; this app rarely
needs a new build.

## Install

- **Fire TV:** install *Downloader* from the Amazon store, allow it to install
  unknown apps (Settings, My Fire TV, Developer options), and enter
  `hive.flyingdoublemranch.com/tv/app.apk`.
- **Google TV / Chromecast:** turn on Developer options (Settings, System,
  About, click *Android TV OS build* seven times), allow unknown apps for a
  file manager or *Downloader*, and open the same address. Or from a computer:
  `adb connect <tv-ip> && adb install hive-tv.apk`.

Then open **Hive TV**. It asks for a screen code: on your phone, open Hive,
Settings, Household screen, *Add a household screen*, and type the code with
the remote. The TV signs in as the household, so it never shows anyone's
private work.

Remote: **Menu** reloads the page, **Back** leaves the app.

## Build

`./gradlew assembleRelease` (needs the Android SDK; set `sdk.dir` in
`local.properties`). To sign it, set `HIVE_TV_KEYSTORE` (path) and
`HIVE_TV_KEYSTORE_PASSWORD`. Every build must use the same key, or it won't
install over the last one.

The workflow `.github/workflows/tv-app.yml` builds it on every push to `main`
that touches `tv-app/`. With the repository secrets `HIVE_TV_KEYSTORE_B64`
(the keystore, base64) and `HIVE_TV_KEYSTORE_PASSWORD` set, it signs the APK
and puts it on the `tv-app` release; `/tv/app.apk` on Hive redirects there.
The key itself is never committed.
