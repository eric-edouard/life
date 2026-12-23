# Life's brand files

The one folder to change Life's mark from. The rules are in [docs/brand.md](../../docs/brand.md).

## Resize the L

1. Change `--mark-scale` in [tokens.css](tokens.css).
2. Run `bun scripts/gen/draw-life-l.ts` on a Mac with Xcode (`brew install librsvg imagemagick`).
3. Commit everything it wrote. `bun test scripts/gen/life-l.test.ts` fails if a copy is stale.

A new shape is the same steps from [life-l.svg](life-l.svg). One place alone moves in `PLACEMENTS`
([life-l.ts](../../scripts/gen/life-l.ts)).

## Every place the L is drawn

Platforms want their files in their own folders, so these are generated there. Never edit one.

| Where it shows | File | |
| --- | --- | --- |
| iPhone and Watch app icon, notifications | [`AppIcon.icon`](../../apps/ios/Life/AppIcon.icon/Assets/glyph.svg) | <img src="app-icon-180.png" width="48" alt=""> |
| iPhone install page | [`app-icon-180.png`](app-icon-180.png), [`app-icon-512.png`](app-icon-512.png) | <img src="app-icon-180.png" width="48" alt=""> |
| iPhone launch screen | [`LaunchL`](../../apps/ios/Life/Marks.xcassets/LaunchL.imageset) | <img src="../../apps/ios/Life/Marks.xcassets/LaunchL.imageset/launch-l-light@3x.png" width="30" alt=""> |
| iPhone controls (Lock Screen, Control Center) | [`life.mark.svg`](../../apps/ios/Shared/ProviderMarks.xcassets/life.mark.symbolset/life.mark.svg) | the L as a symbol |
| iPhone Life tab | [`tab.life.svg`](../../apps/ios/Life/Marks.xcassets/tab.life.imageset/tab.life.svg) | <img src="../../apps/ios/Life/Marks.xcassets/tab.life.imageset/tab.life.svg" width="30" alt=""> |
| Inside the iPhone app: onboarding, Hey Life, the share sheet, widgets | [`LifeLMark.swift`](../../apps/ios/LifeUI/LifeLMark.swift), as `Glyph(.life)` | |
| Android launcher | [`ic_launcher_foreground.xml`](../../apps/android/app/src/main/res/drawable/ic_launcher_foreground.xml) | |
| Android notification | [`ic_mark.xml`](../../apps/android/app/src/main/res/drawable/ic_mark.xml) | |
| Mac app icon: Finder, Dock, dialogs | [`app.svg`](../icon/app.svg), drawn from `icon.svg` into `Life.icns` by [packaging](../../scripts/packaging/app.ts) | <img src="../icon/icon.svg" width="48" alt=""> |
| Mac menu bar | `life-l.pdf`, drawn from [`life-l.svg`](life-l.svg) by packaging; its flag dot in [`LifeLSize.swift`](../../apps/mac/Sources/LifeApp/LifeLSize.swift) | |
| Mac setup window | the same PDF, sized by `LifeLSize.swift` | |
| Windows tray, `life.exe` and `Setup.exe` | [`tray.ico`](../../apps/server/src/host/windows/tray.ico), [`tray-broken.ico`](../../apps/server/src/host/windows/tray-broken.ico) | |
| Windows setup page | [`setup.css`](../../apps/server/src/host/windows/setup/setup.css), reads `--mark-scale` itself | |
| Windows app window | [`overview.css`](../../apps/server/src/host/windows/overview/overview.css), reads `--mark-scale` itself | |
| Life's connector in Claude and ChatGPT | [`icon.svg`](../icon/icon.svg), [`icon-512.png`](../icon/icon-512.png) | <img src="../icon/icon-512.png" width="48" alt=""> |
| The designs web app | [`apps/design/public`](../../apps/design/public) | <img src="../../apps/design/public/icon-192.png" width="48" alt=""> |

The "Life" wordmark ([life.svg](life.svg)) sits in no container and keeps its own size.
