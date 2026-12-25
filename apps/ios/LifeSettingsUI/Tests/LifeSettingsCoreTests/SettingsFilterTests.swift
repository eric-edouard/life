import Foundation
import LifeSettingsCore
import LifeWire
import Testing

private func makeSampleView() throws -> SettingsView {
    let json = """
        {
          "sections": [
            { "id": "appearance", "title": "Appearance" },
            { "id": "pendant", "title": "Voice" },
            { "id": "computer", "title": "Your computer" },
            { "id": "memory", "title": "Memory" }
          ],
          "settings": [
            {
              "key": "phone.appearance",
              "label": "Appearance",
              "section": "appearance",
              "control": { "kind": "pills" },
              "default": "auto",
              "value": "dark",
              "isChanged": true,
              "rules": []
            },
            {
              "key": "phone.pendantLight",
              "label": "Light brightness",
              "section": "pendant",
              "needs": "pendant",
              "control": { "kind": "stepper", "min": 0, "max": 100 },
              "default": 50,
              "value": 50,
              "isChanged": false,
              "rules": []
            },
            {
              "key": "voice.pendantBattery",
              "label": "Pendant battery",
              "section": "pendant",
              "needs": "pendant",
              "control": { "kind": "switch" },
              "default": true,
              "value": true,
              "isChanged": false,
              "rules": []
            },
            {
              "key": "voice.transcriber",
              "label": "Speech to text",
              "caption": "Who writes down your voice?",
              "section": "pendant",
              "control": { "kind": "pills" },
              "default": "local",
              "value": "cloud",
              "isChanged": true,
              "rules": []
            },
            {
              "key": "host.unlockFromPhone",
              "label": "Unlock from iPhone",
              "section": "computer",
              "control": { "kind": "switch" },
              "default": false,
              "value": false,
              "isChanged": false,
              "rules": []
            },
            {
              "key": "openAtLogin",
              "label": "Open at login",
              "caption": "Start Life with your computer",
              "section": "computer",
              "control": { "kind": "switch" },
              "default": true,
              "value": true,
              "isChanged": false,
              "rules": []
            },
            {
              "key": "reporting.diagnostics",
              "label": "Error reports",
              "section": "memory",
              "control": { "kind": "switch" },
              "default": false,
              "value": true,
              "isChanged": true,
              "rules": ["developer"]
            }
          ]
        }
        """
    return try JSONDecoder().decode(SettingsView.self, from: Data(json.utf8))
}

@Test func universalScopeFiltersPhonePendantAndUnlockFromPhone() throws {
    let view = try makeSampleView()
    let universalKeys = SettingsFilter.visibleSettings(in: view, scope: .universal).map(\.key)
    #expect(universalKeys == ["voice.transcriber", "openAtLogin", "reporting.diagnostics"])

    let allKeys = SettingsFilter.visibleSettings(in: view, scope: .all).map(\.key)
    #expect(allKeys.count == 7)
}

@Test func sectionsDropEmptyAndExcludeDeveloperByDefault() throws {
    let view = try makeSampleView()
    let sections = SettingsFilter.sections(in: view, scope: .universal)
    // "appearance" dropped (only phone.appearance), "memory" dropped (only developer setting),
    // "pendant" kept because voice.transcriber is a Mac-relevant voice setting.
    #expect(sections.map(\.section.id) == ["pendant", "computer"])
    #expect(sections[0].settings.map(\.key) == ["voice.transcriber"])
    #expect(sections[1].settings.map(\.key) == ["openAtLogin"])

    let withDeveloper = SettingsFilter.sections(in: view, scope: .universal, excludeDeveloper: false)
    #expect(withDeveloper.map(\.section.id) == ["pendant", "computer", "memory"])
}

@Test func changedAndDeveloperFiltersRespectScope() throws {
    let view = try makeSampleView()
    #expect(
        SettingsFilter.changedSettings(in: view, scope: .universal).map(\.key)
            == ["voice.transcriber", "reporting.diagnostics"]
    )
    #expect(
        SettingsFilter.changedSettings(in: view, scope: .all).map(\.key)
            == ["phone.appearance", "voice.transcriber", "reporting.diagnostics"]
    )
    #expect(SettingsFilter.developerSettings(in: view, scope: .universal).map(\.key) == ["reporting.diagnostics"])
}

@Test func searchUsesMatchesAndRespectsScope() throws {
    let view = try makeSampleView()
    #expect(SettingsFilter.search("   ", in: view, scope: .universal).isEmpty)
    #expect(SettingsFilter.search("appearance", in: view, scope: .universal).isEmpty)
    #expect(SettingsFilter.search("appearance", in: view, scope: .all).map(\.key) == ["phone.appearance"])
    #expect(SettingsFilter.search("voice", in: view, scope: .universal).map(\.key) == ["voice.transcriber"])
    #expect(SettingsFilter.search("diagnostics", in: view, scope: .universal).map(\.key) == ["reporting.diagnostics"])
}
