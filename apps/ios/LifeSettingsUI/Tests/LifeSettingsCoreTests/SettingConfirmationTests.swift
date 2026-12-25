import Foundation
import LifeSettingsCore
import LifeWire
import Testing

private func decodeSetting(_ json: String) throws -> Setting {
    try JSONDecoder().decode(Setting.self, from: Data(json.utf8))
}

@Test func unguardedChangeNeedsNoConfirmation() throws {
    let setting = try decodeSetting(
        """
        {
          "key": "openAtLogin",
          "label": "Open at login",
          "section": "computer",
          "control": { "kind": "switch" },
          "default": true,
          "value": true,
          "isChanged": false,
          "rules": []
        }
        """
    )
    #expect(SettingConfirmation.make(for: setting, to: .bool(false)) == nil)
}

@Test func confirmRuleProducesNonDestructiveConfirmation() throws {
    let setting = try decodeSetting(
        """
        {
          "key": "connector.origin",
          "label": "Remote access",
          "section": "computer",
          "control": { "kind": "switch" },
          "default": false,
          "value": false,
          "isChanged": false,
          "rules": ["confirm"],
          "info": {
            "title": "Remote access",
            "what": "Allows reaching Life away from home.",
            "effect": "Exposes your encrypted tunnel.",
            "default": "Off"
          }
        }
        """
    )
    let confirm = try #require(SettingConfirmation.make(for: setting, to: .bool(true)))
    #expect(confirm.title == "Are you sure?")
    #expect(confirm.message == "Exposes your encrypted tunnel.")
    #expect(confirm.action == "On")
    #expect(!confirm.isDestructive)
}

@Test func disableRuleTurningOffSwitchIsDestructiveTurnOff() throws {
    let setting = try decodeSetting(
        """
        {
          "key": "agentService",
          "label": "Automatic work",
          "section": "agents",
          "control": { "kind": "switch" },
          "default": true,
          "value": true,
          "isChanged": false,
          "rules": ["disable"],
          "info": {
            "title": "Automatic work",
            "what": "Runs registered agents.",
            "effect": "Stops background agent runs.",
            "default": "On"
          }
        }
        """
    )
    let confirm = try #require(SettingConfirmation.make(for: setting, to: .bool(false)))
    #expect(confirm.title == "Turn off Automatic work?")
    #expect(confirm.message == "Stops background agent runs.")
    #expect(confirm.action == "Turn off")
    #expect(confirm.isDestructive)
}

@Test func disableRuleRemovingNumericCapIsDestructiveRemoveCap() throws {
    let setting = try decodeSetting(
        """
        {
          "key": "budget.monthlyUsd",
          "label": "Spending limit",
          "section": "ai",
          "control": { "kind": "number" },
          "default": null,
          "value": 50,
          "isChanged": true,
          "rules": ["disable"]
        }
        """
    )
    let confirm = try #require(SettingConfirmation.make(for: setting, to: .null))
    #expect(confirm.title == "Remove spending cap?")
    #expect(confirm.message == "Life will no longer pause model calls at a monthly limit.")
    #expect(confirm.action == "Remove cap")
    #expect(confirm.isDestructive)
}

@Test func listRemovalProducesDestructiveRemoveConfirmation() throws {
    let setting = try decodeSetting(
        """
        {
          "key": "vocabulary",
          "label": "Custom words",
          "section": "pendant",
          "control": { "kind": "list" },
          "default": [],
          "value": ["Antigravity", "SwiftUI"],
          "isChanged": true,
          "rules": []
        }
        """
    )
    let confirm = try #require(SettingConfirmation.make(for: setting, to: .list([.string("SwiftUI")])))
    #expect(confirm.title == "Remove Antigravity?")
    #expect(confirm.message == "Removes this item from Custom words.")
    #expect(confirm.action == "Remove")
    #expect(confirm.isDestructive)
}

@Test func resettingTextProducesDestructiveResetConfirmation() throws {
    let setting = try decodeSetting(
        """
        {
          "key": "memoryLanguage",
          "label": "Language",
          "section": "memory",
          "control": { "kind": "text" },
          "default": "English",
          "value": "French",
          "isChanged": true,
          "rules": []
        }
        """
    )
    let confirm = try #require(SettingConfirmation.make(for: setting, to: .null))
    #expect(confirm.title == "Reset Language?")
    #expect(confirm.message == "Clears your current value and puts back the default (English).")
    #expect(confirm.action == "Reset")
    #expect(confirm.isDestructive)
}
