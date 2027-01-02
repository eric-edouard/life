import Foundation
import LifeNavigation
import LifeSettingsMeta
import Testing

struct SettingsColumnRowTests {
    @Test func everySettingsPathMapsToExpectedColumnRow() {
        let cases: [(SettingsPath, SettingsColumnRow)] = [
            (.area(.pendant), .pendant),
            (.area(.phone), .phone),
            (.area(.computer), .computer),
            (.area(.interruptions), .interruptions),
            (.area(.automation), .automation),
            (.area(.aiUsage), .aiUsage),
            (.area(.privacy), .privacy),
            (.area(.security), .security),
            (.more(.computer), .computer),
            (.defaults(.privacy), .changedByYou),
            (.defaults(nil), .changedByYou),
            (.ai(.memory), .aiUsage),
            (.ai(.agents), .aiUsage),
            (.ai(.spendingLimit), .aiUsage),
            (.ai(.limits), .aiUsage),
            (.ai(.models), .aiUsage),
            (.all, .allSettings),
            (.developer, .developer),
            (.section("custom"), .computer),
            (.value(SettingsMap.notificationWording), .interruptions),
            (.value(SettingsMap.nightlyReport), .interruptions),
            (.value("some.other.key"), .allSettings),
            (.phone(.connection), .computer),
            (.phone(.pair), .computer),
            (.phone(.phoneBackup), .computer),
            (.phone(.permissions), .phone),
            (.phone(.diagnostics), .phone),
            (.history, .automation),
            (.preferences, .preferences),
            (.preference("personality"), .preferences),
            (.learnedSkill("skill-1"), .preferences),
            (.vault, .vault),
            (.vaultPart(.logins), .vault),
            (.vaultPart(.cards), .vault),
            (.vaultPart(.computerPassword), .vault),
            (.vaultPart(.sites), .vault),
            (.vaultPart(.onePassword), .vault),
            (.vaultPart(.sync), .vault),
            (.codes, .security),
            (.updates, .computer),
            (.ownerVoice, .pendant),
            (.ownerVoiceRecording, .pendant),
            (.ownerVoicePractice, .pendant),
            (.voiceRecognition, .pendant),
            (.lightGuide, .pendant),
            (.pendantLight, .pendant),
            (.pendantChange, .pendant),
            (.speechToText, .pendant),
            (.recordingPrivacy, .pendant),
            (.newVoices, .pendant),
            (.textAndSpacing, .phone),
            (.profile(.called), .privacy),
            (.privacy(.sources), .privacy),
            (.privacy(.connectedApps), .privacy),
            (.agent("agent-1"), .automation),
            (.reconnectNetwork(source: "whatsapp", label: "WhatsApp"), .phone),
            (.chatFilter(id: nil), .phone),
            (.computerSleep, .computer),
            (.rememberedScreen, .computer),
            (.connectionAndSetup, .computer),
            (.computerSetup, .computer),
            (.messagingNetworks, .phone),
            (.messagingNetwork("whatsapp"), .phone),
            (.messageNotifications, .interruptions),
            (.notificationSounds, .interruptions),
            (.notificationSound(.kind("message")), .interruptions),
            (.chatFilters, .phone),
            (.agents, .automation),
            (.connectionDetails, .computer),
            (.goalEdit(1), .privacy),
            (.addLanguage, .privacy),
        ]

        for (path, expected) in cases {
            #expect(SettingsColumnRow.row(for: path) == expected)
        }
        #expect(SettingsColumnRow.selectedRow(for: []) == .overview)
        #expect(SettingsColumnRow.selectedRow(for: [.area(.security), .vault]) == .vault)
        #expect(SettingsColumnRow.selectedRow(for: [.area(.security), .vault, .vaultPart(.sync)]) == .vault)
        #expect(SettingsColumnRow.selectedRow(for: [.vault, .codes]) == .security)
        #expect(SettingsColumnRow.selectedRow(for: [.area(.security), .codes]) == .security)
    }

