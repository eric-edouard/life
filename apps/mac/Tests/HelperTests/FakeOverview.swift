import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI
import Testing
@testable import LifeApp

/// A made-up host for the overview: it answers from `fixtures/overview` and records what each button did.
@MainActor
internal final class FakeOverview {
    nonisolated internal static let states = ["all-good", "new", "everything", "source-stopped", "backup-stopped"]

    internal static func fixture<T: Decodable>(_ name: String) throws -> T {
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/overview/\(name).json").standardized
        return try JSONDecoder.life().decode(T.self, from: Data(contentsOf: file))
    }

    /// A made-up day on this Mac's screen that ends `now`: what `life computer-screen today` prints.
    nonisolated internal static func screenToday(now: Date) throws -> String {
        let seen: [(minutes: Double, app: String, name: String, title: String)] = [
            (4, "com.apple.Safari", "Safari", "Tyres for a 28 inch wheel"),
            (9, "com.apple.mail", "Mail", "Invoice from the garage"), (35, "com.apple.Notes", "Notes", "Hallway"),
            (50, "com.apple.Safari", "Safari", "Paint colours for the hallway"),
            (140, "com.apple.Safari", "Safari", "Train times to the lake"),
            (190, "com.apple.Photos", "Photos", "Autumn"), (320, "com.apple.mail", "Mail", "Keys for Saturday"),
            (350, "com.apple.Safari", "Safari", "Alder cabin, by the lake"),
        ]
        let marks = seen.map { one in
            [
                "app": one.app, "appName": one.name, "at": now.addingTimeInterval(-one.minutes * 60).ISO8601Format(),
                "title": one.title,
            ]
        }
        let apps: [[String: Any]] = [
            ["app": "com.apple.Safari", "excludedAs": NSNull(), "name": "Safari"],
            ["app": "com.apple.mail", "excludedAs": NSNull(), "name": "Mail"],
            ["app": "com.apple.Notes", "excludedAs": NSNull(), "name": "Notes"],
            ["app": "com.apple.Photos", "excludedAs": NSNull(), "name": "Photos"],
            ["app": "Diary", "excludedAs": "Diary", "name": "Diary"],
        ]
        let whole: [String: Any] = [
            "apps": apps, "count": marks.count, "from": now.addingTimeInterval(-8 * 3600).ISO8601Format(),
            "marks": marks,
        ]
        return try #require(String(bytes: JSONSerialization.data(withJSONObject: whole), encoding: .utf8))
    }

    internal var overview: Result<OverviewState, HelperReadFailure>
    internal var info: Info
    internal var pages: [String: Result<ActivityPage, HelperReadFailure>] = [:]
    internal var words: [String: Result<ActivityText?, HelperReadFailure>] = [:]
    internal var settingsView: Result<SettingsView, HelperReadFailure> = .failure(.unreachable)
    internal var settingsError: String?
    internal var replies: [String: Helper.CommandResult] = [:]
    internal var chosenExport: URL?
    internal var chosenFolder: URL?
    /// How many polls may still go round: a model waits here instead of on the clock.
    internal var ticks = 0

    internal private(set) var reads = 0
    internal private(set) var settingsReads = 0
    internal private(set) var settingChanges: [([SettingChangeRequest.Change], Bool)] = []
    internal private(set) var asked: [String] = []
    internal private(set) var ran: [String] = []
    internal private(set) var opened: [String] = []
    internal private(set) var signedIn: [String] = []
    internal private(set) var shown: [String] = []
    internal private(set) var activated = 0
    internal private(set) var voiceRefreshes = 0
    internal let supervisor: Supervisor
    internal let model: OverviewModel

    /// The closures alone, for a window that makes its own model.
    internal var host: OverviewHost { box.host }
    private let box = Box()
    private let suite = "test.overview.\(UUID().uuidString)"

