import AppKit
import ServiceManagement
import Sparkle
import SwiftUI

/// Sparkle, when the bundle carries the release key (`scripts/app.ts`, `LIFE_SPARKLE_KEY`): a build without one never
/// looks for updates. Started once the helper answered, so his `updateChecks` setting decides, never Sparkle's own ask.
@MainActor let updates: SPUStandardUpdaterController? = {
  let key = Bundle.main.object(forInfoDictionaryKey: "SUPublicEDKey") as? String ?? ""
  return key.isEmpty
    ? nil : SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: nil, userDriverDelegate: nil)
}()

/// The menu-bar app: starts Life when it launches (at login too), shows what needs him in its menu (`MenuBar`), and
/// opens setup by itself while Life isn't set up or no phone is paired.
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
  let supervisor = Supervisor()

  func applicationDidFinishLaunching(_ notification: Notification) {
    Task {
      await supervisor.start()
      // His setting, read at launch; it overwrites a "no" Sparkle stored before. No answer from the helper: no checks.
      if let updateChecks = supervisor.info?.updateChecks {
        updates?.updater.automaticallyChecksForUpdates = updateChecks
        updates?.startUpdater()
      }
      // His `openAtLogin`, applied at launch: Life opens at login while it is on.
      if let openAtLogin = supervisor.info?.openAtLogin {
        if openAtLogin {
          try? SMAppService.mainApp.register()
        } else {
          try? await SMAppService.mainApp.unregister()
        }
      }
      if supervisor.info?.started != true || supervisor.info?.phonePaired != true {
        SetupWindow.show(supervisor: supervisor)
      }
    }
  }

  /// A Mac step opened from his phone, Ask Life or the terminal (`openMacStep`, `host/mac-steps.ts`):
  /// `life-setup://<page>` opens setup's window at that page, where he takes the key or sign-in.
  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls where url.scheme == "life-setup" {
      SetupWindow.show(supervisor: supervisor, step: url.host)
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
      MenuBarIcon(broken: supervisor.integrations.contains { $0.state == .broken })
    }
    .menuBarExtraStyle(.window)
  }
}
