import Foundation
import Testing
@testable import LifeApp

@MainActor struct MacUpdatesTests {
    @Test("mac-updates-release-only: a local build or missing feed never offers the updater")
    func releaseConfiguration() throws {
        for (key, feed, expected) in [
            ("", "", false), ("", "https://example.test/feed", false), ("sample", "", false),
            ("sample", "http://example.test/feed", false), ("sample", "https://example.test/feed", true),
        ] {
            let folder = URL.temporaryDirectory.appending(path: UUID().uuidString + ".bundle")
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
            defer { try? FileManager.default.removeItem(at: folder) }
            let plist = try PropertyListSerialization.data(
                fromPropertyList: ["SUFeedURL": feed, "SUPublicEDKey": key], format: .xml, options: 0)
            try plist.write(to: folder.appending(path: "Info.plist"))
            let bundle = try #require(Bundle(url: folder))
            #expect((MacUpdates.release(in: bundle) != nil) == expected)
        }
    }

    @Test("mac-update-from-its-menu: a build that follows main asks its updater and shows the first line it says")
    func followsMain() async throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString + ".bundle")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        let script = folder.appending(path: "updater.sh")
        for (path, expected) in [("", false), ("/nowhere/updater.sh", false), (script.path, true)] {
            try Data("print \"Updating: $*\"; print more\n".utf8).write(to: script)
            let plist = try PropertyListSerialization.data(
                fromPropertyList: ["LifeMainUpdater": path], format: .xml, options: 0)
            let bundleFolder = folder.appending(path: UUID().uuidString + ".bundle")
            try FileManager.default.createDirectory(at: bundleFolder, withIntermediateDirectories: false)
            try plist.write(to: bundleFolder.appending(path: "Info.plist"))
            let bundle = try #require(Bundle(url: bundleFolder))
            #expect((MainUpdate.script(in: bundle) != nil) == expected)
        }
        #expect(await MainUpdate.ask(script) == "Updating: now mac")
        try Data("exit 1\n".utf8).write(to: script)
        #expect(await MainUpdate.ask(script) == "Life couldn’t check for updates. Try again.")
    }

    @Test("mac-updates-menu-discoverability: pending updates mark the menu bar icon and clear on session end")
    func menuDiscoverability() {
        #expect(!MenuBarIcon.isMarked(broken: false, hasUpdate: false))
        #expect(MenuBarIcon.accessibilityLabel(broken: false, hasUpdate: false) == "Life")
        #expect(MenuBarIcon.isMarked(broken: false, hasUpdate: true))
        #expect(MenuBarIcon.accessibilityLabel(broken: false, hasUpdate: true) == "Life: update available")
        #expect(MenuBarIcon.isMarked(broken: true, hasUpdate: false))
        #expect(MenuBarIcon.accessibilityLabel(broken: true, hasUpdate: false) == "Life: something needs you")
        #expect(MenuBarIcon.isMarked(broken: true, hasUpdate: true))
        #expect(MenuBarIcon.accessibilityLabel(broken: true, hasUpdate: true) == "Life: something needs you")

        let updates = MacUpdates()
        #expect(updates.supportsGentleScheduledUpdateReminders)
        #expect(!updates.hasUpdate)
        updates.noteUpdateAvailable()
        #expect(updates.hasUpdate)
        updates.standardUserDriverWillFinishUpdateSession()
        #expect(!updates.hasUpdate)
    }
}