    internal init(_ name: String, integrations: [Integration] = [], isPaired: Bool = true, end: OverviewNotice? = nil)
        throws
    {
        overview = .success(try Self.fixture(name))
        let first = try RenderedSetupHarness.makeInfo(started: true, paired: isPaired)
        info = first
        let box = box
        supervisor = Supervisor(
            readInfo: { .success(box.fake?.info ?? first) }, process: { _ in Process() },
            refreshVoice: {
                box.fake?.voiceRefreshes += 1
                return 0
            },
            readIntegrations: { _ in .success(integrations) },
            readHandoffs: { _, _, waitMs in
                if waitMs > 0 { try? await Task.sleep(for: .milliseconds(waitMs)) }
                return .success(ComputerHandoffsReply(handoffs: [], version: "0"))
            },
            handoffDelay: { _ in
                // instant in tests
            },
            runProcess: { _ in
                // no child process in tests
            })
        let defaults = try #require(UserDefaults(suiteName: suite))
        let setup = Setup(
            supervisor: supervisor,
            host: RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in box.fake?.run(args) ?? (1, "", "") })
        model = OverviewModel(
            supervisor: supervisor, host: box.host, setup: setup, imports: OverviewImports(), end: end)
        box.fake = self
    }

    /// The host's closures are made before the fake they answer from.
    @MainActor private final class Box {
        weak var fake: FakeOverview?

        var host: OverviewHost {
            OverviewHost(
                overview: { [self] in
                    fake?.reads += 1
                    return fake?.overview ?? .failure(.unreachable)
                },
                activity: { [self] layer, cursor in
                    let path = OverviewHost.activityPath(layer, cursor: cursor)
                    fake?.asked.append(path)
                    return fake?.pages[path] ?? .failure(.unreachable)
                },
                words: { [self] in fake?.words[OverviewHost.wordsPath($0, from: $1)] ?? .failure(.unreachable) },
                settings: { [self] in
                    fake?.settingsReads += 1
                    return fake?.settingsView ?? .failure(.unreachable)
                },
                changeSettings: { [self] changes, confirmed in
                    fake?.settingChanges.append((changes, confirmed))
                    return fake?.settingsError
                },
                run: { [self] in fake?.run($0) ?? (1, "", "") },
                open: { [self] in fake?.opened.append($0.absoluteString) },
                signIn: { [self] network, title, isServerMissing, done in
                    fake?.signedIn.append("\(network) \(title) \(isServerMissing)")
                    done()
                },
                showSetup: { [self] in fake?.shown.append($0) },
                chooseExport: { [self] in fake?.chosenExport },
                chooseRecordings: { [self] in fake?.chosenFolder },
                activate: { [self] in fake?.activated += 1 },
                sleep: { [weak self] _ in
                    while (self?.fake?.ticks ?? 1) == 0 { try await Task.sleep(for: .milliseconds(2)) }
                    self?.fake?.ticks -= 1
                })
        }
    }

    private func run(_ args: [String]) -> Helper.CommandResult {
        let words = args.joined(separator: " ")
        ran.append(words)
        return replies[words] ?? (0, "{}", "")
    }

    /// Waits for `isDone`, a few seconds at most.
    internal static func eventually(
        _ what: Comment, _ isDone: () -> Bool, at place: SourceLocation = #_sourceLocation
    ) async {
        for _ in 0..<1_000 {
            if isDone() { return }
            try? await Task.sleep(for: .milliseconds(5))
        }
        Issue.record(what, sourceLocation: place)
    }
}

/// The overview drawn in a window nobody sees, and what VoiceOver reads in one part of it.
@MainActor
internal struct DrawnOverview {
    internal let view: NSHostingView<OverviewView>
    internal let window: NSWindow

    internal init(_ model: OverviewModel, appearance: NSAppearance.Name = .darkAqua) {
        RenderedSetupHarness.launchAppOnce
        view = NSHostingView(rootView: OverviewView(model: model))
        view.sizingOptions = []
        window = NSWindow.life(NSSize(width: 1100, height: 818), resizable: true)
        window.appearance = NSAppearance(named: appearance)
        window.contentView = view
        window.orderBack(nil)
    }

    internal func close() { window.orderOut(nil) }
    internal func settle() async { await RenderedSetupHarness.pump(view) }

    internal func part(_ id: String) -> AnyObject? {
        RenderedSetupHarness.accessibilityTree(of: view).first { element in
            let own: String? = element.accessibilityIdentifier?()
            return own == id
        }
    }

    /// Everything said inside one part, and nowhere else.
    internal func words(in part: AnyObject) -> [String] {
        RenderedSetupHarness.accessibilityTree(of: part).flatMap { element -> [String] in
            // Other elements' values can be numbers: read as they are, then only text kept.
            let raw: Any? = element.accessibilityValue?()
            let value = raw as? String
            return [element.accessibilityLabel?(), element.accessibilityTitle?(), value]
                .compactMap(\.self).filter { !$0.isEmpty }
        }
    }

    internal func button(_ words: String, in part: AnyObject) -> AnyObject? {
        RenderedSetupHarness.accessibilityTree(of: part).first { element in
            element.accessibilityRole?() == .button
                && (element.accessibilityLabel?() == words || element.accessibilityTitle?() == words)
        }
    }

    /// A switch by its name: macOS reads it as a checkbox.
    internal func toggle(_ name: String, in part: AnyObject) -> AnyObject? {
        RenderedSetupHarness.accessibilityTree(of: part).first { element in
            element.accessibilityRole?() == .checkBox
                && (element.accessibilityLabel?() == name || element.accessibilityTitle?() == name)
        }
    }

    /// What VoiceOver says a switch is set to: a number or a word, by how macOS keeps it; nil when it says neither.
    internal func isOn(_ name: String, in part: AnyObject) -> Bool? {
        let raw: Any? = self.toggle(name, in: part)?.accessibilityValue?()
        if let number = raw as? NSNumber { return number.boolValue }
        return ["On": true, "Off": false][raw as? String ?? ""]
    }

    internal func press(_ words: String, in part: AnyObject) throws {
        let found = try #require(
            self.button(words, in: part) ?? self.toggle(words, in: part), "no \(words) button here")
        #expect(found.accessibilityPerformPress?() == true)
    }
}
