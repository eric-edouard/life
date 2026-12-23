import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import Testing
@testable import LifeApp

/// The window around the map: when it reads, what moves, what it says without an answer, and what is left once closed.
@MainActor
@Suite("Overview window", .serialized)
internal struct OverviewWindowTests {
    @Test("overview-reads-while-seen: every tick while it can be seen, never behind, and again when it comes back")
    internal func readsOnlyWhileSeen() async throws {
        let fake = try FakeOverview("all-good")
        fake.model.start()
        await FakeOverview.eventually("the first read") { fake.reads == 1 }
        fake.ticks = 2
        await FakeOverview.eventually("two more") { fake.reads == 3 }
        fake.model.stop()
        fake.ticks = 5
        try await Task.sleep(for: .milliseconds(60))
        #expect(fake.reads == 3)
        fake.ticks = 0
        fake.model.start()
        await FakeOverview.eventually("one at once") { fake.reads == 4 }
        fake.model.stop()
    }

    @Test("overview-arrivals: a dot only for a source that received something between two reads")
    internal func movesOnlyWhatArrived() async throws {
        func answer(_ change: (inout [String: Any]) -> Void) throws -> OverviewState {
            let file = URL(filePath: #filePath).deletingLastPathComponent()
                .appending(path: "../../../../fixtures/overview/all-good.json").standardized
            var whole = try #require(
                JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
            var sources = try #require(whole["sources"] as? [[String: Any]])
            change(&sources[0])
            whole["sources"] = sources
            return try JSONDecoder.life().decode(
                OverviewState.self, from: JSONSerialization.data(withJSONObject: whole))
        }
        let fake = try FakeOverview("all-good")
        let first = try answer { $0["arrived"] = 3 }
        fake.overview = .success(first)
        await fake.model.read()
        #expect(fake.model.arrivals.isEmpty)
        // The same count, and other words: nothing arrived.
        fake.overview = .success(
            try answer {
                $0["arrived"] = 3; $0["line"] = "3 messages"
            })
        await fake.model.read()
        #expect(fake.model.arrivals.isEmpty)
        // A new day starts the count again: nothing arrived.
        fake.overview = .success(try answer { $0["arrived"] = 0 })
        await fake.model.read()
        #expect(fake.model.arrivals.isEmpty)
        fake.overview = .success(try answer { $0["arrived"] = 2 })
        await fake.model.read()
        #expect(fake.model.arrivals.map(\.source) == [first.sources[0].id])
        fake.ticks = 1
        await FakeOverview.eventually("the dot is gone once it is in") { fake.model.arrivals.isEmpty }
    }

    @Test("overview-starting-and-lost: starting while nothing answered, not answering after, then the map again")
    internal func saysWhenLifeDoesNotAnswer() async throws {
        let fake = try FakeOverview("all-good")
        let good = fake.overview
        fake.overview = .failure(.unreachable)
        #expect(fake.model.notice == .starting)
        await fake.model.read()
        #expect(fake.model.notice == .starting)
        fake.overview = good
        await fake.model.read()
        #expect(fake.model.notice == nil)
        // A gateway that restarts keeps the map; one that stays silent does not.
        fake.overview = .failure(.unreachable)
        for _ in 0..<3 { await fake.model.read() }
        #expect(fake.model.notice == nil)
        await fake.model.read()
        #expect(fake.model.notice?.title == "Life isn’t answering")

        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()
        fake.overview = good
        try drawn.press("Try again", in: drawn.view)
        await FakeOverview.eventually("the map is back") { fake.model.notice == nil }
    }

    @Test("overview-close-lets-go: closed, no view, no model and no read is left")
    internal func closingLetsGo() async throws {
        RenderedSetupHarness.launchAppOnce
        OverviewWindow.activate = {
            // a test never comes to the front
        }
        weak var model: OverviewModel?
        weak var content: NSView?
        var reads: () -> Int = { 0 }
        try await {
            let fake = try FakeOverview("all-good")
            model = fake.model
            reads = { [weak fake] in fake?.reads ?? 0 }
            OverviewWindow.show(model: fake.model, in: NSWindow.life(NSSize(width: 1100, height: 818), resizable: true))
            content = OverviewWindow.window?.contentView
            #expect(OverviewWindow.window?.contentView != nil && OverviewWindow.model != nil)
            await FakeOverview.eventually("it reads") { fake.reads > 0 }
            OverviewWindow.seen(false)
            OverviewWindow.close()
        }()
        #expect(OverviewWindow.window == nil && OverviewWindow.model == nil)
        await FakeOverview.eventually("the model and its views are gone") { model == nil && content == nil }
        #expect(reads() == 0)
    }

    @Test(
        "overview-import-reopened: an import that ended with the window closed is said by the next one",
        arguments: [
            (0, #"{"note":"Life couldn’t read 3 conversations."}"#, "", "Life couldn’t read 3 conversations."),
            (2, "", "Another import is running.", "Another import is running."),
        ] as [(Int32, String, String, String)])
    internal func anImportOutlastsTheWindow(code: Int32, out: String, err: String, says: String) async throws {
        RenderedSetupHarness.launchAppOnce
        OverviewWindow.close()
        OverviewWindow.activate = {
            // a test never comes to the front
        }
        let fake = try FakeOverview("all-good")
        var gate: CheckedContinuation<Helper.CommandResult, Never>?
        OverviewWindow.hostOf = { _ in
            var host = fake.host
            host.run = { args in
                guard !args.contains("--dry") else {
                    return (
                        0,
                        #"{"can":"import","file":"export.zip","known":0,"new":3,"source":"chatgpt","usage":"Little"}"#,
                        ""
                    )
                }
                return await withCheckedContinuation { gate = $0 }
            }
            return host
        }
        defer {
            OverviewWindow.close()
            OverviewWindow.hostOf = { .mac(supervisor: $0) }
        }
        OverviewWindow.show(supervisor: fake.supervisor)
        let first = try #require(OverviewWindow.model)
        await FakeOverview.eventually("the map is read") { first.state != nil }
        let node = try #require(first.state?.node("chatgpt"))
        first.press(.importExport(source: "chatgpt"), on: node)
        #expect(first.drop([URL(filePath: "/made-up/export.zip")], for: "chatgpt"))
        await FakeOverview.eventually("its content shows") {
            if case .found = first.importState("chatgpt") { true } else { false }
        }
        first.startImport(for: "chatgpt")
        await FakeOverview.eventually("the import runs") { gate != nil }
        OverviewWindow.close()
        gate?.resume(returning: (code, out, err))

        OverviewWindow.show(supervisor: fake.supervisor)
        let second = try #require(OverviewWindow.model)
        #expect(second !== first && second.importing == nil)
        await FakeOverview.eventually("the map is read again") { second.state != nil }
        await FakeOverview.eventually("the new window says it") {
            (code == 0 ? second.note(on: node) : second.problem(on: node)) == says
        }
        second.selected = "chatgpt"
        let content = try #require(OverviewWindow.window?.contentView)
        await RenderedSetupHarness.pump(content)
        #expect(RenderedSetupHarness.allVisibleText(in: content).contains(says))
        second.selected = nil
        #expect(second.note(on: node) == nil && second.problem(on: node) == nil)
    }

    @Test("overview-setup-end: setup's last page keeps its window, and Show Life opens the map in it")
    internal func setupEndsInTheMap() async throws {
        for end in [Setup.ClosingState.connected, .pairLater] {
            let fake = try FakeOverview("new", end: .ended(end))
            await fake.model.read()
            let drawn = DrawnOverview(fake.model)
            await drawn.settle()
            let words = drawn.words(in: drawn.view)
            #expect(words.contains(end == .connected ? "You’re connected" : "Almost ready"))
            #expect(drawn.part("node.whatsapp") == nil)
            try drawn.press("Show Life", in: drawn.view)
            await drawn.settle()
            #expect(fake.model.notice == nil && drawn.part("node.whatsapp") != nil)
            drawn.close()
        }
    }

    /// Setup on its own page in its real window, over a made-up host; `backup` answers `backup start`.
    private func openSetup(
        _ fake: FakeOverview, at step: String, defaults: UserDefaults,
        backup: @escaping @MainActor () async -> SetupHost.Ran = { (0, "", "") }
    ) async throws -> Setup {
        RenderedSetupHarness.launchAppOnce
        SetupWindow.resetForTesting()
        OverviewWindow.close()
        let stay: @MainActor () -> Void = {
            // a test never comes to the front
        }
        SetupWindow.activate = stay
        OverviewWindow.activate = stay
        OverviewWindow.hostOf = { _ in fake.host }
        await fake.supervisor.refresh()
        let host = RenderedSetupHarness.makeHost(defaults: defaults) { args, _ in
            switch args.prefix(2) {
            case ["backup", "folders"]: (0, #"[{"name":"iCloud Drive","path":"/made-up/icloud","free":"120 GB"}]"#, "")
            case ["backup", "start"]: await backup()
            default: (0, "{}", "")
            }
        }
        SetupWindow.show(supervisor: fake.supervisor, step: step, host: host)
        return try #require(SetupWindow.setup)
    }

    @Test(
        "setup-hands-over: Pair later turns setup's own window into the map's, and a late recovery key brings setup back"
    )
    internal func setupHandsItsWindowOver() async throws {
        let suite = "test.handover.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let fake = try FakeOverview("new", isPaired: false)
        var gate: CheckedContinuation<SetupHost.Ran, Never>?
        defer {
            defaults.removePersistentDomain(forName: suite)
            SetupWindow.resetForTesting()
            OverviewWindow.close()
            OverviewWindow.hostOf = { .mac(supervisor: $0) }
            fake.supervisor.stop()
        }
        let setup = try await openSetup(fake, at: "backup", defaults: defaults) {
            await withCheckedContinuation { gate = $0 }
        }
        let window = try #require(SetupWindow.open)
        await setup.readFolders()
        setup.select(folder: try #require(setup.folders.first))
        let backup = Task { await setup.startBackup() }
        await FakeOverview.eventually("the backup starts") { gate != nil }
        setup.cancelBackup()

        setup.jump(to: .pair)
        setup.pairLater()
        #expect(defaults.bool(forKey: Setup.reachedEnd))
        #expect(SetupWindow.open == nil && OverviewWindow.window === window)
        #expect(OverviewWindow.model?.notice == .pairLater)
        #expect(window.contentMinSize.width == 980 && window.styleMask.contains(.resizable))

        gate?.resume(returning: (0, "MADE-UP-RECOVERY-KEY\n", ""))
        await backup.value
        let second = try #require(SetupWindow.open, "the key has no window to be read in")
        #expect(second !== window && OverviewWindow.window === window)
        #expect(setup.step == .backup && setup.backupKey == "MADE-UP-RECOVERY-KEY")
    }

    @Test("setup-key-from-the-map: a key made after setup was closed opens it, and stays the first thing until saved")
    internal func aKeyMadeBehindTheMapIsShown() async throws {
        let suite = "test.key-map.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let fake = try FakeOverview("all-good")
        var gate: CheckedContinuation<SetupHost.Ran, Never>?
        defer {
            defaults.removePersistentDomain(forName: suite)
            SetupWindow.resetForTesting()
            OverviewWindow.close()
            OverviewWindow.hostOf = { .mac(supervisor: $0) }
            fake.supervisor.stop()
        }
        let setup = try await openSetup(fake, at: "backup", defaults: defaults) {
            await withCheckedContinuation { gate = $0 }
        }
        await setup.readFolders()
        setup.select(folder: try #require(setup.folders.first))
        let backup = Task { await setup.startBackup() }
        await FakeOverview.eventually("the backup starts") { gate != nil }
        // Closed without "Stop waiting", and the map in front.
        SetupWindow.close()
        OverviewWindow.show(supervisor: fake.supervisor)
        #expect(!SetupWindow.showUnsavedKey(supervisor: fake.supervisor))

        gate?.resume(returning: (0, "MADE-UP-RECOVERY-KEY\n", ""))
        await backup.value
        #expect(SetupWindow.open != nil && setup.step == .backup)

        // Closed again unsaved: the next Dock click asks this before the map.
        SetupWindow.close()
        #expect(SetupWindow.open == nil)
        #expect(SetupWindow.showUnsavedKey(supervisor: fake.supervisor))
        #expect(SetupWindow.open != nil && setup.step == .backup && setup.backupKey == "MADE-UP-RECOVERY-KEY")

        await setup.savedKey()
        #expect(setup.backupKey == nil && SetupWindow.open == nil && OverviewWindow.window != nil)
        #expect(!SetupWindow.showUnsavedKey(supervisor: fake.supervisor))
    }

    @Test("setup-key-before-the-map: a phone paired over an unsaved key goes back to the key, and saving it ends setup")
    internal func pairingNeverEndsSetupOverAKey() async throws {
        let suite = "test.key-pair.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let fake = try FakeOverview("new", isPaired: false)
        defer {
            defaults.removePersistentDomain(forName: suite)
            SetupWindow.resetForTesting()
            OverviewWindow.close()
            OverviewWindow.hostOf = { .mac(supervisor: $0) }
            fake.supervisor.stop()
        }
        let setup = try await openSetup(fake, at: "backup", defaults: defaults) { (0, "MADE-UP-RECOVERY-KEY\n", "") }
        await setup.readFolders()
        setup.select(folder: try #require(setup.folders.first))
        await setup.startBackup()

        // "Pair an app…" in the menu, with the key still on screen.
        SetupWindow.show(supervisor: fake.supervisor, step: "pair")
        // The page's own opening is over before the phone pairs.
        await RenderedSetupHarness.pump(try #require(SetupWindow.open?.contentView))
        setup.enterPair()
        #expect(setup.step == .pair)
        fake.info = try RenderedSetupHarness.makeInfo(started: true, paired: true)
        await setup.checkPhone()
        await FakeOverview.eventually("the key comes first") { setup.step == .backup }
        #expect(setup.paired && setup.step == .backup && setup.closingState == nil)
        #expect(SetupWindow.open != nil && OverviewWindow.window == nil)

        await setup.savedKey()
        #expect(setup.backupKey == nil && setup.closingState == .connected)
        #expect(SetupWindow.open == nil && OverviewWindow.window != nil)
    }

    // MARK: - Activity

    @Test("overview-activity-drawn: every line in plain words, its log line whole")
    internal func drawsActivity() async throws {
        let fake = try FakeOverview("all-good")
        let page: ActivityPage = try FakeOverview.fixture("activity")
        fake.pages["status/overview/activity"] = .success(page)
        await fake.model.read()
        fake.model.showsActivity = true
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()
        await FakeOverview.eventually("the lines are read") { fake.model.lines.count == page.lines.count }
        await drawn.settle()
        let words = drawn.words(in: drawn.view).joined(separator: "\n")
        for line in page.lines {
            #expect(words.contains(line.words))
            if let detail = line.detail { #expect(words.contains(detail)) }
        }
        #expect(page.lines.contains { $0.raw.pretty.contains("\"kind\" : \"memory.units\"") })
    }

    @Test("overview-activity-text: a conversation is read by its name, read on to its end, and said when deleted since")
    internal func readsAConversation() async throws {
        func text(_ json: String) throws -> ActivityText {
            try JSONDecoder.life().decode(ActivityText.self, from: Data(json.utf8))
        }
        let fake = try FakeOverview("all-good")
        fake.words = [
            "status/overview/words?id=unit_a": .success(
                try text(#"{"id":"unit_a","more":2,"text":"18:40 Nadia Example: Hello","title":"Nadia Example"}"#)),
            "status/overview/words?id=unit_gone": .success(nil),
        ]
        #expect(await fake.model.words(of: ["unit_a", "unit_gone"])?.map(\.id) == ["unit_a"])
        #expect(await fake.model.words(of: ["unit_gone"]) == [])
        // One that could not be read is never said to be deleted.
        #expect(await fake.model.words(of: ["unit_a", "unit_unreadable"]) == nil)

        let page: ActivityPage = try FakeOverview.fixture("activity")
        let line = try #require(page.lines.first { !$0.opens.isEmpty })
        let unit = try #require(line.opens.first)
        fake.words = [
            "status/overview/words?id=\(unit)": .success(
                try text(#"{"id":"\#(unit)","more":2,"text":"18:40 Nadia Example: Hello","title":"Nadia Example"}"#))
        ]
        fake.pages["status/overview/activity"] = .success(page)
        await fake.model.read()
        fake.model.showsActivity = true
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await FakeOverview.eventually("the lines are read") { !fake.model.lines.isEmpty }
        await drawn.settle()
        let row = try #require(
            RenderedSetupHarness.accessibilityTree(of: drawn.view).first {
                $0.accessibilityRole?() == .button && $0.accessibilityLabel?()?.contains(line.words) == true
            })
        #expect(row.accessibilityPerformPress?() == true)
        func said() -> String { drawn.words(in: drawn.view).joined(separator: "\n") }
        for _ in 0..<20 where !said().contains("Hello") { await drawn.settle() }
        #expect(said().contains("18:40 Nadia Example: Hello"))
        // The next part fails, then comes: what was read stays.
        try drawn.press("Show more", in: drawn.view)
        for _ in 0..<20 where drawn.button("Try again", in: drawn.view) == nil { await drawn.settle() }
        fake.words["status/overview/words?id=\(unit)&from=2"] = .success(
            try text(#"{"id":"\#(unit)","more":null,"text":"18:42 You: Goodbye","title":"Nadia Example"}"#))
        try drawn.press("Try again", in: drawn.view)
        for _ in 0..<20 where !said().contains("Goodbye") { await drawn.settle() }
        #expect(said().contains("Hello") && said().contains("Goodbye"))
        #expect(drawn.button("Show more", in: drawn.view) == nil)
    }

    @Test("overview-activity-pages: the next page follows, a new line comes on top, none twice")
    internal func pagesActivity() async throws {
        let whole: ActivityPage = try FakeOverview.fixture("activity")
        let fake = try FakeOverview("all-good")
        fake.pages["status/overview/activity?layer=full"] = .success(
            ActivityPage(cursor: "a+b&c", lines: Array(whole.lines[1..<3])))
        fake.pages["status/overview/activity?layer=full&cursor=a%2Bb%26c"] = .success(
            ActivityPage(cursor: nil, lines: Array(whole.lines[2...])))
        fake.model.layer = .full
        await FakeOverview.eventually("the first page") { fake.model.lines.count == 2 }
        fake.model.readMoreActivity()
        await FakeOverview.eventually("the second") { fake.model.lines == Array(whole.lines[1...]) }
        let asked = fake.asked.count
        fake.model.readMoreActivity()
        #expect(fake.asked.count == asked)

        fake.pages["status/overview/activity?layer=full"] = .success(
            ActivityPage(cursor: "a+b&c", lines: Array(whole.lines[0..<3])))
        fake.model.showsActivity = true
        fake.model.start()
        await FakeOverview.eventually("the new line is on top") { fake.model.lines == whole.lines }
        fake.model.stop()
    }

    @Test("overview-activity-failed: a page that can't be read says so and is tried again")
    internal func retriesActivity() async throws {
        let fake = try FakeOverview("all-good")
        await fake.model.read()
        fake.model.showsActivity = true
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await FakeOverview.eventually("it fails") { fake.model.hasActivityFailed }
        await drawn.settle()
        fake.pages["status/overview/activity"] = .success(try FakeOverview.fixture("activity"))
        try drawn.press("Try again", in: drawn.view)
        await FakeOverview.eventually("the lines are read") { !fake.model.lines.isEmpty }
    }
}
