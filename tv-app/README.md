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
`local.properties`). The APK people install is `public/tv/hive-tv.apk`,
served at `/tv/app.apk`. To ship a new build, sign it with the household's
key (kept privately in the Hive project's files, `hive-tv/signing/`, never in
this repository) and copy it there:

    HIVE_TV_KEYSTORE=…/hive-tv.keystore HIVE_TV_KEYSTORE_PASSWORD=… ./gradlew assembleRelease
    cp app/build/outputs/apk/release/app-release.apk ../public/tv/hive-tv.apk

Every build must use that same key, or it won't install over the old one.
The workflow `.github/workflows/tv-app.yml` only checks that it still builds.
