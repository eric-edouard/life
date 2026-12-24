import Foundation
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeWire

// Settings → AI usage's lower pages: limits, the backup, AI by project, models and effort. Every person, account and
// project here is made up.

private func value(_ json: String) throws -> SettingValue {
    try JSONDecoder.wire.decode(SettingValue.self, from: Data(json.utf8))
}

private func setting(_ key: String, unit: String) throws -> Setting {
    let json = """
        {"key":"\(key)","label":"","section":"ai","control":{"kind":"number"},"value":1,"default":1,"isChanged":false,
         "unit":{"isBefore":false,"word":"\(unit)"}}
        """
    return try JSONDecoder.wire.decode(Setting.self, from: Data(json.utf8))
}

private func overview(
    source: String = "inherited_agents", backup: String = #""backup":"ChatGPT · Small","backupInstanceId":"b","#,
    claude: Int = 100, spare: Int? = 12
) throws -> AIAccountsOverview {
    func account(_ id: String, _ driver: String, _ label: String, _ used: Int?) -> String {
        let percent = used.map { #","usedPercent":\#($0)"# } ?? ""
        return """
            {"instanceId":"\(id)","driver":"\(driver)","label":"\(label)","checkedAt":"2026-12-21T12:00:00Z",
             "windows":[{"id":"w","kind":"session","label":"Session"\(percent)}]}
            """
    }
    let json = """
        {"at":"2026-12-21T12:00:00Z","memory":{"provider":"OpenRouter"},\(backup)
         "askLife":{"effective":"Claude · Big","configured":"","source":"\(source)","instanceId":"a"},
         "agents":{"effective":"Claude · Big","configured":"","instanceId":"a"},
         "accounts":[\(account("a", "claudeAgent", "Claude", claude)),\(account("b", "codex", "ChatGPT", spare))]}
        """
    return try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(json.utf8))
}

// MARK: Limits

@Test func aLimitMovesWithTheFingerFromWhereItStands() {
    #expect(WorkLimit.dragged(from: 60, by: 0, in: 0...100) == 60, "a touch alone changes nothing")
    #expect(WorkLimit.dragged(from: 60, by: 0.1, in: 0...100) == 70)
    #expect(WorkLimit.dragged(from: 60, by: 2, in: 0...100) == 100)
    #expect(WorkLimit.dragged(from: 60, by: -2, in: 0...100) == 0)
    #expect(WorkLimit.dragged(from: 60, by: 0.03, in: 0...1440) == 105, "minutes by the quarter hour")
    #expect(WorkLimit.dragged(from: 2, by: -0.017, in: 0.1...100) == 0.3, "tenths under 1, as he reads them")
}

@Test func aCountedLimitHasOneBlockForEachNumber() {
    let (three, none, five) = (
        WorkLimit.blocks(3, in: 1...10), WorkLimit.blocks(0, in: 0...50), WorkLimit.blocks(5, in: 0...50)
    )
    #expect(three.full == 3 && three.all == 10)
    #expect(none.full == 0 && none.all == 50 && five.full == 5)
    #expect(WorkLimit.fraction(25, in: 0...100) == 0.25 && WorkLimit.fraction(5, in: 5...5) == 0)
}

@Test func aLimitSaysItsNumberInHisWords() throws {
    #expect(WorkLimit.words(75, of: try setting("subscriptionReservePercent", unit: "%")) == "75%")
    #expect(WorkLimit.words(1, of: try setting("preferences.pastMonthWakeDelayMinutes", unit: "minutes")) == "1 minute")
    #expect(WorkLimit.words(5, of: try setting("preferences.callsPastSpendingStop", unit: "calls")) == "5 steps")
}

