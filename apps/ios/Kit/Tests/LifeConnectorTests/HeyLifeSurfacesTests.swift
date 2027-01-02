import Foundation
import Glance
import LifeCache
import Synchronization
import LifeNavigation
import ServerAPI
import Testing
import Wire
@testable import LifeThreadState
@testable import LifeWire

// What every surface of a "Hey Life" ask draws (the thread's bubble, the toast, the Live Activity): the presentation
// per state, where a tap opens, the activity's state and its no-news bound, and the phone's own ends. Made-up asks.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)

private func wake(_ at: TimeInterval, heard: TimeInterval = 1) -> SpokenAskState.Wake {
    .init(start: t0.addingTimeInterval(at), end: t0.addingTimeInterval(at + heard))
}

private func ask(_ phase: SpokenAskState.Phase, level: Double? = nil) -> SpokenAskState {
    SpokenAskState(wakes: [wake(0)], phase: phase, joinsUntil: t0.addingTimeInterval(16), level: level)
}

private func entry(
    _ id: Int, at: TimeInterval, wakeStart: TimeInterval? = nil, answer: String? = nil, askKey: String? = nil
) throws -> ThreadWireEntry {
    var json: [String: Any] = [
        "id": id, "at": t0.addingTimeInterval(at).timeIntervalSinceReferenceDate, "words": "Made-up ask",
        "handed": [], "reactions": [], "refs": [],
    ]
    json["answer"] = answer
    json["askKey"] = askKey
    if let wakeStart { json["wakeStart"] = t0.addingTimeInterval(wakeStart).timeIntervalSinceReferenceDate }
    return try JSONDecoder.json().decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: json))
}

/// Where a link opens in the app, as `RootView` reads it.
private func opens(_ url: URL) -> ScreenLink? {
    if case .screen(let screen) = LinkAction(url: url, isPairLink: false, isPairing: false) { return screen }
    return nil
}

// MARK: Every state, every end

@Test func everyEndSaysWhatHappenedInFullWithItsWordAndOpensWhereItsActionIs() {
    let lines: [HeyLifeEnd: String] = [
        .pendantDropped: "Your pendant disconnected while you were talking. Life will hear it once it syncs.",
        .liveLost: "Live listening stopped. Life will hear it once your pendant syncs.",
        .offline: "You’re offline. Life will hear this when you’re back.",
        .macNotAnswering: "Your computer isn’t answering. Life will hear this when it’s back.",
        .unknownPhone: "Your computer doesn’t know this phone. Open Life.",
        .uploadFailed: "This phone couldn’t send your words. It will try again.",
        .transcriptionOff: "Transcription is off, so Life can’t hear requests.",
        .wakeRefused: "Hey Life is off on your computer.",
        .noNews: "Life hasn’t heard back from your computer about this.",
        .spokenCancelled: "Hey Life was heard, but you cancelled it.",
    ]
    #expect(Set(lines.keys) == Set(HeyLifeEnd.allCases))
    for end in HeyLifeEnd.allCases {
        let shown = HeyLifePresentation(ask(.ended(end)))
        #expect(shown.title == lines[end], "\(end)")
        #expect(shown.subline == nil, "\(end): the reason is the whole line")
        #expect(shown.word == "Ended")
        #expect(shown.level == nil)
        let screen: ScreenLink =
            switch end {
            case .pendantDropped: .pendant
            case .transcriptionOff: .settings("transcription")
            default: .thread
            }
        #expect(opens(shown.link) == screen, "\(end)")
    }
    #expect(HeyLifePresentation.Action.openPendant.label == "Open pendant")
    #expect(HeyLifePresentation.Action.turnOnTranscription.label == "Turn on")
}

@Test func eachStateHasOneWordForTheIslandAndOpensItsEntryOnceLifeHasOne() {
    let cases: [(SpokenAskState.Phase, String, ScreenLink)] = [
        (.listening, "Listening", .thread),
        (.transcribing, "Transcribing", .thread),
        (.answering(entry: 7, step: "Reading mail"), "Answering", .entry(7)),
        (.answered(entry: 8, firstLine: "Done."), "Answered", .entry(8)),
        (.entryEnded(entry: 9, line: "Life couldn't finish that.", canContinue: true), "Ended", .entry(9)),
        (.entryEnded(entry: 10, line: "You stopped this.", canContinue: false), "Ended", .entry(10)),
    ]
    for (phase, word, screen) in cases {
        let shown = HeyLifePresentation(ask(phase))
        #expect(shown.word == word)
        #expect(opens(shown.link) == screen, "\(phase)")
    }
}

@Test func onlyListeningDrawsTheLevelWithNoSubline() {
    let listening = HeyLifePresentation(ask(.listening, level: 0.6))
    #expect(listening.level == 0.6)
    #expect(listening.title == "Listening…")
    #expect(listening.subline == nil)
    for phase: SpokenAskState.Phase in [.transcribing, .answering(entry: 1, step: nil), .ended(.offline)] {
        let shown = HeyLifePresentation(ask(phase, level: 0.6))
        #expect(shown.level == nil)
        #expect(shown.title != "Listening…")
    }
}

@Test func anEntryLinkIsOnlyAPositiveIdAndOtherScreensStillParse() {
    #expect(ScreenLink("entry/42") == .entry(42))
    #expect(ScreenLink("talk") == .talk)
    #expect(ScreenLink("entry/0") == nil)
    #expect(ScreenLink("entry/x") == nil)
    #expect(ScreenLink("entry/") == nil)
    #expect(ScreenLink("settings/transcription") == .settings("transcription"))
}

// MARK: The Live Activity's state

@Test func theActivitysStateIsTheAskItselfAndRoundTrips() throws {
    for phase: SpokenAskState.Phase in [
        .listening, .transcribing, .answering(entry: 1, step: "Reading mail"), .answered(entry: 1, firstLine: "Done."),
        .entryEnded(entry: 2, line: "You stopped this.", canContinue: false), .ended(.pendantDropped),
    ] {
        let state = ask(phase, level: 0.4)
        let decoded = try JSONDecoder().decode(SpokenAskState.self, from: JSONEncoder().encode(state))
        #expect(decoded == state)
        // A small payload, far under ActivityKit's 4 KB.
        #expect(try JSONEncoder().encode(state).count < 1024)
    }
}

@Test func aStaleActivityWithNoNewsSaysSoAndOneWithNewsOrAnEndStaysAsItIs() {
    let now = t0.addingTimeInterval(40)
    // Before an entry: the same bound as the reducer's `noNews`, its join window's close plus `noNewsAfter`.
    let staleAt = t0.addingTimeInterval(16 + SpokenAskState.noNewsAfter)
    #expect(ask(.listening).staleAt(now: now) == staleAt)
    #expect(ask(.transcribing).staleAt(now: now) == staleAt)
    #expect(ask(.transcribing).shown(isStale: true).phase == .ended(.noNews))
    #expect(ask(.listening).shown(isStale: false).phase == .listening)
    // Answering: a suspended app never leaves "Life is answering" up for hours; each step pushes the bound on.
    let answering = ask(.answering(entry: 4, step: "Reading mail"))
    #expect(answering.staleAt(now: now) == now.addingTimeInterval(SpokenAskState.answeringStaleAfter))
    let stale = answering.shown(isStale: true)
    #expect(
        stale.phase
            == .entryEnded(entry: 4, line: "Life hasn’t heard back from your computer about this.", canContinue: false))
    #expect(HeyLifePresentation(stale).link == URL(string: "life://open?screen=entry/4"))
    for phase: SpokenAskState.Phase in [
        .answered(entry: 1, firstLine: nil), .ended(.offline),
        .entryEnded(entry: 1, line: "You stopped this.", canContinue: false),
    ] {
        #expect(ask(phase).staleAt(now: now) == nil)
        #expect(ask(phase).shown(isStale: true).phase == phase)
    }
}

