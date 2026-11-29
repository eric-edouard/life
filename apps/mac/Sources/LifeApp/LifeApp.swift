import AppKit
import Sparkle
import SwiftUI

/// Sparkle, when the bundle carries the release key (`scripts/app.ts`, `LIFE_SPARKLE_KEY`): a build without one never
/// looks for updates.
@MainActor let updates: SPUStandardUpdaterController? = {
  let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String ?? ""
  return key.isEmpty
    ? nil : SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: nil, userDriverDelegate: nil)
}()

/// The menu-bar app: starts Life when it launches (at login too), shows what needs him in its menu (`MenuBar`), and
/// opens setup by itself while Life isn't set up or no phone is paired.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  let supervisor = Supervisor()

  func applicationDidFinishLaunching(_ notification: Notification) {
    // Sparkle's updater starts with the app and lives as long as it: until now only the panel's menu held it.
    _ = updates
    Task {
      await supervisor.start()
      if supervisor.info?.started != true || supervisor.info?.phonePaired != true {
        SetupWindow.show(supervisor: supervisor)
      }
    }
  }
}

@main
struct LifeApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  private var supervisor: Supervisor { delegate.supervisor }

  var body: some Scene {
    MenuBarExtra {
      MenuBar(supervisor: supervisor)
    } label: {
      MenuBarIcon(broken: supervisor.integrations.contains { $0.state == "broken" })
    }
    .menuBarExtraStyle(.window)
  }
}
