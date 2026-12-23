import Foundation
import LifeReadState
import LifeTransport
import LifeWire
import Testing
import Wire

private func readiness(verified: Int = 18, refused: Int = 1, isReachable: Bool = true) -> HeyLifeReadiness {
    let now = Date(timeIntervalSince1970: 1_797_862_620)
    return HeyLifeReadiness(
        observedAt: now, missedWakeTurns: [],
        wakes: .init(verified: verified, refusedForVoice: refused, windowDays: 7),
        // An answer that failed once is history, never a blocker.
        provider: .init(lastAnswerAt: nil, lastFailureAt: now.addingTimeInterval(-900)),
        voiceServerReachable: isReachable)
}

/// Everything in place; each test takes one thing away.
private let whole = HeyLifeSetup(voice: .known, hasPendant: true, isOn: true, readiness: readiness())

private func but(_ change: (inout HeyLifeSetup) -> Void) -> HeyLifeSetup {
    var setup = whole
    change(&setup)
    return setup
}

@Test func heyLifeAsksForTheFirstMissingStepInOrder() {
    #expect(whole.next == .ready)
    // All of it wrong at once, mended one after the other.
    var setup = HeyLifeSetup(
        needsWords: true, voice: .unknown, hasPendant: true, isOn: false,
        readiness: readiness(verified: 0, refused: 3, isReachable: false), isComputerAway: true, isPendantAway: true,
        isAISignedOut: true)
    var asked = [setup.next]
    let mends: [(inout HeyLifeSetup) -> Void] = [
        { $0.needsWords = false },
        { ($0.isComputerAway, $0.readiness) = (false, readiness(verified: 0, refused: 3)) },
        { $0.voice = .known },
        { $0.isOn = true },
        { $0.isPendantAway = false },
        { $0.readiness = readiness(verified: 0, refused: 0) },
        { $0.isAISignedOut = false },
        { $0.hasHeard = true },
    ]
    for mend in mends {
        mend(&setup)
        asked.append(setup.next)
    }
    #expect(
        asked == [.words, .computerAway, .voice, .off, .pendantAway, .moreVoice, .aiSignedOut, .tryIt, .ready])
}

@Test func heyLifeFactsNotReadNeverMakeAStepNorSayReady() {
    #expect(HeyLifeSetup(hasPendant: true).next == .unread)
    #expect(HeyLifeSetup(hasPendant: false).next == .unread)
    #expect(but { $0.voice = nil }.next == .unread)
    #expect(but { $0.isOn = nil }.next == .unread)
    #expect(but { $0.readiness = nil }.next == .unread)
    // What is known to be missing still is, whatever else wasn't read.
    #expect(HeyLifeSetup(voice: .unknown, hasPendant: true).next == .voice)
    #expect(HeyLifeSetup(voice: .known, hasPendant: true, isOn: false).next == .off)
}

@Test func heyLifeWithoutAPendantEndsAtTheVoice() {
    #expect(but { ($0.hasPendant, $0.voice) = (false, .unknown) }.next == .voice)
    // Nothing of the pendant's is asked for: not its switch, not a try.
    #expect(HeyLifeSetup(voice: .known, hasPendant: false, isOn: false).next == .needsPendant)
}

@Test func heyLifeWantsMoreVoiceOnlyWhenTurnedDownAsOftenAsTaken() {
    #expect(but { $0.readiness = readiness(verified: 2, refused: 2) }.next == .moreVoice)
    #expect(but { $0.readiness = readiness(verified: 3, refused: 2) }.next == .ready)
    // Just taught, never turned down: one sample asks for nothing more.
    #expect(but { $0.readiness = readiness(verified: 0, refused: 0) }.next == .tryIt)
    #expect(but { ($0.readiness, $0.hasHeard) = (readiness(verified: 0, refused: 0), true) }.next == .ready)
}

@Test func heyLifeLinesArePlainAndDifferent() {
    let lines = HeyLifeSetup.Step.allCases.map(\.line)
    #expect(Set(lines).count == lines.count)
    for line in lines {
        #expect(!line.isEmpty)
        #expect(!line.contains("—") && !line.contains("–"))
        #expect(!line.contains("Mac"))
    }
}

@Test func heyLifeVoiceCheckSpeaksOnlyFromCountsThatMoved() {
    let before = readiness(verified: 4, refused: 1)
    #expect(HeyLifeVoiceCheck(before: before, now: before) == nil)
    #expect(HeyLifeVoiceCheck(before: nil, now: before) == nil)
    #expect(HeyLifeVoiceCheck(before: before, now: nil) == nil)
    // An older one falling out of the week is no answer.
    #expect(HeyLifeVoiceCheck(before: before, now: readiness(verified: 3, refused: 0)) == nil)
    #expect(HeyLifeVoiceCheck(before: before, now: readiness(verified: 5, refused: 1)) == .himself)
    #expect(HeyLifeVoiceCheck(before: before, now: readiness(verified: 4, refused: 2)) == .notSure)
}

@Test func heyLifeReadinessThatCannotBeReadIsNil() async {
    let host = newHost()
    let session = Stub.session(host: host) { _ in
        .json(#"{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Unknown tool"}}"#)
    }
    let lifeSession = LifeSession(
        store: MemoryStore(credentials(host: host, access: "access-1")),
        oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let api = MCPLifeAPI(client: MCPClient(session: lifeSession, urlSession: session))
    #expect(await HeyLifeSetup.readReadiness(using: api) == nil)
}

@Test func aiSignedOutTakesAConfirmedSignInFailureOnly() throws {
    func ai(_ state: String, needsSignIn: Bool, isDone: Bool) throws -> IntegrationList {
        let json = #"""
            [{"id": "ai", "name": "AI", "icon": "claude", "privacy": "local", "group": "ai", "state": "\#(state)",
              "needsSignIn": \#(needsSignIn), "requirements": [{"kind": "sign_in", "done": \#(isDone)}]}]
            """#
        return try JSONDecoder.wire.decode(IntegrationList.self, from: Data(json.utf8))
    }
    #expect(!HeyLifeSetup.isAISignedOut(nil))
    #expect(!HeyLifeSetup.isAISignedOut(try ai("working", needsSignIn: false, isDone: true)))
    #expect(HeyLifeSetup.isAISignedOut(try ai("waiting_on_user", needsSignIn: true, isDone: false)))
    #expect(HeyLifeSetup.isAISignedOut(try ai("broken", needsSignIn: false, isDone: false)))
}