@Test func onlyAnAnswerOrAFinalEndEndsTheActivityADelayKeepsIt() {
    let now = t0.addingTimeInterval(40)
    let final: Set<HeyLifeEnd> = [.transcriptionOff, .wakeRefused, .noNews, .spokenCancelled]
    for end in HeyLifeEnd.allCases {
        #expect(end.isFinal == final.contains(end))
        #expect(
            ask(.ended(end)).activityStep(after: ask(.transcribing), at: t0, now: now)
                == (end.isFinal ? .end(stays: HeyLifeActivityStep.endStays) : .update))
    }
    #expect(
        ask(.answered(entry: 1, firstLine: nil)).activityStep(after: nil, at: nil, now: now)
            == .end(stays: HeyLifeActivityStep.answerStays))
    // While still inside joinsUntil (t0 + 16), an answered state stays nonterminal (.update) so continuations stay live.
    #expect(
        ask(.answered(entry: 1, firstLine: nil)).activityStep(after: nil, at: nil, now: t0.addingTimeInterval(5))
            == .update)
    #expect(
        ask(.entryEnded(entry: 1, line: "Stopped.", canContinue: true)).activityStep(after: nil, at: nil, now: now)
            == .end(stays: HeyLifeActivityStep.endStays))
    for phase: SpokenAskState.Phase in [.listening, .transcribing, .answering(entry: 1, step: nil)] {
        #expect(ask(phase).activityStep(after: nil, at: nil, now: now) == .update)
    }
    // The same state, or only its level within `levelEvery`, is no update; a new phase always is.
    let quiet = ask(.listening, level: 0.2)
    var loud = quiet
    loud.level = 0.6
    var written = quiet
    written.phase = .transcribing
    #expect(quiet.activityStep(after: quiet, at: t0, now: now) == .skip)
    let soon = t0.addingTimeInterval(HeyLifeActivityStep.levelEvery / 2)
    #expect(loud.activityStep(after: quiet, at: t0, now: soon) == .skip)
    #expect(written.activityStep(after: quiet, at: t0, now: soon) == .update)
    let later = t0.addingTimeInterval(HeyLifeActivityStep.levelEvery * 2)
    #expect(loud.activityStep(after: quiet, at: t0, now: later) == .update)
    // New words always go, the last ones heard while transcribing too: nothing later would carry them.
    var heard = written
    heard.words = "Book a table for two"
    #expect(heard.activityStep(after: written, at: t0, now: soon) == .update)
}

@Test func aDelayedAskMovesOnWhenItsEntryLands() throws {
    for end in HeyLifeEnd.allCases where !end.isFinal {
        var asks = SpokenAsks()
        asks.heard(wake(0), joinGap: 15)
        asks.ended(end)
        asks.received([try entry(5, at: 60, wakeStart: 0)])
        #expect(asks.shown?.phase == .answering(entry: 5, step: nil))
    }
}

// MARK: The phone's own signals

@Test func hisVoiceKeepsTheJoinWindowOpenButQuietOrNoiseLaterDoesNot() {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    #expect(asks.shown?.joinsUntil == t0.addingTimeInterval(16))
    // Quiet: drawn, but the window stays where Life put it.
    asks.heard(level: 0.1, at: t0.addingTimeInterval(5), joinGap: 15)
    #expect(asks.shown?.level == 0.1)
    #expect(asks.shown?.joinsUntil == t0.addingTimeInterval(16))
    // He speaks at 12 s: Life would join speech until 15 s after it.
    asks.heard(level: 0.7, at: t0.addingTimeInterval(12), joinGap: 15)
    #expect(asks.shown?.joinsUntil == t0.addingTimeInterval(27))
    asks.advance(to: t0.addingTimeInterval(20))
    #expect(asks.shown?.phase == .listening)
    asks.advance(to: t0.addingTimeInterval(27))
    #expect(asks.shown?.phase == .transcribing)
    // Once the window closed, loud sound never reopens it.
    asks.heard(level: 1, at: t0.addingTimeInterval(28), joinGap: 15)
    #expect(asks.shown?.phase == .transcribing)
    #expect(asks.shown?.joinsUntil == t0.addingTimeInterval(27))
}

@Test func noNoiseKeepsAnAskListeningPastItsLongestListening() {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    // Counted from the first wake's start, as the voice server counts it.
    let most = t0.addingTimeInterval(SpokenAskState.longestListening)
    var at: TimeInterval = 2
    while at < 400 {
        asks.heard(level: 0.9, at: t0.addingTimeInterval(at), joinGap: 15)
        at += 5
    }
    #expect(asks.shown?.joinsUntil == most)
    // Another wake inside the window joins the ask, under the same bound.
    asks.heard(wake(110), joinGap: 15)
    #expect(asks.shown?.wakes.count == 2)
    #expect(asks.shown?.joinsUntil == most)
    asks.advance(to: most)
    #expect(asks.shown?.phase == .transcribing)
}

@Test func failingUploadsEndOnlyAnAskWhoseWordsAreNotSentOnceTheyHeld() {
    let since = t0.addingTimeInterval(2)
    let held = since.addingTimeInterval(HeyLifeEnd.holds)
    var sent = SpokenAsks()
    sent.heard(wake(0), joinGap: 15)
    sent.uploadsFailing(sentThrough: t0.addingTimeInterval(20), since: since, now: held)
    #expect(sent.shown?.phase == .listening)

    for sentThrough in [nil, t0.addingTimeInterval(10)] {
        var unsent = SpokenAsks()
        unsent.heard(wake(0), joinGap: 15)
        // One failed fragment is not enough.
        unsent.uploadsFailing(sentThrough: sentThrough, since: since, now: since.addingTimeInterval(1))
        #expect(unsent.shown?.phase == .listening)
        unsent.uploadsFailing(sentThrough: sentThrough, since: since, now: held)
        #expect(unsent.shown?.phase == .ended(.uploadFailed))
    }
}

/// 23 Dec 2026: his computer restarted, came back, and a wake 33 s after the last failed read stopped listening at once.
@Test func aFailureFromBeforeTheWakeNeverStopsItsListening() {
    let before = t0.addingTimeInterval(-33)
    var reach = SpokenAsks()
    reach.heard(wake(0), joinGap: 15)
    // However late it is asked about, a try from before the wake says nothing of it.
    reach.outOfReach(reach: .computerNotAnswering, since: before, triedAt: before, now: t0.addingTimeInterval(25))
    #expect(reach.shown?.phase == .listening)
    // Tried again since, and still out of reach: said at once.
    reach.outOfReach(
        reach: .computerNotAnswering, since: before, triedAt: t0.addingTimeInterval(2), now: t0.addingTimeInterval(2))
    #expect(reach.shown?.phase == .ended(.macNotAnswering))

    var uploads = SpokenAsks()
    uploads.heard(wake(0), joinGap: 15)
    uploads.uploadsFailing(sentThrough: nil, since: before, now: t0.addingTimeInterval(HeyLifeEnd.holds - 1))
    #expect(uploads.shown?.phase == .listening)
    uploads.uploadsFailing(sentThrough: nil, since: before, now: t0.addingTimeInterval(HeyLifeEnd.holds))
    #expect(uploads.shown?.phase == .ended(.uploadFailed))
}

