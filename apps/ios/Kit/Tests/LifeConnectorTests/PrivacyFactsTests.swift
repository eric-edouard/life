import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation
@testable import LifeSettingsMeta

private func view(_ rows: [String]) throws -> SettingsView {
    try JSONDecoder.json().decode(
        SettingsView.self, from: Data(#"{"sections":[],"settings":[\#(rows.joined(separator: ","))]}"#.utf8))
}

private func row(_ key: String, _ value: String, _ more: String = "") -> String {
    #"{"key":"\#(key)","label":"\#(key)","section":"x","value":\#(value),"isChanged":true\#(more)}"#
}

/// The memory on `engine`; Ask Life and the agents on account "a", which `driver` runs and he calls `named`.
private func overview(
    engine: String, driver: String, named: String, askLife: String = "a", more: String = ""
) throws -> AIAccountsOverview {
    let text = """
        {"at":"2026-12-21T22:30:00Z","memory":{"provider":"Memory’s","engine":"\(engine)"},
         "askLife":{"effective":"\(named) · big","configured":"","source":"custom","instanceId":"\(askLife)"},
         "agents":{"effective":"\(named) · big","configured":"","instanceId":"a"},
         "accounts":[\(account("a", driver, named))\(more)]}
        """
    return try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(text.utf8))
}

private func account(_ id: String, _ driver: String, _ label: String) -> String {
    #"{"instanceId":"\#(id)","driver":"\#(driver)","label":"\#(label)","checkedAt":"2026-12-21T22:30:00Z","windows":[]}"#
}

@Test func directAttemptsAreOptionalAndCategoriesAreBounded() throws {
    let absent = try overview(engine: "model", driver: "test", named: "Account")
    #expect(absent.privacy == nil)
    let text =
        #"{"coverage":"partial","since":"2026-12-29T11:00:00Z","events":[{"at":"2026-12-29T18:00:00Z","recipient":"openrouter","categories":["text"],"outcome":"attempted"},{"at":"2026-12-29T17:00:00Z","recipient":"openrouter","categories":["text","image"],"outcome":"attempted"}]}"#
    let activity = try JSONDecoder.wire.decode(AIAccountsOverview.Activity.self, from: Data(text.utf8))
    #expect(activity.events.map(\.materials) == ["Text", "Text and pictures"])
    let other = text.replacingOccurrences(of: "image", with: "other")
    let unknown = try JSONDecoder.wire.decode(AIAccountsOverview.Activity.self, from: Data(other.utf8))
    #expect(unknown.events.last?.materials == "Unknown")
}

@Test func speechGoesToMicrosoftOnlyWhereHeChoseIt() throws {
    let home = try view([
        row("voice.transcriber", "null"),
        row("voice.heyLifeTranscriber", #""local""#),
    ])
    #expect(DataRecipient.speechShared(in: home).isEmpty)
    let away = try view([row("voice.transcriber", #""mai""#)])
    #expect(DataRecipient.speechShared(in: away) == ["All recordings"])
}

@Test func aRecipientIsNeverLeftOutInSilence() throws {
    let nothing = DataRecipient.all(in: try view([]), overview: nil, agents: nil)
    #expect(nothing.recipients.map(\.id) == ["apple"])
    #expect(nothing.unknown == ["your AI", "speech to text", "usage and diagnostics"])

    let unread = row("agentService.scopes", "null", #","isUnavailable":true"#)
    let some = DataRecipient.all(in: try view([unread]), overview: nil, agents: nil)
    #expect(some.unknown.contains("AI for some projects"))

    let reports = DataRecipient.reportKeys.enumerated().map { row($1, $0 == 0 ? "true" : "false") }
    let speech = DataRecipient.speechKeys.map { row($0, #""local""#) }
    let scope = row(
        "agentService.scopes",
        #"{"project:garden":{"selection":{"instanceId":"other","model":"m"}},"project:pond":{"selection":{"instanceId":"codex"}},"project:shed":{"selection":{"instanceId":"claude"}}}"#
    )
    let known = DataRecipient.all(
        in: try view(reports + speech + [scope]),
        overview: try overview(engine: "openrouter", driver: "claudeAgent", named: "Work"),
        agents: nil)
    #expect(known.unknown.isEmpty)
    // An account by its company's name, once each, and never by its id or his name for it.
    #expect(
        known.recipients.map(\.name) == ["OpenRouter", "Claude", "Another AI", "ChatGPT", "Apple", "Life’s developer"])
    #expect(known.recipients.last?.gets == "Some diagnostics")
}

@Test func oneCompanyWithBothJobsIsOneRecipient() throws {
    let both = try overview(engine: "claude", driver: "claudeAgent", named: "Work")
    let all = DataRecipient.all(in: try view([]), overview: both, agents: nil)
    let claude = try #require(all.recipients.first)
    #expect(all.recipients.count == 2 && claude.buildsMemory && claude.runsAgents)
}

@Test func anAccountsNameNeverHidesWhoReceives() throws {
    // A Codex account he calls "Claude", beside a real Claude.
    let misnamed = try overview(engine: "claude", driver: "codex", named: "Claude")
    let two = DataRecipient.all(in: try view([]), overview: misnamed, agents: nil).recipients
    #expect(two.map(\.name) == ["Claude", "ChatGPT", "Apple"])
    #expect(two.map(\.product) == [.claude, .chatgpt, .apple])

    // The same for a project's own account, signed out and so not listed: its id says who it is.
    let scope = row(
        "agentService.scopes", #"{"project:garden":{"selection":{"instanceId":"codex_0123456789ab"}}}"#)
    let onClaude = try overview(engine: "openrouter", driver: "claudeAgent", named: "ChatGPT")
    let project = DataRecipient.all(in: try view([scope]), overview: onClaude, agents: nil).recipients
    #expect(project.map(\.name) == ["OpenRouter", "Claude", "ChatGPT", "Apple"])

    // Pi sends to whichever company he set, so two of its accounts stay two, by his names for them.
    let onPi = try overview(
        engine: "claude", driver: "pi", named: "Garden", askLife: "b", more: "," + account("b", "pi", "Pond"))
    let pis = DataRecipient.all(in: try view([]), overview: onPi, agents: nil).recipients
    #expect(pis.map(\.name) == ["Claude", "Pond", "Garden", "Apple"])
}

@Test func theMemorysAIThatAProjectRunsOnIsOneRecipientThatSaysBoth() throws {
    let apart = try overview(engine: "claude", driver: "codex", named: "Work")
    let scope = row(
        "agentService.scopes",
        #"{"project:garden":{"selection":{"instanceId":"claudeAgent"}},"project:pond":{"selection":{"instanceId":"claudeAgent_0123456789ab"}}}"#
    )
    let all = DataRecipient.all(in: try view([scope]), overview: apart, agents: nil).recipients
    #expect(all.map(\.name) == ["Claude", "ChatGPT", "Apple"])
    let claude = try #require(all.first)
    #expect(claude.id == AccountShare.memoryID && claude.kind == .memoryAndSomeAgents)
    #expect(claude.buildsMemory && claude.runsAgents && claude.gets == "Messages, notes, some agents’ work")
}

@Test func anAccountLifeHasNoNameForIsCalledByItsProduct() {
    #expect(DataRecipient.product(ofAccount: "codex_0123456789ab") == "ChatGPT")
    #expect(
        DataRecipient.product(ofAccount: "claudeAgent") == "Claude" && DataRecipient.product(ofAccount: "pi") == "Pi")
    #expect(DataRecipient.product(ofAccount: "someday_0123456789ab") == "Another AI")
}

@Test func aSourceSaysWhetherItIsReadHiddenOrOff() throws {
    let choices =
        #","choices":[{"label":"Notes","value":"notes"},{"label":"LINE","value":"line"},{"label":"Git","value":"git"}]"#
    let settings = try view([row("sources", #"["notes","line"]"#, choices), row(HiddenSources.key, #"["notes"]"#)])
    let line = """
        [{"id":"network:line","name":"LINE","group":"messaging","icon":"line","privacy":"","requirements":[],
          "state":"waiting_on_user","source":"line","needsSignIn":true}]
        """
    let list = try JSONDecoder.json().decode(IntegrationList.self, from: Data(line.utf8))
    let sources = try #require(DataSource.all(in: settings, integrations: list))
    #expect(sources.map(\.word) == ["Hidden", "Signed out", "Off"])
    #expect(sources.map(\.isInUse) == [true, true, false])
    #expect(DataSource.all(in: try view([]), integrations: list) == nil, "unread is not off")
    let off = try view([row("sources", #"["notes"]"#, choices)])
    #expect(DataSource.all(in: off, integrations: list)?[1].word == "Signed out", "off does not hide a lost sign-in")
    let broken = line.replacingOccurrences(of: "waiting_on_user", with: "broken")
        .replacingOccurrences(of: #","needsSignIn":true"#, with: "")
    let stopped = try JSONDecoder.json().decode(IntegrationList.self, from: Data(broken.utf8))
    #expect(DataSource.all(in: settings, integrations: stopped)?[1].word == "Needs attention")
}

@Test func microsoftIncludesChatVoiceNotesWhenTranscriberUsesCloud() throws {
    let mai = DataRecipient.microsoftShared(in: try view([row("voice.transcriber", #""mai""#)]))
    #expect(
        mai.received == [
            "All recordings", "Voice messages in your chats", "Your custom words, so names are spelled right",
        ])
    #expect(mai.notShared == "Your written messages and notes")

    let hybrid = DataRecipient.microsoftShared(in: try view([row("voice.transcriber", #""hybrid""#)]))
    #expect(hybrid.received.contains("Voice messages in your chats"))
    #expect(hybrid.notShared == "Your written messages and notes")

    let heyLifeOnly = DataRecipient.microsoftShared(
        in: try view([row("voice.transcriber", #""local""#), row("voice.heyLifeTranscriber", #""mai""#)]))
    #expect(!heyLifeOnly.received.contains("Voice messages in your chats"))
    #expect(heyLifeOnly.notShared == "Your messages and notes")
}

@Test func memoryFromPhoneNamesHealthAndPhotosOnlyWhenOn() throws {
    #expect(DataRecipient.memoryFromPhone(in: try view([row("sources", #"["notes"]"#)])) == nil)
    #expect(DataRecipient.memoryFromPhone(in: try view([row("sources", #"["apple-health"]"#)])) == "Sleep and workouts")
    #expect(
        DataRecipient.memoryFromPhone(in: try view([row("sources", #"["photos"]"#)]))
            == "Your photos’ places, dates, words and names")
    #expect(
        DataRecipient.memoryFromPhone(in: try view([row("sources", #"["apple-health","photos"]"#)]))
            == "Sleep and workouts, and your photos’ places, dates, words and names")
}

@Test func connectedAppMarksThisPhoneAndWarnsBeforeRevokingIt() throws {
    let raw = """
        [
            {"client":"c_this","name":"Life for iPhone","isPhone":true},
            {"client":"c_old","name":"Life for iPhone","isPhone":true}
        ]
        """
    let pairings = try JSONDecoder.wire.decode([PairedApp].self, from: Data(raw.utf8))
    #expect(AppUse.pairingTitle(pairings[0], in: pairings, ownClient: "c_this") == "This phone")
    #expect(AppUse.pairingTitle(pairings[1], in: pairings, ownClient: "c_this") == "Another pairing")
    #expect(AppUse.pairingTitle(pairings[0], in: [pairings[0]], ownClient: "c_this") == "This phone")
    #expect(AppUse.pairingTitle(pairings[1], in: [pairings[1]], ownClient: "c_this") == "Connected")
    let own = AppUse.revokePrompt(isThisPhone: true)
    #expect(own.title == "Revoke this phone?")
    #expect(own.message == "This phone loses Life right away. What’s on it stays until you tap Forget.")
    let other = AppUse.revokePrompt(isThisPhone: false)
    #expect(other.title == "Revoke this app?")
}

/// #5225: Privacy includes history AI (`backfillEngine`), portraits AI (`portraitEngine`), and OpenRouter's audio caveat.
@Test func privacyIncludesHistoryPortraitsAndOpenRouterAudioCaveat() throws {
    let settings = try view([
        row("backfillEngine", #""gemini""#),
        row("portraitEngine", #""claude""#),
        row("voice.transcriber", #""mai""#),
        row("voice.heyLifeTranscriber", #""local""#),
    ])
    let ai = try overview(engine: "openrouter", driver: "codex", named: "Work")
    let result = DataRecipient.all(in: settings, overview: ai, agents: nil)
    let history = try #require(result.recipients.first { $0.id == "gemini" })
    #expect(history.readsHistory && history.name == "Gemini")
    let portraits = try #require(result.recipients.first { $0.id == "claude" })
    #expect(portraits.drawsPortraits && portraits.name == "Claude")
    let openRouter = try #require(result.recipients.first { $0.product == .openRouter })
    #expect(DataRecipient.notShared(with: openRouter, in: settings) == "The pictures in your photo library")

    // When all speech stays local, OpenRouter does not receive recordings.
    let localOnly = try view([
        row("voice.transcriber", #""local""#),
        row("voice.heyLifeTranscriber", #""local""#),
    ])
    #expect(
        DataRecipient.notShared(with: openRouter, in: localOnly)
            == "Recordings, and the pictures in your photo library")
}
