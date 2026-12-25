import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import LifeSettingsCore
import LifeWire
import Testing
@testable import LifeApp

/// Each button of the map pressed in the drawn panel, against a host that only records: what it did is what its kind
/// promises.
@MainActor
@Suite("Overview actions", .serialized)
internal struct OverviewActionTests {
    /// Opens a node's panel, presses its button there, and hands back what the host was asked.
    private func press(
        _ id: String, in fixture: String, integrations: [Integration] = [],
        prepare: (FakeOverview) -> Void = { _ in
            // nothing to prepare
        },
        check: (FakeOverview) async -> Void
    ) async throws {
        let fake = try FakeOverview(fixture, integrations: integrations)
        prepare(fake)
        await fake.supervisor.refresh()
        defer { fake.supervisor.stop() }
        await fake.model.read()
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        fake.model.selected = id
        await drawn.settle()
        let panel = try #require(drawn.part("panel.\(id)"))
        try drawn.press(try #require(fake.model.state?.node(id)?.action?.words), in: panel)
        await drawn.settle()
        await check(fake)
    }

    @Test("overview-every-action: the fixtures hold each kind, and each is pressed below")
    internal func fixturesHoldEveryKind() throws {
        var kinds: Set<String> = []
        for name in FakeOverview.states {
            let state: OverviewState = try FakeOverview.fixture(name)
            let nodes = [state.computer] + state.sources + state.life
            let controls = nodes.flatMap(\.controls)
            let pressed = (nodes.map(\.action) + controls.map(\.fix)).compactMap { $0?.does }
            for action in pressed + controls.flatMap(\.choices).map(\.does) {
                kinds.insert(String(describing: action).prefix { $0 != "(" }.description)
            }
        }
        #expect(
            kinds == [
                "signIn", "turnOn", "permission", "importExport", "continueImport", "importRecordings", "olderChats",
                "retry", "activity", "page", "choose",
            ])
    }

    @Test("overview-sign-in: a network opens its own sign-in window")
    internal func signsInToANetwork() async throws {
        let linkedin = try RenderedSetupHarness.makeIntegration(
            id: "network:linkedin", name: "LinkedIn", state: "off",
            overrides: ["network": "linkedin", "isHomeserverMissing": true])
        try await press("linkedin", in: "all-good", integrations: [linkedin]) { fake in
            #expect(fake.signedIn == ["linkedin LinkedIn true"])
            await FakeOverview.eventually("the map is read again") { fake.reads == 2 }
        }
    }

    @Test("overview-sign-in-again: Google opens its consent for that account, then Life comes back to the front")
    internal func signsInToGoogleAgain() async throws {
        try await press("gmail", in: "source-stopped") { fake in
            await FakeOverview.eventually("Life is in front again") { fake.activated == 1 }
            #expect(fake.ran.contains("connect-google nadia@example.com"))
            #expect(fake.model.pressProblem == nil)
        }
    }

    @Test("overview-sign-in-refused: the panel says why, in place of the status, without words of a page not shown")
    internal func saysWhyASignInFailed() async throws {
        try await press(
            "gmail", in: "source-stopped",
            prepare: { $0.replies["connect-google nadia@example.com"] = (1, "", "cancelled") },
            check: { fake in
                await FakeOverview.eventually("the failure is told") { fake.model.pressProblem != nil }
                #expect(fake.model.pressProblem?.node == "gmail")
                #expect(fake.model.pressProblem?.words.contains("Sign-in wasn’t finished") == true)
                #expect(fake.model.pressProblem?.words.contains("skip") == false)
                #expect(fake.model.busy.isEmpty)
            })
    }