@Test func lifeOutOfReachEndsAnAskOnlyOnceItLasted() {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let since = t0.addingTimeInterval(3)
    asks.outOfReach(reach: .computerNotAnswering, since: since, triedAt: since, now: since)
    asks.outOfReach(
        reach: .computerNotAnswering, since: since, triedAt: since, now: since.addingTimeInterval(HeyLifeEnd.holds - 1))
    #expect(asks.shown?.phase == .listening)
    asks.outOfReach(
        reach: .computerNotAnswering, since: since, triedAt: since, now: since.addingTimeInterval(HeyLifeEnd.holds))
    #expect(asks.shown?.phase == .ended(.macNotAnswering))

    var offline = SpokenAsks()
    offline.heard(wake(0), joinGap: 15)
    offline.outOfReach(reach: .offline, since: since, triedAt: since, now: since.addingTimeInterval(60))
    #expect(offline.shown?.phase == .ended(.offline))

    var unknown = SpokenAsks()
    unknown.heard(wake(0), joinGap: 15)
    unknown.outOfReach(reach: .unknownPhone, since: since, triedAt: since, now: since.addingTimeInterval(60))
    #expect(unknown.shown?.phase == .ended(.unknownPhone))
    #expect(!HeyLifeEnd.unknownPhone.isFinal)
}

@Test func whatHoldsTheVoiceServersWordsEndsAnAskAsItShould() {
    #expect(LatestTurns.Wordless.Blocker.transcriptionOff.heyLifeEnd == .transcriptionOff)
    #expect(LatestTurns.Wordless.Blocker.unknown.heyLifeEnd == nil)
    #expect(HeyLifeEnd.transcriptionOff.isFinal)
}

@Test func theToastSaysAnEndOnceAndAnyStateBeforeTheEntryEveryTime() {
    let ended = ask(.ended(.pendantDropped))
    #expect(ended.isToasted(endToasted: nil))
    #expect(!ended.isToasted(endToasted: ended.id))
    // Another ask's end is news again: another wake, so another id.
    let other = SpokenAskState(
        wakes: [wake(60)], phase: .ended(.offline), joinsUntil: t0.addingTimeInterval(76))
    #expect(other.isToasted(endToasted: ended.id))
    var listening = ended
    listening.phase = .listening
    #expect(listening.isToasted(endToasted: ended.id))
    #expect(!ask(.answering(entry: 1, step: nil)).isToasted(endToasted: nil))
}

@Test func wordsWaitingForHisTapSayWhyOnEverySurface() throws {
    var waiting = ask(.transcribing)
    (waiting.words, waiting.waitingOn) = ("Hey Life, water the ferns", .recording)
    var needsSend = waiting
    (needsSend.waitingOn, needsSend.waitLine) = (.needsSend, "Couldn’t confirm your voice.")
    let shown = HeyLifePresentation(needsSend)
    #expect(shown.title == "Couldn’t confirm your voice.")
    #expect(shown.word == "Tap Send")
    #expect(shown.glyph == .ended, "no spinner")
    #expect(shown.words == "Hey Life, water the ferns")
    #expect(needsSend.canSend && needsSend.canCancel && needsSend.isBeforeEntry && !needsSend.isFinal)
    // True however late it is read, and a new reason reaches the Live Activity at once.
    #expect(needsSend.shown(isStale: true) == needsSend)
    #expect(needsSend.activityStep(after: waiting, at: t0, now: t0.addingTimeInterval(0.1)) == .update)
    var refused = needsSend
    refused.waitLine = "Life didn’t recognize your voice."
    #expect(refused.activityStep(after: needsSend, at: t0, now: t0.addingTimeInterval(0.1)) == .update)
    // The toast says it once.
    #expect(needsSend.isToasted(endToasted: nil))
    #expect(!needsSend.isToasted(endToasted: needsSend.id))
    let decoded = try JSONDecoder().decode(SpokenAskState.self, from: JSONEncoder().encode(needsSend))
    #expect(decoded == needsSend)
    // A state with no reason, as his computer pushes it, still reads.
    let pushed = try JSONEncoder().encode(ask(.transcribing))
    let pushedText = try #require(String(bytes: pushed, encoding: .utf8))
    #expect(!pushedText.contains("waitLine"))
}

@Test(arguments: [
    ("not_his", "Couldn’t confirm your voice."), ("short_greeting", "Request was too short to confirm."),
    ("timeout", "Your computer didn’t answer in time."), ("request_failed", "Your computer didn’t answer in time."),
    ("language", "Waiting for full transcription took too long."), ("packet_gap_120", "Some audio was dropped."),
    ("no_speech", "Couldn’t hear that clearly enough."), ("no_clean_sample", "Couldn’t hear that clearly enough."),
    ("words_outside_turns", "Couldn’t hear that clearly enough."),
    ("something_new", "Your recording hasn’t arrived yet."),
])
func eachReasonForWaitingHasItsPlainLine(why: String, line: String) {
    #expect(HeyLifePresentation.recordingWaitLine(why) == line)
    #expect(HeyLifePresentation.recordingWaitLine(nil) == "Your recording hasn’t arrived yet.")
}

@MainActor @Test func leavingTheThreadAgainNeverRepeatsAnEndsToast() throws {
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0 })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.interruptSpokenWake(.pendantDropped)
    let ask = try #require(thread.heyLifeBubble)
    #expect(ask.isToasted(endToasted: thread.heyLifeEndToasted))
    thread.heyLifeEndWasToasted(ask.id)
    #expect(!ask.isToasted(endToasted: thread.heyLifeEndToasted))
}

@Test func thePendantStoppingEndsAnAskOnlyWhileItListens() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.interrupted(.pendantDropped)
    #expect(asks.shown?.phase == .ended(.pendantDropped))

    var later = SpokenAsks()
    later.heard(wake(0), joinGap: 15)
    later.advance(to: t0.addingTimeInterval(16))
    later.interrupted(.liveLost)
    #expect(later.shown?.phase == .transcribing)

    // Life's entry for it still beats the phone's guess.
    asks.received([try entry(3, at: 30, wakeStart: 0)])
    #expect(asks.shown?.phase == .answering(entry: 3, step: nil))
}

@MainActor @Test func anEndOnlyThePhoneKnowsStaysInTheThreadUntilAnythingNewerLands() throws {
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0 })
    let calendar = Calendar(identifier: .gregorian)
    var changes: [SpokenAskState?] = []
    thread.onHeyLifeChange = { changes.append($0) }
    thread.adopt([try entry(1, at: -60)])
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let id = try #require(thread.heyLifeBubble?.id)
    thread.heardLevel(0.5, at: t0.addingTimeInterval(2))
    #expect(thread.heyLifeBubble?.level == 0.5)

    thread.interruptSpokenWake(.pendantDropped)
    #expect(thread.heyLifeBeforeEntry == nil)
    #expect(thread.heyLifeBubble?.phase == .ended(.pendantDropped))
    #expect(thread.timeline(calendar: calendar).lines.last == .spokenWake(id))
    #expect(changes.last??.phase == .ended(.pendantDropped))

    // An older entry seen again leaves it; anything newer than the wake takes its place.
    thread.adopt([try entry(1, at: -60)])
    #expect(thread.heyLifeBubble?.id == id)
    thread.adopt([try entry(2, at: 30)])
    #expect(thread.heyLifeBubble == nil)
    #expect(!thread.timeline(calendar: calendar).lines.contains(.spokenWake(id)))
}

