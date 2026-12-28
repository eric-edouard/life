import LifeNavigation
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
            (.defaults(.privacy), .privacy),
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
            (.vault, .security),
            (.updates, .computer),
            (.ownerVoice, .pendant),
            (.ownerVoiceRecording, .pendant),
            (.ownerVoicePractice, .pendant),
            (.voiceRecognition, .pendant),
            (.lightGuide, .pendant),
            (.speechToText, .computer),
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

    @Test func macSectionsHidePendantAndToggleDeveloper() {
        let withoutDev = SettingsColumnRow.macSections(showsDeveloper: false).flatMap { $0 }
        let withDev = SettingsColumnRow.macSections(showsDeveloper: true).flatMap { $0 }
        #expect(!withoutDev.contains(.pendant))
        #expect(!withoutDev.contains(.developer))
        #expect(withDev.contains(.developer))
        #expect(withoutDev.first == .overview)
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
        #expect(dedup.shouldHandle(source: .webView, at: 10.0))
        // Same keypress delivered by SwiftUI shortcut 5ms later is dropped.
        #expect(!dedup.shouldHandle(source: .shortcut, at: 10.005))
        // Rapid second press from the same source always runs.
        #expect(dedup.shouldHandle(source: .webView, at: 10.05))
        // Cross-source after window runs normally.
        #expect(dedup.shouldHandle(source: .shortcut, at: 10.25))
    }

    @Test func settingsNeedsMarkedAreasIncludesEveryAlert() {
        let alerts: [SettingsAlert] = [.memoryAIStopped, .pendantFull, .backupStopped]
        let needs = SettingsNeeds(all: alerts, setup: nil, reminders: SettingsReminders(), now: .now)
        #expect(needs.markedAreas == Set([.aiUsage, .pendant, .computer]))
        #expect(MacColumnLayout.settingsMapTarget == OverviewNodeSettings.mapTargetWidth)
    }
}
