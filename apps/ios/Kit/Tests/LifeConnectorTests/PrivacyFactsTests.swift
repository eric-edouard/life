import Foundation
import LifeWire
import Testing
import Wire

@testable import LifeNavigation

private func view(_ rows: [String]) throws -> SettingsView {
    try JSONDecoder.json().decode(
        SettingsView.self, from: Data(#"{"sections":[],"settings":[\#(rows.joined(separator: ","))]}"#.utf8))
}

private func row(_ key: String, _ value: String, _ more: String = "") -> String {
    #"{"key":"\#(key)","label":"\#(key)","section":"x","value":\#(value),"isChanged":true\#(more)}"#
}

private func overview(memory: String, agents: String) throws -> AIAccountsOverview {
    let text = """
        {"at":"2026-12-21T22:30:00Z","memory":{"provider":"\(memory)"},
         "askLife":{"effective":"\(agents) · big","configured":"","source":"custom","instanceId":"a"},
         "agents":{"effective":"\(agents) · big","configured":"","instanceId":"a"}}
        """
    return try JSONDecoder.wire.decode(AIAccountsOverview.self, from: Data(text.utf8))
}

@Test func speechGoesToMicrosoftOnlyWhereHeChoseIt() throws {
    let home = try view([
        row("voice.transcriber", "null"), row("phone.dictation", #""host""#),
        row("voice.heyLifeTranscriber", #""local""#),
    ])
    #expect(DataRecipient.speechShared(in: home).isEmpty)
    let away = try view([row("voice.transcriber", #""mai""#), row("phone.dictation", #""remote""#)])
    #expect(DataRecipient.speechShared(in: away) == ["All recordings", "Dictation"])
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
        in: try view(reports + speech + [scope]), overview: try overview(memory: "OpenRouter", agents: "Claude"),
        agents: nil)
    #expect(known.unknown.isEmpty)
    // An account by its product's name, once each, and never by its id.
    #expect(
        known.recipients.map(\.name) == ["OpenRouter", "Claude", "Another AI", "ChatGPT", "Apple", "Life’s developer"])
    #expect(known.recipients.last?.gets == "Some diagnostics")
}

@Test func oneCompanyWithBothJobsIsOneRecipient() throws {
    let both = try overview(memory: "Claude", agents: "Claude")
    let all = DataRecipient.all(in: try view([]), overview: both, agents: nil)
    let claude = try #require(all.recipients.first)
    #expect(all.recipients.count == 2 && claude.buildsMemory && claude.runsAgents)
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