// hey-life-send-tap: his tap on the bubble's Send asks the words he sees, once, keyed by the wake.
@MainActor @Test func hisTapSendsTheBubblesWordsWithTheWakeAndTheBubbleGivesWayToHisQuestion() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":9,"text":"Added.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0 })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    // No words yet: nothing to send.
    #expect(thread.sendHeyLifeWords() == nil)
    let ask = try #require(thread.heyLifeBubble?.id)
    thread.heardWords("Add test oat milk", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    #expect(thread.sendHeyLifeWords() != nil)
    #expect(thread.heyLifeBubble == nil)
    #expect(thread.heyLife.shown?.sent == "Add test oat milk")
    try await until { life.askedRequests.withLock { !$0.isEmpty } }
    let request = try #require(life.askedRequests.withLock { $0.last })
    #expect(request.words == "Add test oat milk")
    #expect(request.wakeStart == MainSessionRequest.instant(t0))
    #expect(request.wroteAt == MainSessionRequest.instant(t0.addingTimeInterval(2)))
    // A second tap sends nothing.
    #expect(thread.sendHeyLifeWords() == nil)
}

/// A hands-free ask names the screen he had in front of him as he said "Hey Life", kept through the check and a retry; a wake
/// an earlier run heard names none.
@MainActor @Test func aHandsFreeAskNamesTheScreenHeHadAtTheWake() async throws {
    let atWake = MainSessionScreen(open: "card/a", visible: ["card/a"])
    for (screen, sent) in [(atWake, atWake), (MainSessionScreen(), MainSessionScreen())] {
        let life = FakeLife()
        life.asked = { _ in throw MCPError.offline }
        let thread = LifeThread(api: life, cache: nil, now: { t0 })
        thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1), screen: screen)
        // The same wake posted again, once he moved on, changes nothing.
        thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1), screen: MainSessionScreen(open: "card/later"))
        let ask = try #require(thread.heyLifeBubble?.id)
        thread.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(3))
        #expect(
            thread.sendHeyLifeWords("Say yes to this", ask: ask, speechEnd: t0.addingTimeInterval(3), audioStart: t0)
                != nil)
        await thread.sendWaiting(screen: MainSessionScreen(tab: "thread", visible: ["entry:1"]))
        try await until { life.askedRequests.withLock { !$0.isEmpty } }
        #expect(life.askedRequests.withLock { $0.allSatisfy { $0.screen == sent } })
    }
}

/// Its answer is counted once as it lands, however often it is read; one Life had before the wake, never.
@MainActor @Test func aSpokenAnswerBeginsOnceAndHistoryNever() async throws {
    var time = t0
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { time })
    let old = try entry(3, at: -60, wakeStart: -62, answer: "Then.")
    thread.adopt([old])
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.adopt([old, try entry(4, at: 2, wakeStart: 0)])
    #expect(thread.heyLife.shown?.phase == .answering(entry: 4, step: nil) && thread.answersBegun == 0)
    for _ in 0..<2 { thread.adopt([old, try entry(4, at: 2, wakeStart: 0, answer: "Friday.")]) }
    #expect(thread.answersBegun == 1 && thread.asksSent == 0)
    // A noise reopens listening, hears no words and falls back to the same answer once its window closes.
    time = t0.addingTimeInterval(20)
    thread.heardLevel(0.9, at: t0.addingTimeInterval(3))
    #expect(thread.heyLife.shown?.phase == .listening)
    try await until { thread.heyLife.shown?.phase == .answered(entry: 4, firstLine: "Friday.") }
    #expect(thread.answersBegun == 1)
}

/// Words he sent from the phone are counted by their own row, and their "Hey Life" ask adds nothing.
@MainActor @Test func aSpokenAskSentFromThePhoneBeginsItsAnswerOnce() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":9,"text":"Added.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0 })
    func send(_ words: String, at start: TimeInterval) throws {
        thread.noteSpokenWake(start: t0.addingTimeInterval(start), end: t0.addingTimeInterval(start + 1))
        let ask = try #require(thread.heyLifeBubble?.id)
        thread.heardWords(
            words, start: t0.addingTimeInterval(start), end: t0.addingTimeInterval(start + 2), ask: ask)
        try #require(thread.sendHeyLifeWords() != nil)
    }
    try send("Add test oat milk", at: 0)
    try await until { thread.entries.first?.phase == .answered }
    let key = life.askedKeys.withLock { $0.last ?? nil }
    let record = try entry(9, at: 2, wakeStart: 0, answer: "Added.", askKey: key)
    thread.adopt([record])
    #expect(thread.heyLife.shown?.phase == .answered(entry: 9, firstLine: "Added."))
    #expect(thread.answersBegun == 1 && thread.asksSent == 0)
    // Settled by a read instead of its stream: still once.
    life.asked = { _ in throw MCPError.offline }
    try send("Water test plants", at: 100)
    try await until { thread.entries.last?.phase == .waiting }
    let laterKey = life.askedKeys.withLock { $0.last ?? nil }
    thread.adopt([record, try entry(10, at: 102, wakeStart: 100, answer: "Noted.", askKey: laterKey)])
    #expect(thread.heyLife.shown?.phase == .answered(entry: 10, firstLine: "Noted."))
    #expect(thread.answersBegun == 2)
}

@MainActor @Test func aTapLifeAlreadyHasForThatWakeLeavesOnlyItsEntry() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"error","entry":4,"what":"Life already has this request.","code":"wake_already_asked"}"#
    }
    let thread = LifeThread(api: life, cache: nil, now: { t0 })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.heardWords(
        "Water test plants", start: t0, end: t0.addingTimeInterval(2), ask: try #require(thread.heyLifeBubble?.id))
    #expect(thread.sendHeyLifeWords() != nil)
    try await until { life.askedRequests.withLock { !$0.isEmpty } }
    try await until { thread.entries.isEmpty }
    // His ask follows the entry Life already has, so the Live Activity does too.
    #expect(thread.heyLife.shown?.phase == .answering(entry: 4, step: nil))
}

@MainActor @Test func anotherErrorNamingAnEntryKeepsTheTappedRowWithItsLine() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"error","entry":4,"what":"Life was interrupted. Continue to check what finished.","code":"interrupted"}"#
    }
    let thread = LifeThread(api: life, cache: nil, now: { t0 })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.heardWords(
        "Water test plants", start: t0, end: t0.addingTimeInterval(2), ask: try #require(thread.heyLifeBubble?.id))
    #expect(thread.sendHeyLifeWords() != nil)
    try await until { thread.entries.first?.phase == .failed }
    #expect(thread.entries.first?.words == "Water test plants")
}

