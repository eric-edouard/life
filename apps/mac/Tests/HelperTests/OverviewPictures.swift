import AppKit
import Foundation
import LifeAppWire
import Testing
@testable import LifeApp

/// The built window in every state of `docs/design/2026-12-22-computer-overview/reference/`, under the same names, to
/// lay beside those pictures. Written only when `LIFE_CAPTURE_OVERVIEW_DIR` names a folder outside the repo.
@MainActor
@Suite("Overview pictures", .serialized, .enabled(if: OverviewPictures.folder != nil))
internal struct OverviewPictures {
    nonisolated fileprivate static let folder: String? =
        ProcessInfo.processInfo.environment["LIFE_CAPTURE_OVERVIEW_DIR"]

    internal struct Pose: Sendable, CustomTestStringConvertible {
        let name, fixture: String
        var selected: String?
        var act: (@MainActor @Sendable (FakeOverview) async throws -> Void)?
        var testDescription: String { name }
    }

    nonisolated private static let panels: [Pose] =
        ["agents", "ai", "backup", "linkedin", "memory", "phone-app", "voice", "whatsapp"].map {
            Pose(name: "panel-\($0)", fixture: "all-good", selected: $0)
        }

    nonisolated internal static let poses: [Pose] =
        [
            Pose(name: "map", fixture: "all-good"), Pose(name: "new", fixture: "new"),
            Pose(name: "everything", fixture: "everything"), Pose(name: "stopped", fixture: "source-stopped"),
            Pose(name: "backup-stopped", fixture: "backup-stopped", selected: "backup"),
            Pose(name: "everything-gmail", fixture: "everything", selected: "gmail"),
            Pose(name: "stopped-gmail", fixture: "source-stopped", selected: "gmail"),
            Pose(name: "setup-end", fixture: "all-good"),
            Pose(name: "activity", fixture: "all-good") { fake in
                fake.pages[OverviewHost.activityPath(.all, cursor: nil)] = .success(
                    try FakeOverview.fixture("activity"))
                fake.model.showsActivity = true
                fake.model.readMoreActivity()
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
        let folder = URL(filePath: try #require(Self.folder))
        let fake = try FakeOverview(pose.fixture, end: pose.name == "setup-end" ? .connected : nil)
        await fake.model.read()
        fake.model.selected = pose.selected
        try await pose.act?(fake)
        for (theme, appearance) in [("dark", NSAppearance.Name.darkAqua), ("light", .aqua)] {
            let drawn = DrawnOverview(fake.model, appearance: appearance)
            await drawn.settle()
            try await Task.sleep(for: .milliseconds(700))
            await drawn.settle()
            try RenderedSetupHarness.savePNG(
                of: drawn.view, to: folder.appending(path: "\(theme)-\(pose.name).png"))
            drawn.close()
        }
    }
}
