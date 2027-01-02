@testable import LifeThreadState
import Foundation
import LifeWire
import Testing
import Wire

private func settings(_ askLife: String, agents: String? = "done", memory: String = "Claude") throws -> SettingsView {
    let step = agents.map {
        #"{"id":"agents","label":"AI accounts","section":"agents","status":"\#($0)","canOpen":true}"#
    }
    return try SettingsView.parsed(
        #"""
        {"sections":[],"settings":[],"macSteps":[\#(step ?? "")],"aiOverview":{
          "at":"2027-01-02T10:00:00Z","memory":{"provider":"\#(memory)"},
          "askLife":{"configured":"","source":"unset",\#(askLife)},
          "agents":{"effective":"Off","configured":""}}}
        """#)
}

@MainActor private func failedAsk(
    _ action: String?, code: MainSessionErrorCode? = nil, more: String = "", words: String = "What is left?"
) throws -> ThreadEntry {
    let named = action.map { #","failureAction":"\#($0)""# } ?? ""
    let json =
        #"{"id":5,"at":"2026-01-01T10:00:00Z","words":"\#(words)","error":"Why","handed":[],"refs":[],"reactions":[]\#(named)\#(more)}"#
    let thread = LifeThread(api: FakeLife())
    thread.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))])
    var ask = try #require(thread.entries.first)
    if let code { ask.code = code }
    return ask
}

private let every: [AskLifeReadiness] = [.needsSetup, .paused, .needsAccount, .ready, .unknown]

@Test func askLifeReadinessComesFromDeclaredStateNeverFromWords() throws {
    let on = #""effective":"Claude","instanceId":"claude""#
    #expect(AskLifeReadiness(nil) == .unknown)
    #expect(AskLifeReadiness(try settings(#""effective":"Off","setup":"needed""#)) == .needsSetup)
    #expect(AskLifeReadiness(try settings(#""effective":"Off","setup":"paused""#)) == .paused)
    #expect(AskLifeReadiness(try settings(#""effective":"Off","setup":"later""#)) == .unknown)
    // What it runs on is a label: its words declare nothing, memory AI missing or not.
    for words in ["Off", "Not set", "No account"] {
        for memory in ["Claude", "Not set up"] {
            let unproven = try settings(#""effective":"\#(words)""#, memory: memory)
            #expect(AskLifeReadiness(unproven) == .unknown)
            #expect(MainSessionPillPresentation.offTitle(unproven) == nil)
        }
        #expect(AskLifeReadiness(try settings(#""effective":"\#(words)","instanceId":"claude""#)) == .ready)
    }
    #expect(AskLifeReadiness(try settings(on + #","hasNoAccount":true"#)) == .needsAccount)
    #expect(AskLifeReadiness(try settings(on)) == .ready)
    #expect(AskLifeReadiness(try settings(on + #","isUnready":true"#)) == .unknown)
    for unproven in ["needed", "waiting", "broken", nil] {
        #expect(AskLifeReadiness(try settings(on, agents: unproven)) == .unknown)
    }
}

@MainActor @Test func aMissingSetupOpensSetupUntilTheComputerProvesItDone() throws {
    let ask = try failedAsk("set_up_ai")
    func step(_ ask: ThreadEntry, _ now: AskLifeReadiness, was: Bool = true, latest: Bool = true) -> FailedAskSetupStep?
    {
        .init(ask, readiness: now, wasMissing: was, hasRead: true, isLatest: latest)
    }
    // Setup closed or cancelled, or the computer out of reach since: the same button, and nothing asked again.
    for was in [true, false] {
        for now in every where now != .ready && now != .paused { #expect(step(ask, now, was: was) == .setUpAI) }
        // Set up while the app was closed: the first read that says ready is enough, the refusal said it was missing.
        #expect(step(ask, .ready, was: was) == .askAgain)
    }
    #expect(step(ask, .ready, latest: false) == nil)
    #expect(step(try failedAsk("set_up_ai", more: #","spoken":{"opening":"Hey Life"}"#), .ready) == .edit)
    #expect(step(try failedAsk("set_up_ai", more: #","pressId":"press-1""#, words: ""), .ready) == nil)
}

/// A photo sent with no words is asked again whole; what the pendant heard needs its words.
@Test func anAskOfFilesAloneCanBeAskedAgain() {
    let photo = ThreadFile(id: "file_1", name: "photo.jpg", type: "image/jpeg")
    func ask(_ action: MainSessionFailureAction, files: [ThreadFile]?) -> ThreadEntry {
        var ask = ThreadEntry(id: UUID(), at: Date(), words: "", files: files, key: "", phase: .failed)
        ask.failureAction = action
        return ask
    }
    for action in [MainSessionFailureAction.setUpAI, .openAgentsSettings] {
        func step(_ ask: ThreadEntry) -> FailedAskSetupStep? {
            .init(ask, readiness: .ready, wasMissing: true, hasRead: true, isLatest: true)
        }
        #expect(step(ask(action, files: [photo])) == .askAgain)
        #expect(step(ask(action, files: nil)) != .askAgain)
        var heard = ask(action, files: [photo])
        heard.pressId = "press-1"
        #expect(![.askAgain, .edit].contains(step(heard)))
    }
    func signIn(_ files: [ThreadFile]?) -> FailedAskAccountStep {
        .init(ask(.signInOnComputer, files: files), status: .done, wasMissing: true, isLatest: true)
    }
    #expect(signIn([photo]) == .askAgain)
    #expect(signIn(nil) == .atComputer)
}

@MainActor @Test func onlyAKnownPauseOpensAutomation() throws {
    let ask = try failedAsk(nil, code: .agentServiceOff)
    for now in every {
        let step = FailedAskSetupStep(ask, readiness: now, wasMissing: false, hasRead: true, isLatest: true)
        #expect(step == (now == .paused ? .automation : .askAgain))
        #expect(FailedAskSetupStep(ask, readiness: now, wasMissing: false, hasRead: true, isLatest: false) == nil)
    }
}

@MainActor @Test func aMissingChoiceOpensAIUsageThenAsksAgain() throws {
    let ask = try failedAsk("open_agents_settings")
    for now in every where now != .ready && now != .paused {
        #expect(FailedAskSetupStep(ask, readiness: now, wasMissing: true, hasRead: true, isLatest: true) == .aiUsage)
    }
    #expect(FailedAskSetupStep(ask, readiness: .ready, wasMissing: true, hasRead: true, isLatest: true) == .askAgain)
    // A model that is gone, say: the account was never missing, so ready proves nothing.
    #expect(FailedAskSetupStep(ask, readiness: .ready, wasMissing: false, hasRead: true, isLatest: true) == .aiUsage)
    #expect(FailedAskSetupStep(ask, readiness: .ready, wasMissing: true, hasRead: true, isLatest: false) == nil)
}

/// The cause is called over only on a read since the failure that says ready; anything else keeps Life's own words.
@MainActor @Test func aCauseIsOverOnlyOnANewReadThatSaysReady() throws {
    let asks = [
        (try failedAsk("set_up_ai"), "AI is set up now. You can ask again."),
        (try failedAsk("open_agents_settings"), "Ask Life has an AI account now. You can ask again."),
        (try failedAsk(nil, code: .agentServiceOff), "Automatic work is on now. You can ask again."),
    ]
    for (ask, words) in asks {
        func isOver(_ now: AskLifeReadiness, was: Bool = true, read: Bool = true) -> Bool {
            FailedAskSetupStep.isRepaired(ask, readiness: now, wasMissing: was, hasRead: read)
        }
        #expect(every.filter { isOver($0) } == [.ready])
        #expect(!isOver(.ready, read: false))
        // Ready never proves that a missing choice was what stopped it.
        #expect(isOver(.ready, was: false) == (ask.failureAction != .openAgentsSettings))
        #expect(FailedAskSetupStep.repairedWords(ask) == words)
    }
}

/// Turned off since it failed for something else: Automation, whether or not what it lacked was repaired before.
@MainActor @Test func aPauseSinceOpensAutomationOnlyOnANewRead() throws {
    for (action, before) in [("set_up_ai", FailedAskSetupStep.setUpAI), ("open_agents_settings", .aiUsage)] {
        let ask = try failedAsk(action)
        func step(_ now: AskLifeReadiness, was: Bool = true, read: Bool = true, latest: Bool = true)
            -> FailedAskSetupStep?
        {
            .init(ask, readiness: now, wasMissing: was, hasRead: read, isLatest: latest)
        }
        for was in [true, false] {
            #expect(step(.paused, was: was) == .automation)
            // Held from before it failed: its own reason and step stay.
            #expect(step(.paused, was: was, read: false) == before)
            #expect(!FailedAskSetupStep.isRepaired(ask, readiness: .paused, wasMissing: was, hasRead: true))
        }
        #expect(every.filter { FailedAskSetupStep.isPausedSince(ask, readiness: $0, hasRead: true) } == [.paused])
        #expect(!FailedAskSetupStep.isPausedSince(ask, readiness: .paused, hasRead: false))
        // On again: the same ask waits for his tap.
        #expect(step(.ready) == .askAgain)
        #expect(step(.paused, latest: false) == nil)
    }
    // Refused for the pause itself: its own words already say so.
    let off = try failedAsk(nil, code: .agentServiceOff)
    #expect(!FailedAskSetupStep.isPausedSince(off, readiness: .paused, hasRead: true))
}

@MainActor @Test func anOutageOffersNoSetupAndNoGuess() throws {
    let unreachable = try failedAsk(nil, code: .agentServiceUnreachable)
    for now in every {
        #expect(FailedAskSetupStep(unreachable, readiness: now, wasMissing: true, hasRead: true, isLatest: true) == nil)
        #expect(!unreachable.mayBeDiagnosed(now))
        #expect(!(try failedAsk("set_up_ai")).mayBeDiagnosed(now))
        #expect(!(try failedAsk("a_newer_step")).mayBeDiagnosed(now))
        #expect(!(try failedAsk(nil, code: .agentServiceOff)).mayBeDiagnosed(now))
    }
    let plain = try failedAsk(nil)
    #expect(every.filter(plain.mayBeDiagnosed) == [.ready, .unknown])
}

/// A retry that meets another failure drops the setup the first one asked for, and keeps his words.
@MainActor @Test func aRetryThatFailsOtherwiseNoLongerAsksForSetup() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","what":"Set up AI to ask Life questions.","action":"set_up_ai"}"# }
    let thread = LifeThread(api: life)
    let id = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.entries.first?.failureAction == .setUpAI }
    life.asked = { _ in throw MCPError.failed("Busy") }
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { thread.entries.first?.why == "Busy" }
    let ask = try #require(thread.entries.first)
    #expect(ask.words == "Hello" && ask.phase == .failed)
    #expect(ask.failureAction == nil && ask.code == nil)
}

@Test func aPauseIsNeverCalledMissingSetup() throws {
    func pill(_ view: SettingsView, outOfReach: Bool = false) -> String {
        MainSessionPillPresentation(
            status: nil, settings: view, isCompacting: false, isWorking: false, isOutOfReach: outOfReach, now: .now
        ).modelTitle
    }
    // Memory AI was never set up either: still a pause.
    let paused = try settings(#""effective":"Off","setup":"paused""#, memory: "Not set up")
    #expect(MainSessionPillPresentation.offTitle(paused) == "Automatic work is off")
    #expect(pill(paused) == "Automatic work is off")
    #expect(pill(paused, outOfReach: true) == "Offline")
    let needed = try settings(#""effective":"Off","setup":"needed""#)
    #expect(pill(needed) == "AI not set up")
    // A reason only a newer computer knows is neither, and no model's name.
    let later = try settings(#""effective":"Off","setup":"later""#)
    #expect(pill(later) == "Model unavailable")
    for view in [paused, needed, later] {
        #expect(!MainSessionPillPresentation.canStartFirstConversation(status: nil, settings: view))
    }
}