@MainActor @Test func aFailedTapSaysWhatItsRowSaysNeverLifeIsAnswering() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"error","entry":4,"what":"Life was interrupted. Continue to check what finished.","code":"interrupted"}"#
    }
    let thread = LifeThread(api: life, cache: nil, now: { t0 })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.heardWords(
        "Water test plants", start: t0, end: t0.addingTimeInterval(2), ask: try #require(thread.heyLifeBubble?.id))
    #expect(thread.sendHeyLifeWords() != nil)
    try await until { thread.entries.first?.phase == .failed }
    let row = try #require(thread.entries.first)
    let shown = HeyLifePresentation(try #require(thread.heyLife.shown))
    #expect(shown.title == row.failure)
    #expect(shown.glyph != .answering)
}

@MainActor @Test func anOfflineTapWaitsAsItsRowSaysNeverLifeIsAnswering() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life, cache: nil, now: { t0 })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.heardWords(
        "Water test plants", start: t0, end: t0.addingTimeInterval(2), ask: try #require(thread.heyLifeBubble?.id))
    #expect(thread.sendHeyLifeWords() != nil)
    try await until { thread.entries.first?.phase == .waiting }
    let shown = HeyLifePresentation(try #require(thread.heyLife.shown))
    #expect(shown.title == "Waiting for a connection")
    #expect(shown.glyph != .answering)
}

// hey-life-verified: at his speech end, the words the paired computer verified as his go as his ask, written at that
// end; never the bubble's live words, and allowed even when live preview words never arrived.
@MainActor @Test func atHisSpeechEndTheVerifiedWordsGoAsHisAskOnceWrittenWhereHisSpeechEnded() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":9,"text":"Added.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(6) })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let ask = try #require(thread.heyLife.shown?.id)
    thread.heardWords("Add test oat milk", start: t0, end: t0.addingTimeInterval(2.5), ask: ask)
    let end = t0.addingTimeInterval(3)
    let verified = "Hey Life, add test oat milk"
    // Still listening (he spoke on, re-armed): nothing goes, the next end sends it all.
    #expect(thread.sendHeyLifeWords(verified, ask: ask, speechEnd: end) == nil)
    thread.speechEnded(wakeStart: t0, at: end)
    // Another ask's end, a mismatched speech end, or no words, sends nothing.
    #expect(thread.sendHeyLifeWords(verified, ask: UUID(), speechEnd: end) == nil)
    #expect(thread.sendHeyLifeWords(verified, ask: ask, speechEnd: end.addingTimeInterval(1)) == nil)
    #expect(thread.sendHeyLifeWords("  ", ask: ask, speechEnd: end) == nil)
    #expect(thread.sendHeyLifeWords(verified, ask: ask, speechEnd: end) != nil)
    #expect(thread.heyLife.shown?.sent == verified)
    try await until { life.askedRequests.withLock { !$0.isEmpty } }
    let request = try #require(life.askedRequests.withLock { $0.last })
    // The route's anchored words, not the live preview's.
    #expect(request.words == verified)
    #expect(request.wakeStart == MainSessionRequest.instant(t0))
    // Written where his speech ended, never when it went: what he says after it is his own words (a continuation).
    #expect(request.wroteAt == MainSessionRequest.instant(end))
    // Sent once: neither his tap nor a second end sends it again, while following speech still opens a continuation.
    #expect(thread.sendHeyLifeWords() == nil)
    #expect(thread.sendHeyLifeWords(verified, ask: ask, speechEnd: end) == nil)
    thread.heardLevel(0.9, at: t0.addingTimeInterval(5))
    #expect(thread.heyLife.shown?.phase == .listening)
    #expect(thread.heyLife.shown?.isContinuation == true)
    #expect(thread.heyLifeBubble == nil)
    thread.heardWords("and check the hotel", start: t0.addingTimeInterval(5), end: t0.addingTimeInterval(6.5), ask: ask)
    #expect(thread.heyLifeBubble?.id == ask)
    #expect(thread.heyLifeBubble?.words == "and check the hotel")
    #expect(thread.sendHeyLifeWords() == nil)
    #expect(life.askedRequests.withLock { $0.count } == 1)
}

/// By his tap or the voice check: Life leaves a closed request's message card for his Send, a quiet one's goes.
@MainActor @Test(arguments: [true, false], [true, false])
func aSendSaysWhetherItsRequestClosed(turnedAway: Bool, byTap: Bool) async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":9,"text":"Ready.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(6) })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let ask = try #require(thread.heyLife.shown?.id)
    let end = t0.addingTimeInterval(3)
    thread.heardWords("tell Kit yes", start: t0, end: end, ask: ask)
    thread.speechEnded(wakeStart: t0, at: end, request: turnedAway ? "tell Kit yes" : nil)
    let sent =
        byTap
        ? thread.sendHeyLifeWords()
        : thread.sendHeyLifeWords("tell Kit yes", ask: ask, speechEnd: end)
    #expect(sent != nil)
    try await until { life.askedRequests.withLock { !$0.isEmpty } }
    #expect(life.askedRequests.withLock { $0.last }?.closed == (turnedAway ? true : nil))
}

@MainActor @Test func heKeepsSpeakingWhileItsVerifiedAndNothingGoes() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(4) })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let ask = try #require(thread.heyLife.shown?.id)
    thread.heardWords("Add test oat milk", start: t0, end: t0.addingTimeInterval(2.5), ask: ask)
    let end1 = t0.addingTimeInterval(3)
    let end2 = t0.addingTimeInterval(6)
    thread.speechEnded(wakeStart: t0, at: end1)
    // While the verdict is on its way he speaks on: the ask listens again, and the verdict's words never go.
    thread.heardLevel(0.9, at: t0.addingTimeInterval(4))
    #expect(thread.heyLife.shown?.phase == .listening)
    #expect(thread.sendHeyLifeWords("Hey Life, add test oat milk", ask: ask, speechEnd: end1) == nil)
    // Even after a second speech end (`end2`), a late verdict for `end1` is refused; only `end2` can submit.
    thread.speechEnded(wakeStart: t0, at: end2)
    #expect(thread.sendHeyLifeWords("Hey Life, add test oat milk", ask: ask, speechEnd: end1) == nil)
    #expect(thread.entries.isEmpty)
    #expect(thread.heyLife.shown?.sent == nil)
    #expect(thread.sendHeyLifeWords("Hey Life, add test oat milk and bread", ask: ask, speechEnd: end2) != nil)
    try await until { life.askedRequests.withLock { $0.count == 1 } }
    let request = try #require(life.askedRequests.withLock { $0.last })
    #expect(request.words == "Hey Life, add test oat milk and bread")
    #expect(request.wroteAt == MainSessionRequest.instant(end2))
    #expect(life.askedRequests.withLock { $0.count } == 1)
}

@MainActor @Test func verifiedShortQuestionReachesOutboxEvenWhenPreviewNeverArrived() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":12,"text":"Checked.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(2) })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(0.4))
    let ask = try #require(thread.heyLife.shown?.id)
    let end = t0.addingTimeInterval(0.9)
    // Preview never arrived: manual tap stays blocked (`canSend == false`), verified submission still reaches outbox.
    #expect(thread.heyLife.shown?.words == nil)
    #expect(thread.heyLife.shown?.canSend == false)
    #expect(thread.sendHeyLifeWords() == nil)
    thread.speechEnded(wakeStart: t0, at: end)
    #expect(thread.sendHeyLifeWords() == nil)
    let verified = "Hey Life, check my flights"
    #expect(thread.sendHeyLifeWords(verified, ask: ask, speechEnd: end) != nil)
    #expect(thread.heyLife.shown?.sent == verified)
    #expect(thread.heyLife.shown?.words == verified)
    #expect(thread.heyLifeBubble == nil)
    try await until { life.askedRequests.withLock { !$0.isEmpty } }
    let request = try #require(life.askedRequests.withLock { $0.last })
    #expect(request.words == verified)
    #expect(request.wakeStart == MainSessionRequest.instant(t0))
    #expect(request.wroteAt == MainSessionRequest.instant(end))
    // Neither a later tap nor a duplicate verdict submits again.
    #expect(thread.sendHeyLifeWords() == nil)
    #expect(thread.sendHeyLifeWords(verified, ask: ask, speechEnd: end) == nil)
    #expect(life.askedRequests.withLock { $0.count } == 1)
}