@Test func everyLimitHasWordsForItsTwoEnds() {
    for key in SettingsMap.limits { #expect(WorkLimit(key) != nil, "\(key)") }
    #expect(WorkLimit("made.up") == nil)
}

// MARK: Backup

/// Regression case `backup-serves-ask-life-alone`: a backup never read as serving his other agents.
@Test func theBackupServesAskLifeAlone() throws {
    let known = try overview()
    let backup = BackupAI(known)
    #expect(backup.usual?.name == "Claude" && backup.name == "ChatGPT" && backup.model == "Small")
    #expect(backup.takesOver && backup.id == "b")
    #expect(backup.sentence == "When Claude is used up, Ask Life carries on with ChatGPT.")
    #expect(backup.room == "88% left on ChatGPT now.")
    let shares = AccountShare.of(known, spending: nil, choices: [])
    #expect(AccountShare.paused(shares, in: known) == "Agents are paused. Ask Life uses your backup, ChatGPT.")
}

@Test func aBackupThatCannotTakeOverIsNeverSaidTo() throws {
    let dry = try overview(spare: 100)
    #expect(!BackupAI(dry).takesOver && BackupAI(dry).room == "ChatGPT is used up too right now.")
    let shares = AccountShare.of(dry, spending: nil, choices: [])
    #expect(AccountShare.paused(shares, in: dry)?.contains("backup") == false)

    let own = BackupAI(try overview(source: "custom"))
    #expect(!own.takesOver && own.sentence.hasPrefix("Ask Life has an AI of its own"))

    let setup = BackupAI(try overview(source: "inherited_setup"))
    #expect(setup.unused == .fromSetup && setup.sentence.hasPrefix("When Claude is used up, Ask Life waits"))
    let first = #""backup":"ChatGPT · Small","backupInstanceId":"codex","#
    #expect(BackupAI(try overview(source: "inherited_setup", backup: first)).takesOver)

    let same = BackupAI(try overview(backup: #""backup":"Claude · Small","backupInstanceId":"a","#))
    #expect(!same.takesOver && same.sentence.hasSuffix("Your backup is on the same account."))

    let nobody = BackupAI(try overview(backup: ""))
    #expect(!nobody.takesOver && nobody.sentence == "When Claude is used up, Ask Life waits until it resets.")

    let unread = BackupAI(try overview(spare: nil))
    #expect(unread.takesOver && unread.room == "Life can’t see how much is left on ChatGPT.")
}

@Test func withAutomaticWorkOffNobodyTakesOver() throws {
    func backup(_ effective: String) throws -> BackupAI {
        let json = """
            {"at":"2026-12-21T12:00:00Z","memory":{"provider":"OpenRouter"},"backup":"ChatGPT · Small",
             "backupInstanceId":"b","askLife":{"effective":"\(effective)","configured":"","source":"unset"},
             "agents":{"effective":"\(effective)","configured":""}}
            """
        return BackupAI(try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(json.utf8)))
    }
    #expect(try backup("Off").sentence == "Automatic work is off, so nobody takes over.")
    #expect(try backup("Not set").sentence == "Ask Life has no AI yet, so nobody takes over.")
    #expect(try !backup("Off").takesOver)
}

@Test func anOlderComputerNamesItsBackupAlone() throws {
    let backup = BackupAI(try overview(backup: #""backup":"ChatGPT · Small (weekly limit until Friday)","#))
    #expect(backup.id == nil && backup.name == "ChatGPT" && backup.model == "Small")
}

@Test func theServersOwnOverviewCarriesTheBackupsAccount() throws {
    let overview = try JSONDecoder.wire.decode(
        AIAccountsOverview.self, from: Data(wireText("life/read_settings_ai_accounts.json").utf8))
    #expect(overview.backupInstanceId == "claude_2" && BackupAI(overview).id == "claude_2")
}

@Test func agentsWithNoAIAreNeverJustOff() throws {
    func words(_ json: String) throws -> String {
        try JSONDecoder.wire.decode(AIAccountsOverview.Agents.self, from: Data(json.utf8)).effectiveWords
    }
    #expect(try words(#"{"effective":"Off","configured":"Agents are turned off"}"#) == "Automatic work is off")
    #expect(try words(#"{"effective":"No account","configured":"","hasNoAccount":true}"#) == "No account yet")
    #expect(try words(#"{"effective":"Not set","configured":"","hasNoAccount":true}"#) == "Not chosen yet")
    #expect(try words(#"{"effective":"Claude · Big","configured":""}"#) == "Claude, Big")
}

// MARK: AI by project

private let names = [
    AgentScopeName(id: "area:home", name: "Home"), AgentScopeName(id: "project:kitchen", name: "Kitchen renovation"),
]

@Test func oneProjectChangesAndTheOthersStay() throws {
    let held = AgentScopes(
        try value(#"{"project:kitchen":{"allowed":["b"]},"project:old-shed":{"selection":{"instanceId":"a"}}}"#))
    #expect(held.list(named: names).map(\.name) == ["Kitchen renovation", "Old shed"])
    #expect(held.rest(of: names).map(\.id) == ["area:home"])

    let next = AgentScopes(held.starting("project:kitchen", on: try value(#"{"instanceId":"b"}"#)))
    #expect(next.scope("project:kitchen", named: names).starts == "b")
    #expect(next.scope("project:kitchen", named: names).allowed == ["b"])
    #expect(next.scope("project:old-shed", named: names).starts == "a")

    let gone = AgentScopes(held.removing("project:kitchen"))
    #expect(gone.removing("project:old-shed") == .null, "the last one removed is Life's default")
}

/// Regression case `ai-by-project-signed-out`: an AI he left out stays out while it is signed out and not listed, and
/// one he adds later was never let in.
@Test func lettingOneAIInNeverLetsInOneThatIsSignedOut() throws {
    let all = ["a", "b", "signed-out"]
    let one = AgentScopes(AgentScopes(.null).letting("a", see: "area:home", false, of: all))
    let two = AgentScopes(one.letting("signed-out", see: "area:home", false, of: all))
    let again = AgentScopes(two.letting("a", see: "area:home", true, of: ["a", "b"])).scope("area:home", named: names)
    #expect(again.allowed == ["b", "a"])
    #expect(!again.mayBeSeen(by: "signed-out") && !again.mayBeSeen(by: "added-later"))
}

@Test func backToTheUsualAIIsNoChoiceOfHis() throws {
    let held = AgentScopes(
        try value(#"{"area:home":{"selection":{"instanceId":"a"}},"project:kitchen":{"allowed":["b"]}}"#))
    let next = held.starting("area:home", on: .null)
    #expect(next == (try value(#"{"project:kitchen":{"allowed":["b"]}}"#)))
    #expect(
        AgentScopes(try value(#"{"area:home":{"selection":{"instanceId":"a"}}}"#)).starting("area:home", on: .null)
            == .null)
    #expect(AgentScopes(try value(#"{"area:home":{}}"#)).list(named: names).isEmpty)
}

@Test func aProjectFollowsItsAreaToo() throws {
    let names = [
        AgentScopeName(id: "area:home", name: "Home"),
        AgentScopeName(id: "project:kitchen", name: "Kitchen", area: "area:home"),
    ]
    let held = AgentScopes(
        try value(
            #"{"area:home":{"allowed":["a","b"],"selection":{"instanceId":"a"}},"project:kitchen":{"allowed":["b","c"]}}"#
        ))
    let kitchen = held.scope("project:kitchen", named: names)
    #expect(kitchen.only == ["b"] && kitchen.isLeftOutByArea("c") && !kitchen.mayBeSeen(by: "a"))
    #expect(kitchen.starts == "a" && kitchen.picked == nil)
    #expect(kitchen.afterRemoval == "It then follows what you chose for Home.")
    #expect(
        AgentScopes(.null).scope("project:kitchen", named: names).afterRemoval.hasSuffix(
            "unless its area says otherwise."))
}

@Test func theAIThatStartsAndTheLastOneCannotBeLeftOut() {
    let both = AgentScope(id: "x", name: "X", selection: .record(["instanceId": .string("a")]))
    #expect(AgentScopes.refusal(leavingOut: "a", of: both, accounts: ["a", "b"], name: "Claude") != nil)
    #expect(AgentScopes.refusal(leavingOut: "b", of: both, accounts: ["a", "b"], name: "ChatGPT") == nil)
    let one = AgentScope(id: "x", name: "X", allowed: ["b"])
    #expect(AgentScopes.refusal(leavingOut: "b", of: one, accounts: ["a", "b"], name: "ChatGPT") != nil)
}

/// The same answers as the server's `isScopesWideningOf`: what lets another AI see more is asked about first.
@Test func lettingAnotherAISeeMoreIsWider() throws {
    let onlyB = try value(#"{"x":{"allowed":["b"]}}"#)
    let both = try value(#"{"x":{"allowed":["a","b"]}}"#)
    #expect(AgentScopes.isWider(both, than: onlyB) && !AgentScopes.isWider(onlyB, than: both))
    #expect(AgentScopes.isWider(.null, than: onlyB) && !AgentScopes.isWider(onlyB, than: .null))
    #expect(AgentScopes.isWider(try value(#"{"x":{"selection":{"instanceId":"a"}}}"#), than: .null))
}

// MARK: Thinking

@Test func theDeeperItThinksTheMoreDotsWhateverT3sOrder() throws {
    func choice(_ effort: String) -> String {
        """
        {"label":"","value":{"instanceId":"a","model":"m","options":[{"id":"effort","value":"\(effort)"}]},
         "agent":{"account":"Claude","instanceId":"a","model":"M","modelId":"m","effort":"\(effort)"}}
        """
    }
    func picked(_ effort: String) throws -> SettingValue {
        try value(#"{"instanceId":"a","model":"m","options":[{"id":"effort","value":"\#(effort)"}]}"#)
    }
    let json = "[\(["high", "low", "medium"].map(choice).joined(separator: ","))]"
    let choices = try JSONDecoder.wire.decode([Setting.Choice].self, from: Data(json.utf8))
    let depths = try ["low", "medium", "high"].map { ThinkingDepth(try picked($0), in: choices) }
    #expect(depths.map(\.full) == [5, 9, 14] && depths.allSatisfy(\.isSet))
    #expect(depths[0].words == "Quick, and light on your plan")
    let unset = ThinkingDepth(try value(#"{"instanceId":"a","model":"m"}"#), in: choices)
    #expect(!unset.isSet && unset.words == "Its usual thinking")
    #expect(ThinkingDepth(try picked("made-up"), in: choices).words == nil, "an effort it can't place claims nothing")
}

// MARK: The to-do app

@Test func aMissingToDoAppIsNamed() {
    #expect(TodoApp.missing(.null, isWindows: false).detail == "Apple Reminders or Google Tasks")
    #expect(TodoApp.missing(nil, isWindows: true).detail == "Google Tasks")
    let reminders = SettingValue.record(["backend": .string("reminders")])
    #expect(TodoApp.missing(reminders, isWindows: true).detail == "Life can’t use Apple Reminders on this computer")
}
