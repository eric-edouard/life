@testable import LifeWire
import Foundation
import Testing
import Wire

/// A phone updated before its computer: what v0.17.0's Life answers still decodes, and what came after it is absent,
/// never a failed read.
@Test func settingsFromAnOlderComputerDecodeWithoutWhatCameLater() throws {
    let view = try SettingsView.parsed(
        #"""
        {"sections":[{"id":"notifications","title":"Notifications"}],
         "aiOverview":{"at":"2026-11-18T10:00:00.000Z","memory":{"provider":"Claude","status":"Remaining allowance unknown"},
          "askLife":{"configured":"Agents are turned off","effective":"Off","source":"unset"},
          "agents":{"configured":"Agents are turned off","effective":"Off"}},
         "settings":[{"key":"preferences.minInterruptImpact","label":"Interrupt level","section":"notifications",
          "control":{"kind":"pills"},"default":"medium","value":"low","isChanged":true,"choices":[
           {"label":"Everything","value":"low"},{"label":"Important","value":"medium"},
           {"label":"Only the biggest","value":"high"}]},
          {"key":"preferences.autoAddDaily","label":"To-dos a day","section":"notifications",
          "control":{"kind":"stepper","min":0,"max":20},"default":3,"value":5,"isChanged":true}]}
        """#)
    #expect(view.yesterday == nil && view.automation == nil)
    #expect(view.aiOverview?.accounts == nil && view.aiOverview?.memory.usage == nil)
    #expect(view.aiOverview?.askLife.instanceId == nil)
    // The level the computer still has, by the computer's own word for it.
    let level = try #require(view.setting("preferences.minInterruptImpact"))
    #expect(level.words(level.value) == "Everything")
    #expect(view.setting("preferences.autoAddDaily")?.value.number == 5)
}

/// The facts themselves, from a computer that has them but not their newest parts.
@Test func olderFactsDecodeWithoutOtherLevelsSavedResetsOrHowLifeUnderstood() throws {
    let day = try JSONDecoder.wire.decode(
        YesterdayNotifications.self,
        from: Data(
            #"{"day":"2026-12-21","notifications":[{"id":"n1","at":"2026-12-21T10:00:00Z","title":"t","result":"pushed"}]}"#
                .utf8))
    #expect(day.notifications.first?.atLevels == nil)
    let account = try JSONDecoder.wire.decode(
        AccountPlanUsage.self,
        from: Data(
            #"{"instanceId":"a","driver":"claudeAgent","label":"A","checkedAt":"2026-12-21T10:00:00Z","windows":[]}"#
                .utf8))
    #expect(account.savedResets == nil && account.needsUsageAccess == nil)
    let line = try JSONDecoder.wire.decode(
        Instruction.self,
        from: Data(#"{"id":"i1","scope":"all","label":"x","text":"t","said":"t","at":"2026-12-21T10:00:00Z"}"#.utf8))
    #expect(line.understood == nil)
}