@MainActor @Test func noDoubleSubmitWhenTapOrArchiveLandsBeforeLateVerdict() async throws {
    // 1. Manual tap wins before a late verified verdict arrives: only the tap submits.
    let tapLife = FakeLife()
    tapLife.asked = { _ in #"{"kind":"reply","entry":14,"text":"Done.","refs":[],"acts":[]}"# }
    let tapThread = LifeThread(api: tapLife, cache: nil, now: { t0.addingTimeInterval(3) })
    tapThread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let tapAsk = try #require(tapThread.heyLife.shown?.id)
    tapThread.heardWords("Hey Life, set a timer", start: t0, end: t0.addingTimeInterval(2.5), ask: tapAsk)
    let end = t0.addingTimeInterval(2.5)
    tapThread.speechEnded(wakeStart: t0, at: end)
    #expect(tapThread.sendHeyLifeWords() != nil)
    #expect(tapThread.sendHeyLifeWords("Hey Life, set a timer", ask: tapAsk, speechEnd: end) == nil)
    try await until { tapLife.askedRequests.withLock { $0.count == 1 } }
    #expect(tapLife.askedRequests.withLock { $0.count } == 1)

    // 2. Archive entry lands before a late verified verdict arrives: verified submission is dropped.
    let archiveLife = FakeLife()
    let archiveThread = LifeThread(api: archiveLife, cache: nil, now: { t0.addingTimeInterval(4) })
    archiveThread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let archiveAsk = try #require(archiveThread.heyLife.shown?.id)
    archiveThread.speechEnded(wakeStart: t0, at: end)
    archiveThread.adopt([try entry(15, at: 3, wakeStart: 0)])
    #expect(archiveThread.heyLife.shown?.phase == .answering(entry: 15, step: nil))
    #expect(archiveThread.sendHeyLifeWords("Hey Life, set a timer", ask: archiveAsk, speechEnd: end) == nil)
    #expect(archiveLife.askedRequests.withLock { $0.isEmpty })
}

@MainActor @Test func continuityKeepsFollowingSpeechVisibleAcrossAnswerAndOfflineRecovery() async throws {
    // 1. Answer arrives during active follow-up speech: thread bubble stays visible, then settles on continuation coverage.
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":20,"text":"Flight is at 9.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(4) })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let ask = try #require(thread.heyLife.shown?.id)
    let end1 = t0.addingTimeInterval(2.5)
    thread.speechEnded(wakeStart: t0, at: end1)
    #expect(
        thread.sendHeyLifeWords(
            "Hey Life, check flights", ask: ask, speechEnd: end1,
            audioStart: t0, audioEnd: end1) != nil)
    try await until { thread.entries.first?.phase == .answered }
    // User speaks a continuation inside joinsUntil after Entry 20 answered.
    thread.heardLevel(0.9, at: t0.addingTimeInterval(5))
    thread.heardWords("and check the hotel", start: t0.addingTimeInterval(5), end: t0.addingTimeInterval(6.5), ask: ask)
    #expect(thread.heyLifeBubble?.id == ask)
    #expect(thread.heyLifeBubble?.phase == .listening)
    #expect(thread.heyLifeBubble?.words == "and check the hotel")
    // Re-adopting Entry 20 with [0, 2.5] never clears the newer continuation [5, 6.5].
    let e20 = try JSONDecoder.json().decode(
        ThreadWireEntry.self,
        from: JSONSerialization.data(withJSONObject: [
            "id": 20, "at": t0.addingTimeInterval(3).timeIntervalSinceReferenceDate,
            "words": "Hey Life, check flights", "answer": "Flight is at 9.",
            "wakeStart": t0.timeIntervalSinceReferenceDate,
            "speechStart": t0.timeIntervalSinceReferenceDate,
            "speechEnd": end1.timeIntervalSinceReferenceDate,
            "handed": [], "reactions": [], "refs": [],
        ]))
    thread.adopt([e20])
    #expect(thread.heyLifeBubble?.words == "and check the hotel")
    // Continuation Entry 21 covering [5, 6.5] settles the bubble cleanly.
    let e21 = try JSONDecoder.json().decode(
        ThreadWireEntry.self,
        from: JSONSerialization.data(withJSONObject: [
            "id": 21, "at": t0.addingTimeInterval(7).timeIntervalSinceReferenceDate,
            "words": "and check the hotel", "answer": "Hotel confirmed.",
            "wakeStart": t0.timeIntervalSinceReferenceDate,
            "speechStart": t0.addingTimeInterval(5).timeIntervalSinceReferenceDate,
            "speechEnd": t0.addingTimeInterval(6.5).timeIntervalSinceReferenceDate,
            "handed": [], "reactions": [], "refs": [],
        ]))
    thread.adopt([e20, e21])
    #expect(thread.heyLifeBubble == nil)
    #expect(thread.heyLife.shown?.phase == .answered(entry: 21, firstLine: "Hotel confirmed."))

    // 2. Offline tap recovers cleanly when host read adopts its entry by askKey + coverage.
    let offlineLife = FakeLife()
    offlineLife.asked = { _ in throw MCPError.offline }
    let offlineThread = LifeThread(api: offlineLife, cache: nil, now: { t0.addingTimeInterval(2) })
    offlineThread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let offlineAsk = try #require(offlineThread.heyLife.shown?.id)
    offlineThread.heardWords("check mail", start: t0, end: t0.addingTimeInterval(1.8), ask: offlineAsk)
    #expect(offlineThread.sendHeyLifeWords() != nil)
    try await until { offlineThread.entries.first?.phase == .waiting }
    let waitingKey = try #require(offlineThread.entries.first?.key)
    let recovered = try JSONDecoder.json().decode(
        ThreadWireEntry.self,
        from: JSONSerialization.data(withJSONObject: [
            "id": 30, "at": t0.addingTimeInterval(3).timeIntervalSinceReferenceDate,
            "askKey": waitingKey, "words": "check mail", "answer": "No new mail.",
            "wakeStart": t0.timeIntervalSinceReferenceDate,
            "speechStart": t0.timeIntervalSinceReferenceDate,
            "speechEnd": t0.addingTimeInterval(1.8).timeIntervalSinceReferenceDate,
            "handed": [], "reactions": [], "refs": [],
        ]))
    offlineThread.adopt([recovered])
    #expect(offlineThread.heyLife.shown?.phase == .answered(entry: 30, firstLine: "No new mail."))
}

