# The phone apps

Both apps show dreadlist.co.uk, so a change to the site reaches everyone's phone straight away, with no store review.
The code here is only what a web page can't do.

| | Android (`android/`) | iPhone (`ios/`) |
|---|---|---|
| What it is | A Trusted Web Activity: the site full screen in Chrome | A SwiftUI app around a web view |
| Needs | Android 7 or later | iOS 17 or later |
| Extras | Launcher shortcuts (Watch tonight, Plan, Watchlist), site links open in it | Watch tonight widget for the Home and Lock Screen, "What should I watch on Dread List" for Siri and Shortcuts, haptics, native sharing for calendar files and pictures |
| Offline | Yes, `docs/sw.js` | Yes, `docs/sw.js` (allowed by `WKAppBoundDomains`) |
| App id | `uk.co.dreadlist.app` | `uk.co.dreadlist.app` |

The iPhone widget works from tonight's five best picks, which the page hands to the app (`tellTonight` in `docs/app.js`)
whenever For you is open. They stay on the phone.

## Building

`.github/workflows/apps.yml` builds both on every change here, runs the iPhone tests, and opens each app on a simulator
or emulator. Downloads and screenshots are under the run's Artifacts for two weeks. `app-debug.apk` installs straight
onto an Android phone.

On a Mac, for the iPhone app: `brew install xcodegen`, then `cd apps/ios && xcodegen && open DreadList.xcodeproj`. The
Xcode project, `Info.plist` files and entitlements are made from `project.yml`, so edit that rather than them.
For Android: open `apps/android` in Android Studio, or run `./gradlew assembleDebug`.

## Before either app can go in a store

1. **Streaming data.** `refresh.py` uses JustWatch's unofficial API. That needs replacing with a licensed source, or
   permission, before a store release: both stores can ask for proof that an app may use the data it shows.
2. **Reporting and blocking.** Public profiles and shared lists let people see names others choose, so the stores
   expect a way to report and block.

## Android: getting it on the Play Store

1. Open a [Play Console](https://play.google.com/console) account and create the app as `uk.co.dreadlist.app`.
2. Make an upload key and keep it somewhere safe. It must never be committed (`.gitignore` covers `*.jks`):
   `keytool -genkeypair -keystore upload.jks -alias upload -keyalg RSA -keysize 4096 -validity 10000`
3. Add four repository secrets: `ANDROID_KEYSTORE_BASE64` (`base64 -w0 upload.jks`), `ANDROID_KEYSTORE_PASSWORD`,
   `ANDROID_KEY_ALIAS` (`upload`) and `ANDROID_KEY_PASSWORD`.
4. Run the Phone apps workflow by hand (Actions > Phone apps > Run workflow). Upload its `.aab` to a testing track.
5. Copy the SHA-256 fingerprint of the **app signing key** from Play Console (Test and release > App integrity) into
   `ANDROID_CERTS` in `wrangler.jsonc`. Until then the app shows an address bar and passkeys won't work in it. Never
   put a debug key's fingerprint there: anyone can make one.

## iPhone: getting it on the App Store

1. Join the [Apple Developer Program](https://developer.apple.com/programs/).
2. Put your ten-character team id in `DEVELOPMENT_TEAM` in `ios/project.yml`, and `<team id>.uk.co.dreadlist.app` in
   `APPLE_APP_ID` in `wrangler.jsonc`. That makes passkeys and site links work in the app. Until then, sign in with a
   code from a signed-in device.
3. In Xcode: Product > Archive, then Distribute App to send it to TestFlight.