    @Test func everySettingsLinkMapsToNonOverviewColumnRow() {
        for (name, steps) in SettingsLinks.pages {
            #expect(!steps.isEmpty, "SettingsLinks.\(name) should not be empty")
            let selected = SettingsColumnRow.selectedRow(for: steps)
            #expect(selected != .overview, "SettingsLinks.\(name) should select a specific row")
        }
        // Overview panel chips all map to expected rows.
        #expect(SettingsColumnRow.row(for: .messagingNetwork("whatsapp")) == .phone)
        #expect(SettingsColumnRow.row(for: .privacy(.sources)) == .privacy)
        #expect(SettingsColumnRow.row(for: .rememberedScreen) == .computer)
        #expect(SettingsColumnRow.row(for: .agents) == .automation)
        #expect(SettingsColumnRow.row(for: .updates) == .computer)
        #expect(SettingsColumnRow.row(for: .computerSetup) == .computer)
    }

    @Test func macSectionsShowPendantAndToggleDeveloper() {
        let withoutDev = SettingsColumnRow.macSections(showsDeveloper: false).flatMap { $0 }
        let withDev = SettingsColumnRow.macSections(showsDeveloper: true).flatMap { $0 }
        #expect(withoutDev.contains(.pendant))
        #expect(!withoutDev.contains(.developer))
        #expect(withDev.contains(.developer))
        #expect(withoutDev.first == .overview)
    }

    @Test func changedByYouIsOneRowThereOnlyWhenAsked() {
        let without = SettingsColumnRow.macSections(showsDeveloper: true).flatMap { $0 }
        let with = SettingsColumnRow.macSections(showsDeveloper: true, showsChangedByYou: true).flatMap { $0 }
        #expect(!without.contains(.changedByYou))
        #expect(with.suffix(3) == [.allSettings, .changedByYou, .developer])
        #expect(SettingsColumnRow.changedByYou.path == .defaults(nil))
    }

    @Test func foldedRoutesLandOnTheirAreaPage() {
        for area in SettingsArea.allCases {
            #expect(SettingsColumnRow.macPath(.more(area)) == .area(area))
            #expect(SettingsColumnRow.macPath(.defaults(area)) == .defaults(nil))
        }
        #expect(SettingsColumnRow.macPath(.connectionAndSetup) == .area(.computer))
        #expect(SettingsColumnRow.macPath(.ai(.limits)) == .ai(.limits))
        for (name, steps) in SettingsLinks.pages {
            let pages = steps.reduce(into: [SettingsPath]()) { $0 = SettingsColumnRow.macPages($0, adding: $1) }
            #expect(!pages.contains { SettingsColumnRow.macPath($0) != $0 }, "SettingsLinks.\(name)")
        }
    }