@MainActor @Test func joinedWakesSubmitSecondWakeToOutboxUnderSecondWakeKeyAfterFirstAnswer() async throws {
    // 1. Tap submission after first answer on two joined wakes [t=0, t=5].
    let tapLife = FakeLife()
    tapLife.asked = { _ in #"{"kind":"reply","entry":42,"text":"Hotel confirmed.","refs":[],"acts":[]}"# }
    let tapThread = LifeThread(api: tapLife, cache: nil, now: { t0.addingTimeInterval(7) })
    tapThread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    tapThread.noteSpokenWake(start: t0.addingTimeInterval(5), end: t0.addingTimeInterval(6))
    let askId = try #require(tapThread.heyLife.shown?.id)
    let firstAnswer = try JSONDecoder.json().decode(
        ThreadWireEntry.self,
        from: JSONSerialization.data(withJSONObject: [
            "id": 41, "at": t0.addingTimeInterval(3).timeIntervalSinceReferenceDate,
            "words": "check my flight", "answer": "Flight at 9.",
            "wakeStart": t0.timeIntervalSinceReferenceDate,
            "speechStart": t0.timeIntervalSinceReferenceDate,
            "speechEnd": t0.addingTimeInterval(2).timeIntervalSinceReferenceDate,
            "handed": [], "reactions": [], "refs": [],
        ]))
    tapThread.adopt([firstAnswer])
    let preGreeting2 = t0.addingTimeInterval(4.5)
    let end2 = t0.addingTimeInterval(7)
    tapThread.heardWords("check the hotel", start: preGreeting2, end: end2, ask: askId)
    #expect(tapThread.sendHeyLifeWords() != nil)
    try await until { tapLife.askedRequests.withLock { $0.count == 1 } }
    let tapReq = try #require(tapLife.askedRequests.withLock { $0.last })
    #expect(tapReq.wakeStart == MainSessionRequest.instant(t0.addingTimeInterval(5)))
    #expect(tapReq.speechStart == MainSessionRequest.instant(preGreeting2))
    #expect(tapReq.wroteAt == MainSessionRequest.instant(end2))

    // 2. Verified submission after first answer on two joined wakes [t=0, t=5].
    let verifiedLife = FakeLife()
    verifiedLife.asked = { _ in #"{"kind":"reply","entry":44,"text":"Hotel confirmed.","refs":[],"acts":[]}"# }
    let verifiedThread = LifeThread(api: verifiedLife, cache: nil, now: { t0.addingTimeInterval(7) })
    verifiedThread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    verifiedThread.noteSpokenWake(start: t0.addingTimeInterval(5), end: t0.addingTimeInterval(6))
    let vAskId = try #require(verifiedThread.heyLife.shown?.id)
    verifiedThread.adopt([firstAnswer])
    verifiedThread.speechEnded(wakeStart: t0.addingTimeInterval(5), at: end2)
    #expect(
        verifiedThread.sendHeyLifeWords(
            "Hey Life, check the hotel", ask: vAskId, speechEnd: end2,
            audioStart: preGreeting2, audioEnd: end2) != nil)
    try await until { verifiedLife.askedRequests.withLock { $0.count == 1 } }
    let vReq = try #require(verifiedLife.askedRequests.withLock { $0.last })
    #expect(vReq.wakeStart == MainSessionRequest.instant(t0.addingTimeInterval(5)))
    #expect(vReq.speechStart == MainSessionRequest.instant(preGreeting2))
    #expect(vReq.wroteAt == MainSessionRequest.instant(end2))
}

@MainActor @Test func preGreetingCapturedSpeechStartSurvivesOutboxFreshPairedReadAndLocalCache() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("life-thread-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":50,"text":"Flight at 9.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: cache, now: { t0.addingTimeInterval(3) })
    let preGreeting = t0.addingTimeInterval(-0.5)
    let audioEnd = t0.addingTimeInterval(2.2)
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(0.8))
    let askId = try #require(thread.heyLife.shown?.id)
    thread.speechEnded(wakeStart: t0, at: audioEnd)
    #expect(
        thread.sendHeyLifeWords(
            "Hey Life, check my flight", ask: askId, speechEnd: audioEnd,
            audioStart: preGreeting, audioEnd: audioEnd) != nil)
    try await until { life.askedRequests.withLock { $0.count == 1 } }
    let req = try #require(life.askedRequests.withLock { $0.last })
    #expect(req.wakeStart == MainSessionRequest.instant(t0))
    #expect(req.speechStart == MainSessionRequest.instant(preGreeting))
    #expect(req.wroteAt == MainSessionRequest.instant(audioEnd))

    // Fresh paired host read returns pre-greeting speechStart independently of wakeStart; reload from cache keeps both.
    let wireJson = """
        {"askJoinGapMs":15000,"items":[{"kind":"entry","id":50,"at":"\(MainSessionRequest.instant(t0.addingTimeInterval(2.5)))","words":"Hey Life, check my flight","answer":"Flight at 9.","wakeStart":"\(MainSessionRequest.instant(t0))","speechStart":"\(MainSessionRequest.instant(preGreeting))","speechEnd":"\(MainSessionRequest.instant(audioEnd))","handed":[],"reactions":[],"refs":[]}]}
        """
    let read = try ThreadRead.parsed(wireJson)
    let freshEntry = try #require(read.entries.first)
    #expect(freshEntry.wakeStart == t0)
    #expect(freshEntry.speechStart == preGreeting)
    #expect(freshEntry.speechEnd == audioEnd)
    thread.adopt(read.entries)
    await thread.savesWritten()

    let reloaded = LifeThread(api: life, cache: cache, now: { t0.addingTimeInterval(4) })
    reloaded.noteSpokenWake(start: t0, end: t0.addingTimeInterval(0.8))
    #expect(reloaded.heyLife.shown?.phase == .answered(entry: 50, firstLine: "Flight at 9."))
    #expect(reloaded.heyLife.shown?.speechCutoff == audioEnd)
}

// Regression case hey-life-lost-on-relaunch: iOS closed the app mid-ask, the Live Activity went on and the relaunched app
// showed nothing. The app keeps the wake until `onSpokenWakeSettled`, and takes it up again at launch.
@MainActor @Test func aRelaunchedAppTakesUpItsWakeUntilHeSentOrCancelledIt() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    func launched() -> (thread: LifeThread, settled: () -> Int) {
        let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(4) })
        let count = Mutex(0)
        thread.onSpokenWakeSettled = { count.withLock { $0 += 1 } }
        thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
        return (thread, { count.withLock { $0 } })
    }
    let (first, relaunched) = (launched(), launched())
    let ask = try #require(first.thread.heyLife.shown?.id)
    // The same ask, so the app finds its own Live Activity again; it looks for the answer, and offers no words to send.
    #expect(relaunched.thread.heyLife.shown?.id == ask)
    #expect(relaunched.thread.heyLifeBubble?.phase == .listening)
    #expect(relaunched.thread.rereadsEvery == 2)
    #expect(relaunched.thread.sendHeyLifeWords() == nil)
    #expect(relaunched.settled() == 0)
    // Sent, though Life never got it: the kept question goes again by itself, so the wake must not come back beside it.
    first.thread.heardWords("Hey Life, set a timer", start: t0, end: t0.addingTimeInterval(2.5), ask: ask)
    #expect(first.settled() == 0)
    #expect(first.thread.sendHeyLifeWords() != nil)
    #expect(first.settled() == 1)
    relaunched.thread.cancelHeyLife(ask: ask)
    #expect(relaunched.settled() == 1)
    // Sent while still talking: the ask goes on listening for the rest, and the sent words still never come back.
    let talking = launched()
    talking.thread.heardWords("Hey Life, set a timer", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    talking.thread.heardLevel(0.9, at: t0.addingTimeInterval(3.5))
    #expect(talking.thread.sendHeyLifeWords() != nil)
    #expect(talking.thread.heyLife.shown?.isContinuation == true)
    #expect(talking.settled() == 1)
    // A second ask cancelled while the first, sent, still waits for its entry: forgotten too.
    let later = t0.addingTimeInterval(60)
    first.thread.noteSpokenWake(start: later, end: later.addingTimeInterval(1))
    let second = try #require(first.thread.heyLife.shown?.id)
    #expect(second != ask)
    let settled = first.settled()
    first.thread.cancelHeyLife(ask: second)
    #expect(first.settled() == settled + 1)
}

// A follow-up names the wake it follows and its own start, so Life never takes it for a second send of that wake.
@MainActor @Test func aFollowUpGoesUnderItsWakeWithItsOwnStartAndWaitsOfflineLikeAnyAsk() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":9,"text":"Added.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(8) })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let ask = try #require(thread.heyLife.shown?.id)
    let end = t0.addingTimeInterval(3)
    thread.speechEnded(wakeStart: t0, at: end)
    // The kept audio starts late, as when the pendant's first page was lost: still this wake's first send.
    #expect(
        thread.sendHeyLifeWords(
            "Hey Life, add oat milk", ask: ask, speechEnd: end, audioStart: t0.addingTimeInterval(1.4), audioEnd: end)
            != nil)
    try await until { thread.entries.first?.phase == .answered }
    let first = try #require(life.askedRequests.withLock { $0.last })
    #expect(first.wakeStart == MainSessionRequest.instant(t0))
    #expect(first.speechStart == MainSessionRequest.instant(t0))

    life.asked = { _ in throw MCPError.offline }
    let (from, to) = (t0.addingTimeInterval(5), t0.addingTimeInterval(7))
    thread.heardLevel(0.9, at: from)
    thread.speechEnded(wakeStart: t0, at: to)
    #expect(
        thread.sendHeyLifeWords("and test bread", ask: ask, speechEnd: to, audioStart: from, audioEnd: to) != nil)
    try await until { thread.entries.last?.phase == .waiting }
    let followUp = try #require(life.askedRequests.withLock { $0.last })
    #expect(followUp.words == "and test bread")
    #expect(followUp.wakeStart == MainSessionRequest.instant(t0))
    #expect(followUp.speechStart == MainSessionRequest.instant(from))
    #expect(followUp.wroteAt == MainSessionRequest.instant(to))
    #expect(HeyLifePresentation(try #require(thread.heyLife.shown)).title == "Waiting for a connection")
}

