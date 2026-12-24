import AppKit
import LifeAppCore
import LifeAppWire
import LifeWire
import SwiftUI
import Testing
@testable import LifeApp

/// Every made-up answer drawn, each node checked inside its own part: "Working" elsewhere proves nothing.
@MainActor
@Suite("Overview parity", .serialized)
internal struct OverviewParityTests {
    @Test(
        "overview-parity: every node of every fixture shows its whole answer in its own part",
        arguments: FakeOverview.states)
    internal func drawsEveryNode(fixture: String) async throws {
        let fake = try FakeOverview(fixture)
        await fake.model.read()
        let state = try #require(fake.model.state)
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()

        let all = drawn.words(in: drawn.view).joined(separator: "\n")
        #expect(all.contains(state.headline) && all.contains(state.detail))
        for node in state.sources + state.life {
            let row = try #require(drawn.part("node.\(node.id)"), "\(node.id) is not on the map")
            #expect(row.accessibilityLabel?() == "\(node.name), \(node.status)")
            let raw: Any? = row.accessibilityValue?()
            let value = raw as? String
            #expect(value == node.line)
        }
        #expect(
            drawn.part("node.computer")?.accessibilityLabel?() == "\(state.computer.name), \(state.computer.status)")
        for node in [state.computer] + state.sources + state.life {
            fake.model.selected = node.id
            await drawn.settle()
            let panel = try #require(drawn.part("panel.\(node.id)"), "\(node.id) does not open")
            let words = drawn.words(in: panel)
            var expected = [node.name, node.status]
            if !node.about.isEmpty { expected.append(node.about) }
            expected += node.facts.flatMap { [$0.label, $0.value] }
            if let title = node.recentTitle, !node.recent.isEmpty { expected.append(title) }
            expected += node.recent.flatMap { [$0.words, $0.when] }
            if let privacy = node.privacy { expected.append(privacy) }
            for control in node.controls {
                expected.append(control.label)
                if let detail = control.detail { expected.append(detail) }
                if let fix = control.fix {
                    #expect(drawn.button(fix.words, in: panel) != nil, "\(control.id) has no \(fix.words) button")
                }
                switch control.look {
                case .pills: expected += control.choices.map(\.label)
                case .button: expected += control.choices.map { "\($0.label) \(control.label)" }
                case .menu: expected += control.choices.filter { $0.id == control.now }.map(\.label)
                case .switch:
                    let isOn = drawn.isOn(control.label, in: panel)
                    #expect(isOn == (control.now == "on"), "\(control.id) is \(control.now ?? "unset")")
                }
            }
            for word in expected where !words.contains(word) { Issue.record("\(node.id) does not say: \(word)") }
            // An account is one element: its bar means nothing read alone.
            for account in node.accounts {
                let isThere = words.contains { said in
                    [account.name, account.use, account.left, account.words].allSatisfy(said.contains)
                }
                #expect(isThere, "\(node.id) misses the account \(account.id)")
            }
            if let action = node.action {
                #expect(drawn.button(action.words, in: panel) != nil, "\(node.id) has no \(action.words) button")
            }
        }
    }

    @Test("overview-health: each health has its own colour, and unknown is neither well nor broken")
    internal func coloursEachHealth() {
        #expect(OverviewMap.colour(.ok) == Brand.ok)
        #expect(OverviewMap.colour(.broken) == Brand.flag)
        #expect(OverviewMap.colour(.connecting) == Brand.ai)
        #expect(OverviewMap.colour(.unknown) == Brand.faint)
        #expect(OverviewMap.colour(.off) == Brand.faint)
    }

    @Test("overview-icons: every icon the host names is drawn, none as a letter", arguments: FakeOverview.states)
    internal func knowsEveryIcon(fixture: String) throws {
        let state: OverviewState = try FakeOverview.fixture(fixture)
        for node in [state.computer] + state.sources + state.life {
            #expect(
                OverviewIcon.isDrawn(node.icon)
                    || Integration.iconImage(
                        for: node.icon, appPath: nil, bundledDirectory: Integration.bundledMarksDirectory) != nil,
                "\(node.icon) falls back to a letter")
        }
    }

    @Test("overview-tall-panel: a panel longer than the window scrolls and never grows it")
    internal func tallPanelKeepsTheWindow() async throws {
        let fake = try FakeOverview("all-good")
        var state: OverviewState = try FakeOverview.fixture("all-good")
        state.life[0].facts = (0..<60).map { .init(label: "Made-up fact \($0)", value: "\($0)") }
        fake.overview = .success(state)
        await fake.model.read()
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()
        // A small screen already made it shorter.
        let size = drawn.window.frame.size
        fake.model.selected = state.life[0].id
        await drawn.settle()
        #expect(drawn.window.frame.size == size)
        let panel = try #require(drawn.part("panel.\(state.life[0].id)"))
        #expect(drawn.words(in: panel).contains("Made-up fact 59"))
    }

    @Test("overview-web-address: Phone shows where an assistant adds Life, whole and to copy")
    internal func phoneShowsTheWebAddress() async throws {
        let fake = try FakeOverview("all-good")
        await fake.supervisor.refresh()
        defer { fake.supervisor.stop() }
        await fake.model.read()
        let address = try #require(fake.supervisor.info?.connectorAddress)
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        fake.model.selected = "phone-app"
        await drawn.settle()
        let panel = try #require(drawn.part("panel.phone-app"))
        #expect(drawn.words(in: panel).contains(address))
        #expect(drawn.button("Copy", in: panel) != nil)
    }

    @Test(
        "overview-reading-order: VoiceOver reads the map's sources in order, then Life's parts; a covered side is silent"
    )
    internal func readsInOrder() async throws {
        let fake = try FakeOverview("all-good")
        await fake.model.read()
        let state = try #require(fake.model.state)
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        // A small screen's window: what falls outside it is read last, and never seen.
        drawn.window.setContentSize(NSSize(width: 1100, height: 600))
        await drawn.settle()
        func rows() -> [String] {
            RenderedSetupHarness.accessibilityTree(of: drawn.view)
                .compactMap { element -> String? in element.accessibilityIdentifier?() }
                .filter { $0.hasPrefix("node.") && $0 != "node.computer" }
        }
        #expect(rows() == (state.sources + state.life).map { "node.\($0.id)" })
        fake.model.selected = state.sources[0].id
        await drawn.settle()
        #expect(rows() == state.sources.map { "node.\($0.id)" })
    }
}
