@testable import LifeWire
import Foundation
import Testing
import Wire

/// The facts Settings' pictures draw, decoded from what Life's server tests wrote.
@Test func automationLevelDecodesAndItsUndoGoesBackAsItCame() throws {
    let automation = try JSONDecoder.wire.decode(
        Automation.self, from: Data(wireText("life/read_settings_automation.json").utf8))
    #expect(automation.level == .wait && !automation.needsTodoApp)
    #expect(automation.levels.map(\.id) == [.wait, .ask, .small])
    #expect(automation.levels.map(\.needsConfirm) == [false, true, true])
    #expect(automation.levels.last?.parts["autoAdd"] == true)

    let change = try AutomationChange.parsed(wireText("life/change_setting_automation_level.json"))
    #expect(change.level == .small && change.note == nil)
    let undo = try #require(change.undo)
    let sent = try JSONEncoder().encode(SettingChangeRequest.undoAutomation(undo))
    let text = try #require(String(bytes: sent, encoding: .utf8))
    #expect(text.contains("requestedWorkSince") && text.contains("automationLevel") && !text.contains("confirmed"))
}

@Test func accountsKeepTheirOwnUsageAndAPassedResetIsUnknown() throws {
    let overview = try JSONDecoder.wire.decode(
        AIAccountsOverview.self, from: Data(wireText("life/read_settings_ai_accounts.json").utf8))
    let accounts = try #require(overview.accounts)
    #expect(accounts.map(\.instanceId) == ["claudeAgent", "claude_2"])
    #expect(accounts[0].windows.first?.usedPercent == nil && accounts[0].needsUsageAccess == true)
    #expect(accounts[0].unavailable == .probeFailed)
    #expect(accounts[1].windows.first?.usedPercent == 10 && accounts[1].windows.first?.kind == .weekly)
    #expect(accounts[1].savedResets?.count == 1)
    #expect(overview.agents.instanceId == "claude_2" && overview.memory.usage == nil)
}

@Test func yesterdaysNotificationsSayWhichInstructionDecided() throws {
    let yesterday = try JSONDecoder.wire.decode(
        YesterdayNotifications.self, from: Data(wireText("life/read_settings_yesterday.json").utf8))
    #expect(yesterday.notifications.map(\.result) == [.pushed, .silent, .held])
    #expect(yesterday.notifications[0].letThroughBy?.count == 1 && yesterday.notifications[1].heldUntil != nil)
    let other = yesterday.notifications[1].atLevels
    #expect(other?.asked.result == .silent && other?.asked.isAbout == true && other?.high.isAbout == nil)
    #expect(yesterday.notifications[2].atLevels == nil)
}

@Test func openRouterSpendingKeepsChargedAndListPriceApart() throws {
    let openRouter = try #require(
        try ModelSpending.parsed(wireText("life/read_model_spending.json")).openRouter)
    #expect(openRouter.memoryAndVoice.meteredUsageCost.amount == 0.25)
    #expect(openRouter.memoryAndVoice.monthEnd == nil && openRouter.creditLeft == nil)
    #expect(openRouter.agents.tokens == 1000)
}