// Two wakes joined, the first one sent: what follows is of the wake that was sent, and its cancel is of the rest alone.
@Test func aFollowUpAndItsCancelNameTheWakeThatWasSent() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(wake(4), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(8))
    #expect(
        asks.sentVerified(
            ask: ask, words: "Hey Life, add milk", speechEnd: t0.addingTimeInterval(8), audioStart: t0,
            audioEnd: t0.addingTimeInterval(8)) == true)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(10), joinGap: 15)
    #expect(asks.shown?.isContinuation == true)
    #expect(asks.cancel(ask: ask) == [HeyLifeCancel(wakeStart: t0, rest: t0.addingTimeInterval(8))])
}

// MARK: Still listening

/// His request sent by the phone at 3 s, Life at work on it: what the thread's working line then says.
@MainActor private final class StillListening {
    private let clock = Mutex(t0.addingTimeInterval(3))
    var time: Date {
        get { clock.withLock { $0 } }
        set { clock.withLock { $0 = newValue } }
    }
    let life = FakeLife()
    private(set) lazy var thread = LifeThread(api: life, cache: nil, now: { [self] in clock.withLock { $0 } })
    let isHeld = Mutex(true)

    init(
        answer: Result<String, any Error> = .success(#"{"kind":"reply","entry":9,"text":"Added.","refs":[],"acts":[]}"#)
    ) {
        life.asked = { [self] _ in
            while isHeld.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(2)) }
            return try answer.get()
        }
    }

    func send(closed: Bool = false) throws {
        thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
        let ask = try #require(thread.heyLife.shown?.id)
        thread.heardWords("Hey Life, add test oat milk", start: t0, end: time, ask: ask)
        #expect(!isShown, "before his words went")
        thread.speechEnded(wakeStart: t0, at: time, request: closed ? "Hey Life, add test oat milk" : nil)
        #expect(!isShown, "while his words are checked")
        try #require(thread.sendHeyLifeWords("Hey Life, add test oat milk", ask: ask, speechEnd: time) != nil)
    }

    var isShown: Bool { thread.entries.contains { thread.isStillListening(on: $0) } }
    func letGo() { isHeld.withLock { $0 = false } }
}

@MainActor @Test func itSaysStillListeningExactlyWhileAFollowUpIsTaken() async throws {
    let world = StillListening()
    try world.send()
    #expect(world.isShown && world.thread.stillListeningLevel == nil)
    let until = try #require(world.thread.heyLife.shown?.joinsUntil)
    // One instant before the window closes a follow-up is taken; at its end none is, and the line is gone.
    world.time = until.addingTimeInterval(-0.1)
    #expect(world.isShown)
    world.time = until
    #expect(!world.isShown)
    world.thread.heardLevel(0.9, at: until)
    #expect(world.thread.heyLife.shown?.phase != .listening)
    // Its row keeps the room, so nothing moves.
    #expect(world.thread.entries.allSatisfy { world.thread.isHeyLifeRow($0) })
    world.letGo()
}

@MainActor @Test func hisVoiceWakesTheBarsThenHisWordsTakeOver() throws {
    let world = StillListening()
    try world.send()
    world.time = t0.addingTimeInterval(6)
    world.thread.heardLevel(0.8, at: world.time)
    #expect(world.isShown && world.thread.stillListeningLevel == 0.8)
    // His words show in the composer: one place says it listens, not two.
    let ask = try #require(world.thread.heyLife.shown?.id)
    world.thread.heardWords("and test bread", start: t0.addingTimeInterval(5), end: world.time, ask: ask)
    #expect(world.thread.heyLifeBubble?.words == "and test bread" && !world.isShown)
    // The follow-up went: he can add to it again.
    world.thread.speechEnded(wakeStart: t0, at: world.time)
    #expect(world.thread.sendHeyLifeWords("and test bread", ask: ask, speechEnd: world.time) != nil)
    #expect(world.isShown)
    world.letGo()
}

/// A cough after his request: no words, no news. The window still closes on time, once.
@MainActor @Test func aSoundWithNoWordsStillLetsTheWindowCloseOnTime() throws {
    let world = StillListening()
    try world.send()
    world.time = t0.addingTimeInterval(6)
    world.thread.heardLevel(0.8, at: world.time)
    world.time = t0.addingTimeInterval(7.5)
    world.thread.speechEnded(wakeStart: t0, at: world.time)
    var asks = world.thread.heyLife
    let until = try #require(asks.shown?.joinsUntil)
    #expect(world.isShown && asks.shown?.phase == .transcribing && asks.nextChange == until)
    asks.advance(to: until)
    #expect(asks.shown?.acceptsContinuation == false)
    #expect(asks.nextChange == until.addingTimeInterval(SpokenAskState.noNewsAfter))
    world.letGo()
}

@MainActor @Test(arguments: ["cancel", "stop", "new wake", "pendant lost", "switched off"])
func itGoesAtOnce(on event: String) async throws {
    let world = StillListening()
    try world.send()
    #expect(world.isShown)
    let thread = world.thread
    world.time = t0.addingTimeInterval(6)
    switch event {
    case "cancel":
        thread.heardLevel(0.8, at: world.time)
        thread.cancelHeyLife(ask: try #require(thread.heyLife.shown?.id))
    case "stop":
        // Before Life answers the Stop.
        let stopping = Task { await thread.stop() }
        await Task.yield()
        #expect(!world.isShown)
        world.letGo()
        await stopping.value
    case "new wake": thread.noteSpokenWake(start: world.time, end: world.time.addingTimeInterval(1))
    case "pendant lost": thread.interruptSpokenWake(.pendantDropped)
    default: thread.stopSayingStillListening()
    }
    #expect(!world.isShown)
    world.letGo()
}

@MainActor @Test func aClosedRequestAWaitingOneAndATypedOneNeverSayIt() async throws {
    let closed = StillListening()
    try closed.send(closed: true)
    #expect(!closed.isShown)
    closed.letGo()

    let offline = StillListening(answer: .failure(MCPError.offline))
    offline.letGo()
    try offline.send()
    try await until { offline.thread.entries.first?.phase == .waiting }
    #expect(!offline.isShown)

    let typed = StillListening()
    try typed.send()
    typed.thread.ask("A typed test ask", screen: MainSessionScreen())
    let row = try #require(typed.thread.entries.last)
    #expect(!typed.thread.isStillListening(on: row) && !typed.thread.isHeyLifeRow(row))
    typed.letGo()
}

/// Read back from the computer, its row has no wake of its own: the ask knows it by its number.
@MainActor @Test func anAskHeardByTheRecordingSaysItToo() throws {
    var time = t0.addingTimeInterval(3)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { time })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.adopt([try entry(4, at: 2, wakeStart: 0)])
    let row = try #require(thread.entries.first)
    #expect(thread.isStillListening(on: row))
    time = t0.addingTimeInterval(16)
    #expect(!thread.isStillListening(on: row))
}
