# apps/android

Reference: Life's Android app (Kotlin, Jetpack Compose, Android 13 / API 33+).

Three tabs once paired — **Life** (Ask Life thread + owner-request cards), **Messaging** (chats, sends, marks, read receipts) and **Search** (anything but his chats) — plus background Omi pendant capture over Bluetooth to the voice server. First-class phone twin of `apps/ios/`.

| Path | What it holds |
| --- | --- |
| `app/src/main/kotlin/com/ericedouard/life/` | Root (`App.kt`, `MainActivity.kt`, `Store.kt`, `Pairing.kt`, `ReadCache.kt`) and one package per feature (`thread`, `cards`, `messaging`, `onboarding`, `pendant`, `voice`, `settings`, `people`, `matters`, `evidence`, `signin`, `files`, `share`, `update`, `push`, `screen`, `dictation`, `location`, `home`, `blocks`, `sealedpage`). |
| `.../answers/`, `.../shell/`, `.../toasts/`, `.../ui/` | Owner-request answer rules, tab/page navigation, single `ToastHost`, design tokens and shared UI. |
| `.../connector/`, `.../maclink/`, `.../connection/`, `.../pairing/` | MCP/OAuth transport (`LifeAPI`), iroh Mac link, connection checks, pairing flow. |
| `release/` | Release verification scripts (`release/try.sh`) and ProGuard/minification checks. |

## Quick commands

- Unit tests & debug APK: `cd apps/android && ./gradlew testDebugUnitTest assembleDebug`
- Install on device: `adb install -r app/build/outputs/apk/debug/app-debug.apk`
- Full rules, shell invariants, and test notes: [AGENTS.md](AGENTS.md).