    @Test("overview-turn-on: the source is added to the ones Life reads, the others kept")
    internal func turnsASourceOn() async throws {
        try await press(
            "github", in: "new",
            prepare: { $0.replies["settings"] = (0, #"{"sources":["notes"]}"#, "") },
            check: { fake in
                await FakeOverview.eventually("the source is written") {
                    fake.ran.contains(#"settings set sources ["notes","github"] --setup"#)
                }
            })
    }

    @Test("overview-permission: System Settings opens at Full Disk Access")
    internal func opensThePermission() async throws {
        try await press("mail", in: "everything") { fake in
            #expect(
                fake.opened == ["x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"])
        }
    }

    @Test(
        "overview-import: Add a file opens the import panel of that source, and nothing runs",
        arguments: ["claude", "chatgpt"])
    internal func opensTheImportPanel(source: String) async throws {
        try await press(source, in: "all-good") { fake in
            #expect(fake.model.importing == source)
            #expect(fake.ran.isEmpty)
        }
    }

    @Test("overview-import-continue: Continue goes on with that source's import, and says why it could not")
    internal func continuesAnImport() async throws {
        let command = "import --continue chatgpt"
        for (answer, why) in [
            ((Int32(0), "{}", ""), nil), ((1, "", "a stack trace"), "The import stopped. Try again."),
            ((2, "", "Another import is running.\n"), "Another import is running."),
        ] as [(Helper.CommandResult, String?)] {
            try await press(
                "chatgpt", in: "everything", prepare: { $0.replies[command] = answer },
                check: { fake in
                    await FakeOverview.eventually("it goes on") {
                        fake.ran == [command] && fake.model.busy["chatgpt"] == nil
                    }
                    let node = fake.model.state?.node("chatgpt")
                    #expect(node.flatMap { fake.model.problem(on: $0) } == why && fake.model.importing == nil)
                })
        }
    }

    @Test("overview-import-note: what a finished import left out is said on its node, never as a failure")
    internal func saysWhatAnImportLeftOut() async throws {
        let note = "Life couldn’t read 3 conversations. Everything else is imported."
        let answer: Helper.CommandResult = (0, #"{"note":"\#(note)"}"#, "")
        try await press(
            "chatgpt", in: "everything", prepare: { $0.replies["import --continue chatgpt"] = answer },
            check: { fake in
                await FakeOverview.eventually("Continue says so") {
                    fake.model.state?.node("chatgpt").flatMap { fake.model.note(on: $0) } == note
                }
                #expect(fake.model.state?.node("chatgpt").flatMap { fake.model.problem(on: $0) } == nil)
            })

        // Import, whose panel gives way to the node's own.
        let fake = try await openImport("chatgpt")
        fake.replies["import /made-up/export.zip --dry --source chatgpt"] = (0, try previews()[0], "")
        fake.replies["import /made-up/export.zip --source chatgpt"] = answer
        _ = fake.model.drop([URL(filePath: "/made-up/export.zip")], for: "chatgpt")
        await FakeOverview.eventually("its content shows") {
            if case .found = fake.model.importState("chatgpt") { true } else { false }
        }
        fake.model.startImport(for: "chatgpt")
        await FakeOverview.eventually("the panel is done") { fake.model.importing == nil }
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()
        let panel = try #require(drawn.part("panel.chatgpt"))
        #expect(drawn.words(in: panel).contains(note))
        let node = try #require(fake.model.state?.node("chatgpt"))
        #expect(fake.model.problem(on: node) == nil && fake.model.importState("chatgpt") == .choosing(why: nil))
        // Seen and left: the node says how it is again.
        fake.model.selected = nil
        #expect(fake.model.note(on: node) == nil)
    }

    @Test("overview-import-recordings: the chosen folder goes to voice import")
    internal func importsRecordings() async throws {
        try await press(
            "voice", in: "all-good", prepare: { $0.chosenFolder = URL(filePath: "/made-up/recordings") },
            check: { fake in
                await FakeOverview.eventually("the folder is imported") {
                    fake.ran == ["voice import /made-up/recordings"]
                }
            })
    }

    @Test("overview-older-chats: setup's Messaging page opens")
    internal func opensOlderChats() async throws {
        try await press("whatsapp", in: "all-good") { #expect($0.shown == ["messaging"]) }
    }

    @Test(
        "overview-page: a page of setup opens by its id",
        arguments: [
            ("phone-app", "all-good", "pair"), ("ai", "all-good", "ai"), ("backup", "all-good", "backup"),
            ("gmail", "new", "sources"), ("line", "everything", "messaging"),
        ])
    internal func opensAPage(id: String, fixture: String, page: String) async throws {
        try await press(id, in: fixture) { #expect($0.shown == [page]) }
    }

    // MARK: - Controls

    /// A node's panel in a drawn window, and one of its controls.
    private func open(_ id: String, _ control: String, in fixture: String) async throws
        -> (FakeOverview, DrawnOverview, OverviewState.Node, OverviewState.Control)
    {
        let fake = try FakeOverview(fixture)
        await fake.model.read()
        fake.model.selected = id
        let drawn = DrawnOverview(fake.model)
        await drawn.settle()
        let node = try #require(fake.model.state?.node(id))
        return (fake, drawn, node, try #require(node.controls.first { $0.id == control }))
    }

    @Test("overview-choose: a choice is saved by the host's own names, and the panel shows it until the answer does")
    internal func savesAChoice() async throws {
        let (fake, drawn, _, _) = try await open("computer", "login", in: "everything")
        defer { drawn.close() }
        let panel = try #require(drawn.part("panel.computer"))
        try drawn.press("Open at login", in: panel)
        #expect(fake.model.busy["computer"] == "Saving…")
        #expect(fake.model.chosen["computer"] == .choose(control: "login", choice: "off"))
        await FakeOverview.eventually("it is saved") { fake.model.busy.isEmpty }
        #expect(fake.ran == ["settings choose login off"])
        #expect(fake.model.chosen.isEmpty && fake.model.pressProblem == nil && fake.reads >= 2)
    }

    @Test("overview-choose-asks: a choice that asks first runs nothing before his yes, and nothing at all without it")
    internal func asksBeforeAChoice() async throws {
        let (fake, drawn, node, limit) = try await open("ai", "limit", in: "everything")
        defer { drawn.close() }
        let none = try #require(limit.choices.first { $0.id == "none" })
        fake.model.choose(none, on: node)
        #expect(fake.model.asking?.confirm.title == "Remove the monthly limit?")
        #expect(fake.ran.isEmpty && fake.model.busy.isEmpty)
        fake.model.dropQuestion()
        #expect(fake.model.asking == nil && fake.ran.isEmpty)

        fake.model.choose(none, on: node)
        fake.model.confirm(try #require(fake.model.asking))
        await FakeOverview.eventually("it is saved") { fake.ran == ["settings choose limit none --confirmed"] }
        await FakeOverview.eventually("it is over") { fake.model.busy.isEmpty }

        // Left while it asks: the question goes with the panel.
        fake.model.choose(none, on: node)
        fake.model.selected = nil
        #expect(fake.model.asking == nil)
    }

    @Test(
        "overview-choose-refused: the panel says why, and shows what is still saved",
        arguments: [
            ("Not done: this AI isn’t ready.\n", Int32(2), "this AI isn’t ready."),
            ("a stack trace", 1, "Life couldn’t save this. Try again."),
        ])
    internal func saysWhyAChoiceFailed(err: String, code: Int32, why: String) async throws {
        let (fake, drawn, node, limit) = try await open("ai", "limit", in: "everything")
        defer { drawn.close() }
        fake.replies["settings choose limit 50"] = (code, "", err)
        fake.model.choose(try #require(limit.choices.first { $0.id == "50" }), on: node)
        await FakeOverview.eventually("the failure is told") { fake.model.problem(on: node) == why }
        #expect(fake.model.busy.isEmpty && fake.model.chosen.isEmpty)
    }

    @Test("overview-control-fix: Allow asks macOS for the screen, and changes no setting")
    internal func asksMacOSForTheScreen() async throws {
        let (fake, drawn, _, _) = try await open("computer", "screen-on-phone", in: "everything")
        defer { drawn.close() }
        try drawn.press("Allow", in: try #require(drawn.part("panel.computer")))
        await FakeOverview.eventually("macOS is asked") { fake.model.busy.isEmpty && !fake.ran.isEmpty }
        #expect(fake.ran == ["computer-screen ask screen_recording"])
    }

    @Test("overview-this-mac: the middle of the map opens this Mac's own panel")
    internal func opensThisMac() async throws {
        let fake = try FakeOverview("all-good")
        await fake.model.read()
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()
        #expect(drawn.part("node.computer")?.accessibilityPerformPress?() == true)
        #expect(fake.model.selected == "computer")
        await drawn.settle()
        #expect(drawn.part("panel.computer") != nil)
    }

    /// The names P1's host answers with, pressed on their node whatever the fixture says.
    private func press(
        _ json: String, on id: String, integrations: [Integration] = [],
        prepare: (FakeOverview) -> Void = { _ in
            // nothing to prepare
        }
    ) async throws -> FakeOverview {
        let fake = try FakeOverview("everything", integrations: integrations)
        prepare(fake)
        await fake.supervisor.refresh()
        await fake.model.read()
        let does = try JSONDecoder.life().decode(OverviewState.Action.self, from: Data(json.utf8))
        fake.model.press(does, on: try #require(fake.model.state?.node(id)))
        return fake
    }

    @Test("overview-retry-bridge: a stopped network restarts the messaging bridges")
    internal func restartsTheBridges() async throws {
        let whatsapp = try RenderedSetupHarness.makeIntegration(
            id: "network:whatsapp", name: "WhatsApp", state: "broken", overrides: ["network": "whatsapp"])
        let fake = try await press(
            #"{"kind":"retry","part":"chat-sync"}"#, on: "whatsapp", integrations: [whatsapp])
        defer { fake.supervisor.stop() }
        await FakeOverview.eventually("the bridges restart") { fake.ran.contains("bridge restart") }
    }

    @Test("overview-retry-voice: stopped speech starts again, and no bridge is touched")
    internal func restartsVoice() async throws {
        let before = Count()
        let fake = try await press(#"{"kind":"retry","part":"voiceRefresh"}"#, on: "voice") { fake in
            before.value = fake.voiceRefreshes
        }
        defer { fake.supervisor.stop() }
        await FakeOverview.eventually("voice starts again") { fake.voiceRefreshes > before.value }
        await FakeOverview.eventually("it is over") { fake.model.busy.isEmpty }
        #expect(!fake.ran.contains("bridge restart"))
    }

    @Test("overview-turn-on-network: a network switched off is added to what Life reads by its own name")
    internal func turnsANetworkOn() async throws {
        let fake = try await press(#"{"kind":"turn_on","integration":"network:telegram"}"#, on: "telegram") { fake in
            fake.replies["settings"] = (0, #"{"sources":["notes"]}"#, "")
        }
        defer { fake.supervisor.stop() }
        await FakeOverview.eventually("the network is written") {
            fake.ran.contains(#"settings set sources ["notes","telegram"] --setup"#)
        }
    }

    @Test(
        "overview-activity: See all opens Activity on that layer",
        arguments: [
            ("memory", ActivityPage.Layer.memory), ("agents", ActivityPage.Layer.agents),
        ])
    internal func opensActivity(id: String, layer: ActivityPage.Layer) async throws {
        try await press(id, in: "all-good") { fake in
            #expect(fake.model.showsActivity && fake.model.layer == layer && fake.model.selected == nil)
            #expect(fake.asked.contains("status/overview/activity?layer=\(layer.rawValue)"))
        }
    }

    @Test("overview-header: the button at the top does it too, and its panel opens to say how it goes")
    internal func pressesFromTheTop() async throws {
        let fake = try FakeOverview("source-stopped")
        await fake.model.read()
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()
        try drawn.press("Sign in again", in: drawn.view)
        await FakeOverview.eventually("Google opens") { fake.ran.contains("connect-google nadia@example.com") }
        #expect(fake.model.selected == "gmail")
    }

    // MARK: - Imports

    private func openImport(_ source: String) async throws -> FakeOverview {
        let fake = try FakeOverview("all-good")
        await fake.model.read()
        let node = try #require(fake.model.state?.node(source))
        fake.model.press(try #require(node.action?.does), on: node)
        return fake
    }

    private func previews() throws -> [String] {
        let file = URL(filePath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../fixtures/overview/import-previews.json").standardized
        let list = try JSONDecoder().decode([JSONValue].self, from: Data(contentsOf: file))
        return list.map(\.pretty)
    }

    @Test("overview-import-drop: the dropped file is the one looked at and imported, never a chosen one")
    internal func importsTheDroppedFile() async throws {
        let fake = try await openImport("chatgpt")
        fake.chosenExport = URL(filePath: "/made-up/other.zip")
        let dropped = URL(filePath: "/made-up/chatgpt export.zip")
        fake.replies["import \(dropped.path) --dry --source chatgpt"] = (0, try previews()[0], "")
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        #expect(fake.model.drop([dropped], for: "chatgpt"))
        await FakeOverview.eventually("its content shows") {
            if case .found = fake.model.importState("chatgpt") { true } else { false }
        }
        await drawn.settle()
        let panel = try #require(drawn.part("panel.chatgpt"))
        let words = drawn.words(in: panel)
        for word in ["212", "new conversations", "530", "About $0.90", "chatgpt-export.zip"] {
            #expect(words.contains(word), "the panel does not say \(word)")
        }
        #expect(fake.ran == ["import \(dropped.path) --dry --source chatgpt"])
        try drawn.press("Import", in: panel)
        await FakeOverview.eventually("the dropped file is imported") {
            fake.ran.last == "import \(dropped.path) --source chatgpt"
        }
        await FakeOverview.eventually("the panel is done") { fake.model.importing == nil }
        #expect(fake.model.drop([], for: "chatgpt") == false)
    }

    @Test(
        "overview-import-refused: each refusal is said, a file of the other assistant by name, and nothing is imported")
    internal func refusesInWords() async throws {
        let answers = try previews()
        for (source, answer, why) in [
            ("chatgpt", answers[3], "This file is a Claude export. Add it to Claude instead."),
            ("claude", answers[4], "This isn’t an export Life can read. Choose the .zip you got by email."),
            ("claude", "", "Life couldn’t read this file. Try again."),
        ] {
            let fake = try await openImport(source)
            fake.replies["import /made-up/export.zip --dry --source \(source)"] = (0, answer, "")
            _ = fake.model.drop([URL(filePath: "/made-up/export.zip")], for: source)
            await FakeOverview.eventually("it is refused") {
                fake.model.importState(source) == .choosing(why: why)
            }
            #expect(fake.ran == ["import /made-up/export.zip --dry --source \(source)"])
        }
    }

    @Test("overview-import-nothing-new: a file with nothing new offers no Import")
    internal func nothingNewHasNoImport() async throws {
        let fake = try await openImport("chatgpt")
        fake.chosenExport = URL(filePath: "/made-up/same.zip")
        fake.replies["import /made-up/same.zip --dry --source chatgpt"] = (0, try previews()[2], "")
        fake.model.chooseExport(for: "chatgpt")
        await FakeOverview.eventually("its content shows") {
            if case .found = fake.model.importState("chatgpt") { true } else { false }
        }
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()
        let panel = try #require(drawn.part("panel.chatgpt"))
        #expect(drawn.words(in: panel).contains("742"))
        #expect(drawn.button("Import", in: panel) == nil)
    }

    @Test("overview-import-stopped: an import that is refused says why, and can be tried again")
    internal func saysWhyAnImportStopped() async throws {
        let fake = try await openImport("chatgpt")
        fake.replies["import /made-up/export.zip --dry --source chatgpt"] = (0, try previews()[0], "")
        fake.replies["import /made-up/export.zip --source chatgpt"] = (2, "", "Another import is running.\n")
        _ = fake.model.drop([URL(filePath: "/made-up/export.zip")], for: "chatgpt")
        await FakeOverview.eventually("its content shows") {
            if case .found = fake.model.importState("chatgpt") { true } else { false }
        }
        fake.model.startImport(for: "chatgpt")
        #expect(fake.model.importState("chatgpt") != .choosing(why: nil))
        await FakeOverview.eventually("the reason shows") {
            fake.model.importState("chatgpt") == .choosing(why: "Another import is running.")
        }
    }
}

@MainActor
private final class Count {
    var value = 0
    @Test("overview-screen-today: one level under the switch, he forgets the last hour and excludes an app")
    internal func forgetsAndExcludes() async throws {
        let fake = try FakeOverview("all-good")
        fake.replies["computer-screen today"] = (0, try FakeOverview.screenToday(now: .now), "")
        await fake.model.read()
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        fake.model.selected = "computer"
        await drawn.settle()
        try drawn.press("Remember the screen", in: try #require(drawn.part("panel.computer")))
        await FakeOverview.eventually("today is read") { fake.model.screen?.today != nil }
        await drawn.settle()
        try drawn.press("Last hour", in: try #require(drawn.part("panel.computer")))
        await drawn.settle()
        let panel = try #require(drawn.part("panel.computer"))
        #expect(drawn.words(in: panel).contains { $0.contains("Paint colours for the hallway") })
        #expect(!drawn.words(in: panel).contains { $0.contains("Train times to the lake") })
        try drawn.press("Forget 4 windows", in: panel)
        await FakeOverview.eventually("they are gone") { fake.model.screen?.forgetting == .done }
        // An hour, and the moment the helper takes to start.
        let minutes = fake.ran.compactMap { $0.split(separator: " ").last.flatMap { Double($0) } }
        #expect(minutes.contains { $0 > 60 && $0 < 61 })
        await fake.model.screen?.exclude("Diary")
        #expect(fake.ran.contains("settings choose screen-app:Diary excluded"))
        fake.model.selected = nil
        #expect(fake.model.screen == nil)
    }
}
