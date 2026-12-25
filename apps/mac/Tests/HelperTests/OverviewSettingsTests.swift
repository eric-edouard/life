import AppKit
import Foundation
import LifeAppWire
import LifeSettingsCore
import LifeSettingsUI
import LifeWire
import SwiftUI
import Testing
@testable import LifeApp

@MainActor
@Suite("Overview settings & mode transitions", .serialized)
internal struct OverviewSettingsTests {
    @Test("overview-mode-transitions: overview, activity, and settings are mutually exclusive and close open panels")
    internal func modeTransitionsAreMutuallyExclusiveAndClosePanels() async throws {
        let fake = try FakeOverview("all-good")
        await fake.model.read()
        let model = fake.model

        #expect(model.mode == .overview)
        #expect(!model.showsActivity && !model.showsSettings)

        // Open a node panel, then switch to activity: panel closes and only activity is active.
        model.selected = "computer"
        #expect(model.selected == "computer")
        model.showsActivity = true
        #expect(model.mode == .activity)
        #expect(model.showsActivity && !model.showsSettings)
        #expect(model.selected == nil && model.importing == nil)

        // Switch directly from activity to settings: activity clears, settings becomes active, and settings load.
        model.showsSettings = true
        #expect(model.mode == .settings)
        #expect(model.showsSettings && !model.showsActivity)
        await FakeOverview.eventually("settings load on entering settings mode") { fake.settingsReads >= 1 }

        // Clearing showsActivity while in settings does not exit settings.
        model.showsActivity = false
        #expect(model.mode == .settings && model.showsSettings)

        // Switching back to activity clears settings.
        model.showsActivity = true
        #expect(model.mode == .activity)
        #expect(model.showsActivity && !model.showsSettings)

        // Clearing showsSettings while in activity does not exit activity.
        model.showsSettings = false
        #expect(model.mode == .activity && model.showsActivity)

        // Return to overview, open a panel again, and enter settings directly: panel closes.
        model.mode = .overview
        #expect(model.mode == .overview && !model.showsActivity && !model.showsSettings)
        model.selected = "computer"
        model.mode = .settings
        #expect(model.selected == nil && model.importing == nil)
        #expect(model.mode == .settings)

        // Leaving settings via showsSettings = false returns to overview.
        model.showsSettings = false
        #expect(model.mode == .overview && !model.showsSettings && !model.showsActivity)
    }

    @Test("overview-settings-gear-button: Overview header renders gear button and switches to Settings")
    internal func headerGearOpensSettings() async throws {
        let fake = try FakeOverview("all-good")
        await fake.model.read()
        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        await drawn.settle()

        #expect(drawn.button("Settings", in: drawn.view) != nil)
        #expect(drawn.button("Activity", in: drawn.view) != nil)

        try drawn.press("Settings", in: drawn.view)
        await drawn.settle()
        #expect(fake.model.mode == .settings)
        #expect(drawn.button("Back", in: drawn.view) != nil)
        #expect(drawn.button("Settings", in: drawn.view) == nil)
        #expect(drawn.button("Activity", in: drawn.view) == nil)

        try drawn.press("Back", in: drawn.view)
        await drawn.settle()
        #expect(fake.model.mode == .overview)
    }

    @Test("overview-settings-loads-fixture: entering Settings loads SettingsView and renders universal sections")
    internal func settingsViewLoadsAndRenders() async throws {
        let fixtureURL = URL(filePath: #filePath)
            .deletingLastPathComponent()
            .appending(path: "../../../../fixtures/wire/life/read_settings.json")
            .standardized
        let view = try HelperRead.decode(SettingsView.self, from: Data(contentsOf: fixtureURL))
        let fake = try FakeOverview("all-good")
        fake.settingsView = .success(view)
        await fake.model.read()

        let drawn = DrawnOverview(fake.model)
        defer { drawn.close() }
        fake.model.mode = .settings
        await FakeOverview.eventually("settings view loads into store") { fake.model.settingsStore.view != nil }
        await drawn.settle()

        let loaded = try #require(fake.model.settingsStore.view)
        let sections = SettingsFilter.sections(in: loaded, scope: .universal)
        #expect(!sections.isEmpty)
        #expect(fake.settingsReads == 1)
        let words = drawn.words(in: drawn.view).joined(separator: "\n")
        #expect(words.contains("Settings"))
        #expect(words.contains("Changes apply across Life."))
        #expect(words.contains("Back"))
    }

    @Test("overview-settings-detail-row-buttons: Info and Edit are separate sibling buttons on detail-row settings")
    internal func detailRowButtonsAreNotNested() async throws {
        let json = """
            {
              "sections": [{ "id": "general", "title": "General" }],
              "settings": [{
                "key": "budget.monthlyUsd",
                "section": "general",
                "label": "Monthly budget",
                "caption": "Caps monthly spend.",
                "value": 50,
                "default": 20,
                "isChanged": true,
                "control": { "kind": "number" },
                "rules": [],
                "info": {
                  "title": "Monthly budget",
                  "what": "Caps monthly spend.",
                  "effect": "Pauses calls at limit.",
                  "default": "$20"
                }
              }]
            }
            """
        let view = try HelperRead.decode(SettingsView.self, from: Data(json.utf8))
        let setting = try #require(view.settings.first)
        var changedTo: SettingValue?
        var openedDetail = false

        RenderedSetupHarness.launchAppOnce
        let host = NSHostingView(
            rootView: SharedSettingRow(
                setting: setting,
                value: setting.value,
                failure: nil,
                isBusy: false,
                onChange: { changedTo = $0 },
                onOpenDetail: { openedDetail = true }
            )
            .padding()
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        )
        host.sizingOptions = []
        let window = NSWindow.life(NSSize(width: 560, height: 160), resizable: false)
        window.contentView = host
        window.orderBack(nil)
        defer { window.orderOut(nil) }
        await RenderedSetupHarness.pump(host)

        func findButton(_ label: String) -> AnyObject? {
            RenderedSetupHarness.accessibilityTree(of: host).first { element in
                guard element.accessibilityRole?() == .button else { return false }
                let title = element.accessibilityTitle?()
                let desc = element.accessibilityLabel?()
                return title == label || desc == label
            }
        }

        let infoButton = try #require(findButton("Info about \(setting.label)"))
        let resetButton = try #require(findButton("Reset"))
        let editButton = try #require(findButton("Edit \(setting.label)"))
        #expect(infoButton !== editButton)
        #expect(resetButton !== editButton)

        _ = resetButton.accessibilityPerformPress?()
        await RenderedSetupHarness.pump(host)
        #expect(changedTo == .null)
        #expect(!openedDetail)

        _ = editButton.accessibilityPerformPress?()
        await RenderedSetupHarness.pump(host)
        #expect(openedDetail)
    }
}
