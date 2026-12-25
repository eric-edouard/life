import AppKit
import Foundation
import LifeAppWire
import LifeSettingsCore
import LifeWire
import SwiftUI
import Testing
@testable import LifeApp

/// Where the pictures go; none are drawn without it. Outside the suite: its own condition can't read one of its members.
nonisolated private let pictureFolder: String? = ProcessInfo.processInfo.environment["LIFE_CAPTURE_OVERVIEW_DIR"]

/// The built window in every state of `docs/design/2026-12-22-computer-overview/reference/`, under the same names, to
/// lay beside those pictures. Written only when `LIFE_CAPTURE_OVERVIEW_DIR` names a folder outside the repo.
@MainActor
@Suite("Overview pictures", .serialized, .enabled(if: pictureFolder != nil))
internal struct OverviewPictures {
    internal struct Pose: Sendable, CustomTestStringConvertible {
        let name, fixture: String
        var selected: String?
        var act: (@MainActor @Sendable (FakeOverview) async throws -> Void)?
        var testDescription: String { name }
    }

    nonisolated private static let panels: [Pose] =
        ["agents", "ai", "backup", "computer", "linkedin", "memory", "phone-app", "voice", "whatsapp"].map {
            (id: String) in
            Pose(name: "panel-\(id)", fixture: "all-good", selected: id)
        }

    nonisolated internal static let poses: [Pose] =
        [
            Pose(name: "map", fixture: "all-good"), Pose(name: "new", fixture: "new"),
            Pose(name: "everything", fixture: "everything"), Pose(name: "stopped", fixture: "source-stopped"),
            Pose(name: "backup-stopped", fixture: "backup-stopped", selected: "backup"),
            Pose(name: "everything-gmail", fixture: "everything", selected: "gmail"),
            Pose(name: "stopped-gmail", fixture: "source-stopped", selected: "gmail"),
            Pose(name: "everything-computer", fixture: "everything", selected: "computer"),
            Pose(name: "everything-ai", fixture: "everything", selected: "ai"),
            Pose(name: "everything-messenger", fixture: "everything", selected: "messenger"),
            Pose(name: "everything-phone-app", fixture: "everything", selected: "phone-app"),
            Pose(name: "stopped-backup", fixture: "source-stopped", selected: "backup"),
            Pose(name: "setup-end", fixture: "all-good"),
            Pose(name: "starting", fixture: "all-good"),
            Pose(name: "activity", fixture: "all-good") { fake in
                fake.pages[OverviewHost.activityPath(.all, cursor: nil)] = .success(
                    try FakeOverview.fixture("activity"))
                fake.model.showsActivity = true
                fake.model.readMoreActivity()
            },
            Pose(name: "screen-today", fixture: "everything", selected: "computer") { fake in
                fake.replies["computer-screen today"] = (0, try FakeOverview.screenToday(now: .now), "")
                fake.model.openScreen()
                await FakeOverview.eventually("today is read") { fake.model.screen?.today != nil }
            },
            Pose(name: "screen-forget", fixture: "all-good", selected: "computer") { fake in
                fake.replies["computer-screen today"] = (0, try FakeOverview.screenToday(now: .now), "")
                fake.model.openScreen()
                await FakeOverview.eventually("today is read") { fake.model.screen?.today != nil }
                fake.model.screen?.choose(.hour)
            },
            Pose(name: "import", fixture: "all-good", selected: "claude") { try press("claude", in: $0) },
            Pose(name: "import-found", fixture: "all-good", selected: "chatgpt") { fake in
                let file = URL(filePath: "/made-up/chatgpt-export.zip")
                fake.replies["import \(file.path) --dry --source chatgpt"] = (0, found, "")
                try press("chatgpt", in: fake)
                #expect(fake.model.drop([file], for: "chatgpt"))
            },
        ]
        + panels

    nonisolated private static let found = """
        {"can":"import","file":"chatgpt-export.zip","known":530,"new":212,"source":"chatgpt","usage":"About $0.90"}
        """

    private static func press(_ id: String, in fake: FakeOverview) throws {
        let node = try #require(fake.model.state?.node(id))
        fake.model.press(try #require(node.action?.does), on: node)
    }

    @Test("overview pictures", arguments: poses)
    internal func draws(pose: Pose) async throws {
        let folder = URL(filePath: try #require(pictureFolder))
        let fake = try FakeOverview(pose.fixture, end: pose.name == "setup-end" ? .connected : nil)
        // Starting: nothing has answered yet.
        if pose.name != "starting" { await fake.model.read() }
        fake.model.selected = pose.selected
        try await pose.act?(fake)
        for (theme, appearance) in [("dark", NSAppearance.Name.darkAqua), ("light", .aqua)] {
            // Its size is the view's own: a window with no screen to stand on shrinks what has none to one point.
            let view = NSHostingView(
                rootView: OverviewView(model: fake.model).frame(width: 1100, height: 818))
            let window = NSWindow.life(NSSize(width: 1100, height: 818))
            window.appearance = NSAppearance(named: appearance)
            window.contentView = view
            window.orderBack(nil)
            await RenderedSetupHarness.pump(view)
            try await Task.sleep(for: .milliseconds(700))
            await RenderedSetupHarness.pump(view)
            try RenderedSetupHarness.savePNG(of: view, to: folder.appending(path: "\(theme)-\(pose.name).png"))
            window.orderOut(nil)
        }
    }
}