    @Test func aFoldedStepGoesBackToItsAreaOrIsPushed() {
        let pages = { (name: String) in
            (SettingsLinks.pages[name] ?? []).reduce(into: [SettingsPath]()) {
                $0 = SettingsColumnRow.macPages($0, adding: $1)
            }
        }
        #expect(pages("computer/more") == [.area(.computer)])
        #expect(pages("computer/defaults") == [.defaults(nil)])
        #expect(pages("ai-usage/limits") == [.area(.aiUsage), .ai(.limits)])
        // From All settings, Back returns there.
        #expect(SettingsColumnRow.macPages([.all], adding: .more(.privacy)) == [.all, .area(.privacy)])
        // A deeper page asking for its own place goes back to it.
        #expect(
            SettingsColumnRow.macPages([.area(.computer), .updates], adding: .connectionAndSetup)
                == [.area(.computer)])
        #expect(SettingsColumnRow.macPages([.area(.computer)], adding: .updates) == [.area(.computer), .updates])
    }

    @Test func floatingColumnButtonShowsOnOverviewAndSingleAreaOnly() {
        #expect(SettingsColumnRow.showsFloatingColumnButton(isColumnFloating: true, pushedCount: 0))
        #expect(SettingsColumnRow.showsFloatingColumnButton(isColumnFloating: true, pushedCount: 1))
        #expect(!SettingsColumnRow.showsFloatingColumnButton(isColumnFloating: true, pushedCount: 2))
        #expect(!SettingsColumnRow.showsFloatingColumnButton(isColumnFloating: false, pushedCount: 0))
        #expect(!SettingsColumnRow.showsFloatingColumnButton(isColumnFloating: false, pushedCount: 1))
    }

    @Test func escapeDeduplicatorDropsCrossSourceDoubleDeliveryOnly() {
        var dedup = SettingsEscapeDeduplicator()
        let first = dedup.shouldHandle(source: .webView, at: 10.0)
        #expect(first)
        // Same keypress delivered by SwiftUI shortcut 5ms later is dropped.
        let duplicate = dedup.shouldHandle(source: .shortcut, at: 10.005)
        #expect(!duplicate)
        // Rapid second press from the same source always runs.
        let secondSame = dedup.shouldHandle(source: .webView, at: 10.05)
        #expect(secondSame)
        // Cross-source after window runs normally.
        let laterOther = dedup.shouldHandle(source: .shortcut, at: 10.25)
        #expect(laterOther)

        // Search field Escape + window cancel shortcut echo in the same press performs one step.
        var fieldDedup = SettingsEscapeDeduplicator()
        let fieldPress = fieldDedup.shouldHandle(source: .searchField, at: 20.0)
        #expect(fieldPress)
        let windowEcho = fieldDedup.shouldHandle(source: .shortcut, at: 20.005)
        #expect(!windowEcho)
        // Fast real double Escape: press 1 drops field focus, press 2 arrives as .shortcut 100ms later -> runs!
        let fastSecondPress = fieldDedup.shouldHandle(source: .shortcut, at: 20.10)
        #expect(fastSecondPress)
        // Two real Escape presses from the search field also perform two steps.
        var twoFieldDedup = SettingsEscapeDeduplicator()
        let firstField = twoFieldDedup.shouldHandle(source: .searchField, at: 30.0)
        let secondField = twoFieldDedup.shouldHandle(source: .searchField, at: 30.05)
        #expect(firstField)
        #expect(secondField)
    }

    @Test func macSettingsAvailabilityExcludesPhoneOnlyRoutesAndUnlockFromPhone() {
        #expect(!MacSettingsAvailability.isSettingAvailable(SettingsMap.unlockFromPhone))
        #expect(MacSettingsAvailability.isSettingAvailable("host.neverSleep"))
        #expect(MacSettingsAvailability.isPathAvailable(.area(.pendant)))
        #expect(!MacSettingsAvailability.isPathAvailable(.more(.pendant)))
        #expect(!MacSettingsAvailability.isPathAvailable(.phone(.phoneBackup)))
        #expect(MacSettingsAvailability.isPathAvailable(.phone(.permissions)))
        #expect(!MacSettingsAvailability.isPathAvailable(.ownerVoice))
        #expect(!MacSettingsAvailability.isPathAvailable(.vaultPart(.cards)))
        #expect(!MacSettingsAvailability.isPathAvailable(.vaultPart(.computerPassword)))
        #expect(MacSettingsAvailability.isPathAvailable(.vaultPart(.logins)))
        #expect(MacSettingsAvailability.isPathAvailable(.vaultPart(.sync)))
        #expect(MacSettingsAvailability.isPathAvailable(.area(.computer)))
        #expect(MacSettingsAvailability.isPathAvailable(.computerSleep))
    }

    @Test func settingsNeedsMarkedAreasIncludesEveryAlert() {
        let alerts: [SettingsAlert] = [
            .signedOut(source: "whatsapp", name: "WhatsApp"),
            .pendantFull,
            .backupStopped,
        ]
        let needs = SettingsNeeds(all: alerts, setup: nil, reminders: SettingsReminders(), now: Date())
        #expect(needs.markedAreas == Set([.phone, .pendant, .computer]))
        #expect(MacColumnLayout.settingsMapTarget == OverviewNodeSettings.mapTargetWidth)
    }
}
