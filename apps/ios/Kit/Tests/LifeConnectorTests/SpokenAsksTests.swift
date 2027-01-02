import Foundation
import Glance
import LifeCache
import Synchronization
import Testing
import Wire
@testable import LifeThreadState
@testable import LifeWire

// Replays of "Hey Life" asks with made-up entries: each a sequence of events with its own time.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)

private func wake(_ at: TimeInterval, heard: TimeInterval = 1) -> SpokenAskState.Wake {
    .init(start: t0.addingTimeInterval(at), end: t0.addingTimeInterval(at + heard))
}

/// A thread entry as Life reads it, its times seconds after `t0`.
private func entry(
    _ id: Int, at: TimeInterval, wakeStart: TimeInterval? = nil,
    speechStart: TimeInterval? = nil, speechEnd: TimeInterval? = nil,
    askKey: String? = nil, words: String = "Made-up ask",
    answer: String? = nil, error: String? = nil,
    canContinue: Bool = false, step: (String, String)? = nil
) throws -> ThreadWireEntry {
    var json: [String: Any] = [
        "id": id, "at": t0.addingTimeInterval(at).timeIntervalSinceReferenceDate, "words": words,
        "handed": [], "reactions": [], "refs": [],
    ]
    if let wakeStart { json["wakeStart"] = t0.addingTimeInterval(wakeStart).timeIntervalSinceReferenceDate }
    if let speechStart { json["speechStart"] = t0.addingTimeInterval(speechStart).timeIntervalSinceReferenceDate }
    if let speechEnd { json["speechEnd"] = t0.addingTimeInterval(speechEnd).timeIntervalSinceReferenceDate }
    if let askKey { json["askKey"] = askKey }
    if let answer { json["answer"] = answer }
    if let error { json["error"] = error }
    if canContinue { json["canContinue"] = true }
    if let step { json["progress"] = ["verb": step.0, "what": step.1] }
    return try JSONDecoder.json().decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: json))
}

// MARK: The reducer

@Test func aWakeListensUntilLifesJoinGapClosesThenTranscribesThenEndsWithNoNews() {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    #expect(asks.shown?.phase == .listening)
    #expect(asks.nextChange == t0.addingTimeInterval(16))
    asks.advance(to: t0.addingTimeInterval(15.9))
    #expect(asks.shown?.phase == .listening)
    asks.advance(to: t0.addingTimeInterval(16))
    #expect(asks.shown?.phase == .transcribing)
    // No news is counted from the join window's close, not from the wake.
    #expect(asks.nextChange == t0.addingTimeInterval(16 + SpokenAskState.noNewsAfter))
    asks.advance(to: t0.addingTimeInterval(15.9 + SpokenAskState.noNewsAfter))
    #expect(asks.shown?.phase == .transcribing)
    asks.advance(to: t0.addingTimeInterval(16 + SpokenAskState.noNewsAfter))
    #expect(asks.shown?.phase == .ended(.noNews))
    #expect(asks.nextChange == nil)
}

/// The pendant's ask reached Life first, cut short of his speech: the phone's late send goes as a follow-up, and Life
/// refuses it for the wake it already has.
@Test func aLateSendRefusedForTheWakeLifeHasLeavesThatEntryShown() throws {
    var asks = SpokenAsks()
    let start = t0
    asks.heard(wake(0), joinGap: 15)
    asks.heard(level: 0.8, at: t0.addingTimeInterval(3), joinGap: 15)
    let end = t0.addingTimeInterval(3)
    asks.speechEnded(wakeStart: start, at: end)
    let ask = try #require(asks.shown?.id)
    asks.received([try entry(7, at: 2, wakeStart: 0, speechStart: 0, speechEnd: 1.5, askKey: "pendant")])
    #expect(asks.shown?.isContinuation == true)
    let sends = asks.sentVerifiedContinuation(
        ask: ask, words: "Made-up ask", speechEnd: end, audioStart: start, audioEnd: end, localKey: "phone")
    #expect(sends)
    asks.answering(entry: 7, wakeStart: start, localKey: "phone")
    #expect(asks.shown?.phase == .answering(entry: 7, step: nil))
    #expect(asks.shown?.sent == nil)
    asks.received([
        try entry(
            7, at: 2, wakeStart: 0, speechStart: 0, speechEnd: 1.5, askKey: "pendant", answer: "Made-up answer")
    ])
    #expect(asks.shown?.phase == .answered(entry: 7, firstLine: "Made-up answer"))
}

// MARK: The recording that never comes

/// His speech said up to 3 s, the voice check leaving it to the recording for `why`, at most with `words` on screen.
private func waitingForTheRecording(words: String?, why: String = "not_his") throws -> (asks: SpokenAsks, ask: UUID) {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(level: 0.8, at: t0.addingTimeInterval(3), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    let end = t0.addingTimeInterval(3)
    if let words { asks.heard(words: words, start: t0, end: end, ask: ask) }
    asks.checking(ask: ask, .confirming, end)
    asks.speechEnded(wakeStart: t0, at: end)
    asks.checking(ask: ask, .recording, end, why)
    #expect(asks.shown?.waitingOn == .recording)
    return (asks, ask)
}

/// Life's entry covering no audio, or less than he said: it held the phone on "Waiting for the recording…" for 180 s.
@Test(arguments: [nil, 1.5] as [TimeInterval?])
func aRefusedRecordingEndsAWordlessWaitAtOnce(covered: TimeInterval?) throws {
    var (asks, _) = try waitingForTheRecording(words: nil)
    asks.received([
        try entry(
            5, at: 12, wakeStart: 0, speechStart: covered.map { _ in 0 }, speechEnd: covered,
            error: "That wasn’t your voice, so Life did nothing.")
    ])
    #expect(
        asks.shown?.phase
            == .entryEnded(entry: 5, line: "That wasn’t your voice, so Life did nothing.", canContinue: false))
    #expect(asks.nextChange == nil)
}

@Test(arguments: [nil, 1.5] as [TimeInterval?])
func aRefusedRecordingLeavesHisWordsReadyToSendAtOnce(covered: TimeInterval?) throws {
    var (asks, ask) = try waitingForTheRecording(words: "Hey Life, water the ferns")
    let refused = try entry(
        5, at: 12, wakeStart: 0, speechStart: covered.map { _ in 0 }, speechEnd: covered,
        error: "That wasn’t your voice, so Life did nothing.")
    asks.received([refused])
    let kept = try #require(asks.shown)
    #expect(kept.phase == .transcribing)
    #expect(kept.waitingOn == .needsSend)
    #expect(kept.waitLine == "That wasn’t your voice, so Life did nothing.")
    #expect(kept.words == "Hey Life, water the ferns")
    #expect(kept.canSend)
    // His tap sends them, and the refusal read again never ends what he sent.
    #expect(asks.sent(ask: ask, words: "Hey Life, water the ferns", localKey: "tap")?.wakeStart == t0)
    asks.received([refused])
    #expect(asks.shown?.sent == "Hey Life, water the ferns")
    asks.received([
        refused,
        try entry(6, at: 20, wakeStart: 0, speechStart: 0, speechEnd: 3, askKey: "tap", answer: "Made-up answer"),
    ])
    #expect(asks.shown?.phase == .answered(entry: 6, firstLine: "Made-up answer"))
}

@Test func wordsWaitThirtySecondsForTheRecordingThenForHisTap() throws {
    var (asks, ask) = try waitingForTheRecording(words: "Hey Life, water the ferns")
    let limit = t0.addingTimeInterval(3 + 30)
    // His speech at 3 s keeps the join window open until 18 s.
    asks.advance(to: t0.addingTimeInterval(18))
    #expect(asks.nextChange == limit)
    asks.advance(to: limit.addingTimeInterval(-0.1))
    #expect(asks.shown?.waitingOn == .recording)
    asks.advance(to: limit)
    let kept = try #require(asks.shown)
    #expect(kept.waitingOn == .needsSend)
    #expect(kept.waitLine == "Couldn’t confirm your voice.")
    #expect(kept.canSend)
    // No clock, delay or late check takes them back.
    #expect(asks.nextChange == nil)
    asks.advance(to: t0.addingTimeInterval(3600))
    asks.ended(.offline, wakeStart: t0)
    asks.uploadsFailing(sentThrough: nil, since: t0, now: t0.addingTimeInterval(3600))
    asks.checking(ask: ask, .recording, t0.addingTimeInterval(3), "timeout")
    #expect(asks.shown == kept)
    // The recording, however late, still starts it.
    for answer in [nil, "Made-up answer"] {
        var late = asks
        late.received([try entry(7, at: 90, wakeStart: 0, answer: answer)])
        #expect(
            late.shown?.phase
                == (answer == nil ? .answering(entry: 7, step: nil) : .answered(entry: 7, firstLine: answer)))
        #expect(late.shown?.waitingOn == nil)
    }
    // So does his tap, once.
    #expect(asks.sent(ask: ask, words: "Hey Life, water the ferns")?.end == t0.addingTimeInterval(3))
    #expect(asks.sent(ask: ask, words: "Hey Life, water the ferns") == nil)
    #expect(asks.shown?.sent == "Hey Life, water the ferns")
}

@Test func wordsWaitingForHisTapSurviveARelaunch() throws {
    var (asks, ask) = try waitingForTheRecording(words: "Hey Life, water the ferns", why: "short_greeting")
    asks.advance(to: t0.addingTimeInterval(33))
    let kept = try #require(asks.shown)
    var restored = SpokenAsks(asks: [kept])
    #expect(restored.shown?.waitingOn == .needsSend)
    #expect(restored.shown?.waitLine == "Request was too short to confirm.")
    restored.advance(to: t0.addingTimeInterval(3600))
    #expect(restored.shown?.words == "Hey Life, water the ferns")
    #expect(restored.sent(ask: ask, words: "Hey Life, water the ferns")?.wakeStart == t0)
}

@Test func hisSpeechEndingSaysTranscribingAtOnceAndOnlyForItsOwnListeningWake() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    // Another wake's end changes nothing.
    asks.speechEnded(wakeStart: t0.addingTimeInterval(40))
    #expect(asks.shown?.phase == .listening)
    asks.speechEnded(wakeStart: t0)
    #expect(asks.shown?.phase == .transcribing, "long before the join gap closes at 16 s")
    #expect(asks.nextChange == t0.addingTimeInterval(16), "the window still closes on time")
    // A quiet page changes nothing; Life's entry still moves it on.
    asks.heard(level: 0.1, at: t0.addingTimeInterval(5), joinGap: 15)
    #expect(asks.shown?.phase == .transcribing)
    asks.received([try entry(3, at: 8, wakeStart: 0)])
    #expect(asks.shown?.phase == .answering(entry: 3, step: nil))
    // Never takes an ask with an entry back.
    asks.speechEnded(wakeStart: t0)
    #expect(asks.shown?.phase == .answering(entry: 3, step: nil))
}

@Test func heSpeaksOnAfterHisSpeechEndInsideTheJoinGapSoItListensAndEndsAgain() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.speechEnded(wakeStart: t0)
    // 3 s later, still inside Life's join gap: listening again, its window from his new words.
    asks.heard(level: 0.9, at: t0.addingTimeInterval(7), joinGap: 15)
    #expect(asks.shown?.phase == .listening)
    #expect(asks.shown?.joinsUntil == t0.addingTimeInterval(22))
    #expect(asks.shown?.isHearing(at: t0.addingTimeInterval(8)) == true)
    asks.speechEnded(wakeStart: t0)
    #expect(asks.shown?.phase == .transcribing)
    #expect(asks.shown?.isHearing(at: t0.addingTimeInterval(21)) == true)
    #expect(asks.shown?.isHearing(at: t0.addingTimeInterval(22)) == false)
}

@Test func noReArmOnceTheJoinGapClosedWhileAnAcceptedEntryStillKeepsContinuationArmedInsideTheGap() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.speechEnded(wakeStart: t0)
    // Past the join gap (16 s): his words are a new ask's, never this one's.
    asks.heard(level: 0.9, at: t0.addingTimeInterval(16), joinGap: 15)
    #expect(asks.shown?.phase == .transcribing)
    // With an accepted entry still inside joinsUntil, loud audio opens a fresh continuation interval!
    var answered = SpokenAsks()
    answered.heard(wake(0), joinGap: 15)
    answered.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(3))
    answered.received([try entry(4, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 3)])
    #expect(answered.shown?.phase == .answering(entry: 4, step: nil))
    #expect(answered.shown?.isHearing(at: t0.addingTimeInterval(7)) == true)
    answered.heard(level: 0.9, at: t0.addingTimeInterval(7), joinGap: 15)
    #expect(answered.shown?.phase == .listening)
    #expect(answered.shown?.isContinuation == true)
    #expect(answered.shown?.canSend == false)
}

@Test func aLongMonologueWithASlowEntryIsNotNoNews() throws {
    // He keeps talking 60 s after the wake (a second wake extends it), then Life's entry takes 67 s more.
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(wake(14), joinGap: 15)
    asks.heard(wake(28), joinGap: 15)
    asks.advance(to: t0.addingTimeInterval(44 + 67))
    #expect(asks.shown?.phase == .transcribing)
    asks.received([try entry(9, at: 111, wakeStart: 0, speechStart: 0, speechEnd: 44)])
    #expect(asks.shown?.phase == .answering(entry: 9, step: nil))
}

@Test func anEntryOnlyMovesItsAskForward() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.received([try entry(7, at: 20, wakeStart: 0, answer: "Done.")])
    // An older copy of the same entry (a cached push, a stale page) never takes it back to under way.
    asks.received([try entry(7, at: 20, wakeStart: 0, step: ("Checking", "mail"))])
    #expect(asks.shown?.phase == .answered(entry: 7, firstLine: "Done."))
    // A step under way replaces an earlier step.
    asks.heard(wake(100), joinGap: 15)
    asks.received([try entry(8, at: 120, wakeStart: 100, step: ("Reading", "mail"))])
    asks.received([try entry(8, at: 120, wakeStart: 100, step: ("Writing", "the reply"))])
    #expect(asks.shown?.phase == .answering(entry: 8, step: "Writing the reply"))
}

@Test func aWakeInsideTheJoinGapExtendsTheAskAndOneOutsideStartsANewOneShownNewest() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(wake(10), joinGap: 15)
    #expect(asks.asks.count == 1)
    #expect(asks.shown?.wakes.count == 2)
    #expect(asks.shown?.joinsUntil == t0.addingTimeInterval(26))
    // The same wake posted twice joins nothing new.
    asks.heard(wake(10), joinGap: 15)
    #expect(asks.shown?.wakes.count == 2)
    asks.heard(wake(40), joinGap: 15)
    #expect(asks.asks.count == 2)
    let newest = try #require(asks.shown)
    #expect(newest.wakes == [wake(40)])
    // The first ask's entry, matched by its second wake and coverage, moves the first ask alone; the newest still listens.
    asks.received([try entry(1, at: 30, wakeStart: 10, speechStart: 0, speechEnd: 12)])
    #expect(asks.asks[0].phase == .answering(entry: 1, step: nil))
    #expect(asks.shown?.id == newest.id)
    #expect(asks.shown?.phase == .listening)
}

@Test func anEntryMovesItsAskThroughAnsweringToAnsweredOrToItsOwnEndedLine() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.received([try entry(7, at: 20, wakeStart: 0, step: ("Checking", "the calendar"))])
    #expect(asks.shown?.phase == .answering(entry: 7, step: "Checking the calendar"))
    asks.received([try entry(7, at: 20, wakeStart: 0, answer: "Dinner is at 8.\nTable for two.")])
    #expect(asks.shown?.phase == .answered(entry: 7, firstLine: "Dinner is at 8."))

    asks.heard(wake(100), joinGap: 15)
    asks.received([try entry(8, at: 120, wakeStart: 100, error: "Life couldn't finish that.", canContinue: true)])
    #expect(asks.shown?.phase == .entryEnded(entry: 8, line: "Life couldn't finish that.", canContinue: true))
    // Time never moves an ask Life has an entry for.
    asks.advance(to: t0.addingTimeInterval(10_000))
    #expect(asks.shown?.phase == .entryEnded(entry: 8, line: "Life couldn't finish that.", canContinue: true))
}

@Test func aPhoneEndEndsOnlyItsOwnWakeAndLifesEntryStillBeatsIt() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(wake(40), joinGap: 15)
    asks.ended(.wakeRefused, wakeStart: t0)
    #expect(asks.asks[0].phase == .ended(.wakeRefused))
    #expect(asks.shown?.phase == .listening)
    // With no wake named, the newest ask still waiting on its entry ends.
    asks.ended(.macNotAnswering)
    #expect(asks.shown?.phase == .ended(.macNotAnswering))
    // The Mac was only slow: its entry lands and wins.
    asks.received([try entry(3, at: 60, wakeStart: 40, answer: "Done.")])
    #expect(asks.shown?.phase == .answered(entry: 3, firstLine: "Done."))
    // A phone end never overrides what Life said.
    asks.ended(.offline, wakeStart: t0.addingTimeInterval(40))
    #expect(asks.shown?.phase == .answered(entry: 3, firstLine: "Done."))
}

/// Regression case: hey-life-listening-bubble-cleared
/// (audit 2026-12-20, F3): an older entry landing 0.068 s, then 6.3 s, after a newer wake cleared its "Listening…"
/// bubble; and a 30 s timer claimed listening with no evidence. Only the entry carrying this wake's start moves it,
/// and its end is a reason, never a silent disappearance.
@MainActor @Test func heyLifeListeningBubbleClearedOnlyByItsOwnWakesEntry() throws {
    let clock = Mutex(t0)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { clock.withLock { $0 } })
    var settled = 0
    thread.onSpokenWakeSettled = { settled += 1 }
    let calendar = Calendar(identifier: .gregorian)
    // An earlier spoken ask (its own wake 40 s before) is still on its way.
    thread.adopt([try entry(1, at: -38, wakeStart: -40)])

    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let bubble = try #require(thread.heyLifeBeforeEntry?.id)
    #expect(thread.timeline(calendar: calendar).lines.last == .spokenWake(bubble))

    // 0.068 s later: a new entry of the earlier wake, and a typed ask, land. Neither is this wake's.
    clock.withLock { $0 = t0.addingTimeInterval(0.068) }
    thread.adopt([
        try entry(1, at: -38, wakeStart: -40), try entry(2, at: -2, wakeStart: -40, answer: "Earlier answer."),
        try entry(3, at: -1),
    ])
    #expect(thread.heyLifeBeforeEntry?.id == bubble)
    // 6.3 s later: the earlier ask's answer lands.
    clock.withLock { $0 = t0.addingTimeInterval(6.3) }
    thread.adopt([try entry(1, at: -38, wakeStart: -40, answer: "Earlier.")])
    #expect(thread.heyLifeBeforeEntry?.id == bubble)
    #expect(thread.heyLifeBeforeEntry?.phase == .listening)
    #expect(settled == 0)

    // Past Life's join gap it no longer claims listening, and still waits for its entry.
    clock.withLock { $0 = t0.addingTimeInterval(30) }
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    #expect(thread.heyLifeBeforeEntry?.phase == .transcribing)

    // Its own entry lands: the bubble gives way to the entry's row.
    thread.adopt([try entry(4, at: 25, wakeStart: 0)])
    #expect(thread.heyLifeBeforeEntry == nil)
    #expect(thread.heyLife.shown?.phase == .answering(entry: 4, step: nil))
    #expect(settled == 1)
    #expect(!thread.timeline(calendar: calendar).lines.contains(.spokenWake(bubble)))
}

@MainActor @Test func aStalledWakeEndsWithNoNewsAndForgetsItsPairing() throws {
    let clock = Mutex(t0)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { clock.withLock { $0 } })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    clock.withLock { $0 = t0.addingTimeInterval(16 + SpokenAskState.noNewsAfter) }
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    #expect(thread.heyLife.shown?.phase == .ended(.noNews))
    #expect(thread.heyLifeBeforeEntry == nil)
    thread.startOver()
    #expect(thread.heyLife.shown == nil)
}

/// Regression case: hey-life-dismissed-shows-nothing (22 Dec 2026): he dismissed a delay notice, and
/// the open thread was not read again until Life had answered.
@MainActor @Test func aDismissedWakesEntryIsStillLookedForUntilItLands() throws {
    let clock = Mutex(t0)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { clock.withLock { $0 } })
    #expect(thread.rereadsEvery == nil)
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.endSpokenWake(.macNotAnswering)
    thread.cancelHeyLife(ask: try #require(thread.heyLife.shown?.id))
    #expect(thread.heyLife.shown == nil)
    #expect(thread.rereadsEvery == 2)

    // Another ask's entry is not this wake's, whatever the computer's clock says.
    thread.adopt([try entry(1, at: 3, answer: "Another.")])
    #expect(thread.rereadsEvery == 2)
    // Its own is, on a computer whose clock runs behind; then its steps are followed until its answer.
    thread.adopt([try entry(2, at: -4, wakeStart: 0)])
    #expect(thread.activityID != nil)
    #expect(thread.rereadsEvery == 10)
    thread.adopt([try entry(2, at: -4, wakeStart: 0, answer: "Done.")])
    #expect(thread.rereadsEvery == nil)
}

@MainActor @Test func rereadingTheThreadEndsAndStartsAgainWithTheNextWake() throws {
    let clock = Mutex(t0)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { clock.withLock { $0 } })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    clock.withLock { $0 = t0.addingTimeInterval(301) }
    #expect(thread.rereadsEvery == nil)
    thread.noteSpokenWake(start: t0.addingTimeInterval(310), end: t0.addingTimeInterval(311))
    // An older wake's end says nothing of the newer one.
    thread.endSpokenWake(.wakeRefused, wakeStart: t0)
    #expect(thread.rereadsEvery == 2)
    thread.startOver()
    #expect(thread.rereadsEvery == nil)

    // A step that never moved on is not followed for ever.
    thread.adopt([try entry(1, at: 300, step: ("Searching", "the web"))])
    #expect(thread.rereadsEvery == 10)
    clock.withLock { $0 = t0.addingTimeInterval(5000) }
    #expect(thread.rereadsEvery == nil)
}

@MainActor @Test func aRestoredWakeWhoseEntryIsCachedSettlesAtOnce() throws {
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0.addingTimeInterval(40) })
    thread.adopt([try entry(4, at: 20, wakeStart: 0, answer: "Done.")])
    // A cold "On it." tap restores the wake after its entry already landed.
    thread.noteSpokenWake(start: t0, end: t0)
    #expect(thread.heyLifeBeforeEntry == nil)
    #expect(thread.heyLife.shown?.phase == .answered(entry: 4, firstLine: "Done."))
}

@MainActor @Test func aNewEntryWithNoWakeStartWhileAnAskWaitsIsTracedWithIdsOnly() throws {
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0 })
    var traced: [[String: String]] = []
    thread.traceHeyLife = { traced.append($0) }
    thread.adopt([try entry(1, at: -60)])
    #expect(traced.isEmpty)
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    // An old entry seen again is not traced; a new one with no wake start is, and the wake's own entry is not.
    thread.adopt([try entry(1, at: -60), try entry(2, at: 5)])
    #expect(traced == [["entry": "2", "sinceWakeS": "5.0"]])
    thread.adopt([try entry(3, at: 6, wakeStart: 0)])
    #expect(traced.count == 1)
}

// One line a wake (`hey_life.ended`), whatever way it ends: counted wakes and counted ends must match.
@Test func everyWakeEndsOnceHoweverItEnds() throws {
    var asks = SpokenAsks()
    func whys() -> [String] { asks.endings.map(\.why) }
    // Answered, then a follow-up answered too: one end. The wake posted again adds none.
    asks.heard(wake(0), joinGap: 15)
    asks.received([try entry(1, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2)])
    #expect(whys().isEmpty)
    asks.received([try entry(1, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "Done.")])
    asks.received([try entry(2, at: 8, wakeStart: 0, speechStart: 5, speechEnd: 7, answer: "Done too.")])
    asks.heard(wake(0.2), joinGap: 15)
    #expect(whys() == ["answered"])
    // A wake that joins an open ask ends there, and that ask still ends as itself.
    asks.heard(wake(100), joinGap: 15)
    asks.heard(wake(105), joinGap: 15)
    #expect(asks.endings.last?.wake == wake(105))
    asks.received([
        try entry(3, at: 110, wakeStart: 100, speechStart: 100, speechEnd: 108, error: "That didn't sound like you.")
    ])
    #expect(whys() == ["answered", "joined", "entry_ended"])
    // Cancelled, and held by his dictation.
    asks.heard(wake(200), joinGap: 15)
    asks.cancel(ask: try #require(asks.shown?.id))
    asks.heard(wake(300), joinGap: 15)
    asks.speechEnded(wakeStart: t0.addingTimeInterval(300), at: t0.addingTimeInterval(303))
    asks.dismiss(ask: try #require(asks.shown?.id), why: "held")
    // No news, and the entry that comes after all changes nothing.
    asks.heard(wake(400), joinGap: 15)
    asks.advance(to: t0.addingTimeInterval(1000))
    asks.received([try entry(4, at: 1001, wakeStart: 400, answer: "Late.")])
    #expect(whys().suffix(3) == ["cancelled", "held", "noNews"])
    // A delay is no end, until its ask is dropped for newer ones; those still open end with the pairing.
    asks.heard(wake(2000), joinGap: 15)
    asks.ended(.offline)
    #expect(whys().count == 6)
    for at in 1...8 { asks.heard(wake(2000 + Double(at) * 100), joinGap: 15) }
    #expect(whys().last == "offline")
    asks.startOver()
    #expect(asks.shown == nil)
    #expect(whys().suffix(8) == Array(repeating: "unpaired", count: 8)[...])
    let starts = asks.endings.map(\.wake.start)
    #expect(Set(starts).count == starts.count)
}

@MainActor @Test func theThreadTellsEachWakesEndOnceWithNoWords() throws {
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0 })
    var ends: [HeyLifeWakeEnding] = []
    thread.onWakeEnded = { ends.append($0) }
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    thread.adopt([try entry(4, at: 3, wakeStart: 0, answer: "Done.")])
    thread.adopt([try entry(4, at: 3, wakeStart: 0, answer: "Done.")])
    #expect(ends.map(\.why) == ["answered"])
    let ms = Int64((t0.timeIntervalSince1970 * 1000).rounded())
    #expect(
        ends.first?.fields(at: t0.addingTimeInterval(4.5)) == [
            "start_ms": "\(ms)", "end_ms": "\(ms + 1000)", "sinceWakeS": "3.5", "why": "answered",
        ])
}

// MARK: The wire

@Test func aThreadReadCarriesEachSpokenEntrysWakeStartAndLifesJoinGap() throws {
    let read = try ThreadRead.parsed(
        #"{"askJoinGapMs":15000,"items":[{"kind":"entry","id":4,"at":"2026-10-19T10:02:01.000Z","words":"Hey Life","handed":[],"reactions":[],"refs":[],"wakeStart":"2026-10-19T10:02:00.500Z"},{"kind":"entry","id":5,"at":"2026-10-19T10:03:01.000Z","words":"Typed","handed":[],"reactions":[],"refs":[]}]}"#
    )
    #expect(read.askJoinGapMs == 15000)
    #expect(read.entries.map(\.wakeStart) == [Date(wire: "2026-10-19T10:02:00.500Z"), nil])
}

// MARK: The presentation

@Test func everyStateHasItsWordsGlyphAndAtMostOneAction() {
    typealias Shown = (title: String, subline: String?, glyph: HeyLifePresentation.Glyph, HeyLifePresentation.Action?)
    let shown = { (phase: SpokenAskState.Phase) -> Shown in
        let p = HeyLifePresentation(SpokenAskState(wakes: [wake(0)], phase: phase, joinsUntil: t0))
        return (p.title, p.subline, p.glyph, p.action)
    }
    #expect(shown(.listening) == ("Listening…", nil, .listening, nil))
    #expect(shown(.transcribing) == ("Transcribing…", nil, .transcribing, nil))
    #expect(shown(.answering(entry: 1, step: "Reading mail")) == ("Life is answering", "Reading mail", .answering, nil))
    #expect(
        shown(.answered(entry: 1, firstLine: "Done.")) == (
            "Life answered you", "Done.", .answered, .openAnswer(entry: 1)
        ))
    #expect(
        shown(.entryEnded(entry: 2, line: "Life couldn't finish that.", canContinue: true))
            == ("Life couldn't finish that.", nil, .ended, .continueAsk(entry: 2)))
    #expect(shown(.entryEnded(entry: 2, line: "You stopped this.", canContinue: false)).3 == nil)
    for end in HeyLifeEnd.allCases {
        let ended = shown(.ended(end))
        #expect(ended.glyph == .ended)
        #expect(ended.title.hasSuffix("."), "\(end): a whole sentence")
        #expect(!ended.title.contains("—") && !ended.title.contains(" - "), "\(end): no dashes")
    }
    #expect(shown(.ended(.pendantDropped)).3 == .openPendant)
    #expect(shown(.ended(.transcriptionOff)).3 == .turnOnTranscription)
}

// MARK: Live words

@Test func liveWordsShowOnlyUntilLifesEntryCoversTheirInterval() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(words: "  Book a table ", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    #expect(asks.shown?.words == "Book a table")
    #expect(HeyLifePresentation(try #require(asks.shown)).words == "Book a table")
    // Blank words and another ask's words change nothing.
    asks.heard(words: " ", start: t0, end: t0.addingTimeInterval(2.5), ask: ask)
    asks.heard(words: "Other", start: t0, end: t0.addingTimeInterval(2.5), ask: UUID())
    #expect(asks.shown?.words == "Book a table")
    asks.advance(to: t0.addingTimeInterval(16))
    asks.heard(words: "Book a table for two", start: t0, end: t0.addingTimeInterval(4), ask: ask)
    #expect(asks.shown?.words == "Book a table for two")
    #expect(HeyLifePresentation(try #require(asks.shown)).words == "Book a table for two")
    // Missing coverage cannot clear ranged preview words.
    asks.received([try entry(7, at: 20, wakeStart: 0)])
    #expect(asks.shown?.words == "Book a table for two")
    // Explicit coverage matching [0, 4] settles the preview; a stale preview inside [0, 4] is ignored.
    asks.received([try entry(7, at: 20, wakeStart: 0, speechStart: 0, speechEnd: 4)])
    asks.heard(words: "Book a table for two at eight", start: t0, end: t0.addingTimeInterval(4), ask: ask)
    #expect(asks.shown?.words == "Book a table for two")
    #expect(HeyLifePresentation(try #require(asks.shown)).words == nil)
}

// MARK: His tap on Send & Continuity

@Test func aTappedAskStillHearsFollowingSpeechInsideTheJoinGapWithoutResubmitting() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(words: "Add test oat milk", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(2))
    let bounds = asks.sent(ask: ask, words: "Add test oat milk")
    #expect(bounds?.start == t0 && bounds?.end == t0.addingTimeInterval(2))
    #expect(asks.shown?.isHearing(at: t0.addingTimeInterval(7)) == true)
    #expect(HeyLifePresentation(try #require(asks.shown)).title == "Life is answering")
    // Loud audio 5 s later, still inside Life's join gap, opens a fresh continuation interval without resubmitting.
    asks.heard(level: 0.9, at: t0.addingTimeInterval(7), joinGap: 15)
    #expect(asks.shown?.id == ask)
    #expect(asks.shown?.phase == .listening)
    #expect(asks.shown?.isContinuation == true)
    #expect(asks.shown?.canSend == false)
    #expect(asks.shown?.previewSince == t0.addingTimeInterval(2))
    let retrySent = asks.sent(ask: ask, words: "and bread")
    #expect(retrySent == nil)
    // A new "Hey Life" inside the gap starts a new ask with its own Listening bubble, never the tapped one again.
    asks.heard(wake(9), joinGap: 15)
    let next = try #require(asks.shown)
    #expect(next.id != ask)
    #expect(next.phase == .listening)
    #expect(next.sent == nil)
    #expect(next.isContinuation == nil)
}

@Test func histapSendsTheLiveWordsHeSeesAndEverySurfaceSaysLifeIsAnsweringAtOnce() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    // Nothing to send before any words show.
    #expect(asks.shown?.canSend == false)
    asks.heard(words: "Add test oat milk", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    asks.heard(level: 0.8, at: t0.addingTimeInterval(2), joinGap: 15)
    let before = try #require(asks.shown)
    #expect(before.canSend)
    asks.sent(ask: ask, words: "Add test oat milk")
    let sent = try #require(asks.shown)
    #expect(sent.sent == "Add test oat milk")
    #expect(!sent.canSend)
    #expect(sent.level == nil)
    let shown = HeyLifePresentation(sent)
    #expect(shown.title == "Life is answering")
    #expect(shown.subline == "“Add test oat milk”")
    #expect(shown.glyph == .answering)
    #expect(shown.words == nil)
    // The away-from-thread toast doesn't say "Listening" for words already sent, and the Live Activity moves at once.
    #expect(!sent.isToasted(endToasted: nil))
    #expect(sent.activityStep(after: before, at: t0, now: t0.addingTimeInterval(0.1)) == .update)
    // A stale preview inside the already-tapped interval changes nothing; closing the window keeps "Life is answering".
    asks.heard(words: "Add test oat milk and bread", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    asks.advance(to: t0.addingTimeInterval(20))
    #expect(asks.shown?.sent == "Add test oat milk")
    #expect(HeyLifePresentation(try #require(asks.shown)).title == "Life is answering")
    // A second tap sends nothing more.
    let secondTap = asks.sent(ask: ask, words: "Add test oat milk")
    #expect(secondTap == nil)
    #expect(asks.shown?.sent == "Add test oat milk")
    // Life's entry for the tapped words carries the wake's start and coverage: it moves the ask on like a spoken one.
    asks.received([try entry(9, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "Added.")])
    #expect(asks.shown?.phase == .answered(entry: 9, firstLine: "Added."))
}

@Test func verifiedSendWorksWithoutPreviewWordsOnlyOnMatchingActiveSpeechEnd() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    let end1 = t0.addingTimeInterval(2)
    let end2 = t0.addingTimeInterval(5)
    // No preview words yet: manual tap stays disallowed (`canSend == false`).
    #expect(asks.shown?.canSend == false)
    asks.sent(ask: ask, words: "Hey Life, check my flights")
    #expect(asks.shown?.sent == nil)
    // Verified send still requires an active speech end.
    let beforeSpeechEnd = asks.sentVerified(ask: ask, words: "Hey Life, check my flights", speechEnd: end1)
    #expect(!beforeSpeechEnd)
    asks.speechEnded(wakeStart: t0, at: end1)
    // Blank text or mismatched speech end is refused.
    let blankWords = asks.sentVerified(ask: ask, words: "   ", speechEnd: end1)
    let wrongEnd = asks.sentVerified(ask: ask, words: "Hey Life, check my flights", speechEnd: end2)
    #expect(!blankWords)
    #expect(!wrongEnd)
    // Resuming speech clears end1; a later end2 rejects any stale verdict for end1.
    asks.heard(level: 0.9, at: t0.addingTimeInterval(3), joinGap: 15)
    #expect(asks.shown?.phase == .listening)
    asks.speechEnded(wakeStart: t0, at: end2)
    let staleEnd = asks.sentVerified(ask: ask, words: "Hey Life, check my flights", speechEnd: end1)
    #expect(!staleEnd)
    // Matching active speech end succeeds even with no preview words arrived.
    let sentVerified = asks.sentVerified(ask: ask, words: " Hey Life, check my flights ", speechEnd: end2)
    #expect(sentVerified)
    #expect(asks.shown?.sent == "Hey Life, check my flights")
    #expect(asks.shown?.words == "Hey Life, check my flights")
    #expect(asks.shown?.level == nil)
    // Prior submission blocks any second verified send or manual tap.
    let duplicate = asks.sentVerified(ask: ask, words: "Hey Life, check my flights", speechEnd: end2)
    #expect(!duplicate)
    asks.sent(ask: ask, words: "Other")
    #expect(asks.shown?.sent == "Hey Life, check my flights")
}

// MARK: Continuity milestone tests

@Test func answerDuringSpeechRetainsActiveContinuationAndLiveWords() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(words: "check my flight", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(2))
    let sentFirst = asks.sentVerified(ask: ask, words: "Hey Life, check my flight", speechEnd: t0.addingTimeInterval(2))
    #expect(sentFirst)
    // Follow-up speech starts inside joinsUntil before Entry 1 answers.
    asks.heard(level: 0.85, at: t0.addingTimeInterval(4), joinGap: 15)
    asks.heard(words: "and check the hotel", start: t0.addingTimeInterval(4), end: t0.addingTimeInterval(5.5), ask: ask)
    // Entry 1 answers DURING active speech, covering only [0, 2]: active continuation must stay visible!
    asks.received([try entry(10, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "Flight is at 9am.")])
    #expect(asks.shown?.id == ask)
    #expect(asks.shown?.phase == .listening)
    #expect(asks.shown?.words == "and check the hotel")
    #expect(asks.shown?.isContinuation == true)
    #expect(asks.shown?.canSend == false)
    // Entry 2 settles the continuation [4, 5.5] -> now shows Entry 2's state!
    asks.received([try entry(11, at: 6, wakeStart: 0, speechStart: 4, speechEnd: 5.5, answer: "Hotel confirmed.")])
    #expect(asks.shown?.phase == .answered(entry: 11, firstLine: "Hotel confirmed."))
}

@Test func straddlingPreviewSnapshotDropsCoveredPrefixAndRequestsUncoveredRehear() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    // Single preview straddles [0, 5.5] while user continued speaking.
    asks.heard(level: 0.9, at: t0.addingTimeInterval(5.5), joinGap: 15)
    asks.heard(
        words: "check my flight and check the hotel", start: t0, end: t0.addingTimeInterval(5.5), ask: ask)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(5.5))
    // Entry 1 lands covering only [0, 2]: straddling text is cleared, uncovered tail triggers re-hear.
    asks.received([try entry(10, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "Flight at 9.")])
    #expect(asks.shown?.phase == .transcribing)
    #expect(asks.shown?.words == nil)
    #expect(asks.shown?.isContinuation == true)
    #expect(asks.shown?.previewSince == t0.addingTimeInterval(2))
    #expect(asks.shown?.needsPreviewRehear == true)
    // Stale straddling preview starting before 2.0 is rejected; fresh uncovered preview [2.5, 5.5] is accepted.
    asks.heard(words: "stale straddle", start: t0, end: t0.addingTimeInterval(5.5), ask: ask)
    #expect(asks.shown?.words == nil)
    asks.heard(
        words: "and check the hotel", start: t0.addingTimeInterval(2.5), end: t0.addingTimeInterval(5.5), ask: ask)
    #expect(asks.shown?.words == "and check the hotel")
    #expect(asks.shown?.needsPreviewRehear == nil)
}

@Test func lateFinalInBothOrdersNeverOverwritesNewerEntryOrAppendsDuplicate() throws {
    // Order A: Entry 2 ([4, 6]) lands BEFORE Entry 1 ([0, 2]). Late Entry 1 must not overwrite Entry 2!
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(words: "first and second", start: t0, end: t0.addingTimeInterval(6), ask: ask)
    asks.received([try entry(11, at: 7, wakeStart: 0, speechStart: 4, speechEnd: 6, answer: "Second answer.")])
    asks.received([try entry(10, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "First answer.")])
    #expect(asks.shown?.phase == .answered(entry: 11, firstLine: "Second answer."))
    // Repeated update for Entry 11 replaces in place without regression.
    asks.received([try entry(11, at: 7, wakeStart: 0, speechStart: 4, speechEnd: 6, step: ("Stale", "step"))])
    #expect(asks.shown?.phase == .answered(entry: 11, firstLine: "Second answer."))
}

@Test func twoQuickWakesPreservedSeparatelyAndOlderResultCannotSettleNewerWake() throws {
    // Subcase 1: two wakes joined before any entry -> Entry 1 covering only Wake 0 keeps Wake 1 alive!
    var joined = SpokenAsks()
    joined.heard(wake(0), joinGap: 15)
    joined.heard(wake(5), joinGap: 15)
    #expect(joined.shown?.wakes == [wake(0), wake(5)])
    joined.received([try entry(1, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "Done 1.")])
    #expect(joined.shown?.phase == .listening)
    #expect(joined.shown?.activeStartedAt == t0.addingTimeInterval(5))
    // Entry 2 covering Wake 1 settles it.
    joined.received([try entry(2, at: 8, wakeStart: 5, speechStart: 5, speechEnd: 7, answer: "Done 2.")])
    #expect(joined.shown?.phase == .answered(entry: 2, firstLine: "Done 2."))

    // Subcase 2: Wake 0 already submitted -> Wake 1 starts a brand-new ask that Wake 0's result never touches.
    var separate = SpokenAsks()
    separate.heard(wake(0), joinGap: 15)
    let ask0 = try #require(separate.shown?.id)
    separate.heard(words: "first", start: t0, end: t0.addingTimeInterval(2), ask: ask0)
    separate.sent(ask: ask0, words: "first")
    separate.heard(wake(5), joinGap: 15)
    let ask1 = try #require(separate.shown?.id)
    #expect(ask1 != ask0)
    separate.received([try entry(1, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "Done 1.")])
    #expect(separate.shown?.id == ask1)
    #expect(separate.shown?.phase == .listening)
}

@Test func refusalStopsOfferingContinuedSpeechWhileCancellationAndTimeoutStayScoped() throws {
    // Refusal on root wake stops accepting un-woken continued speech.
    var refused = SpokenAsks()
    refused.heard(wake(0), joinGap: 15)
    refused.received([
        try entry(5, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, error: "That didn't sound like you.")
    ])
    #expect(refused.shown?.phase == .entryEnded(entry: 5, line: "That didn't sound like you.", canContinue: false))
    #expect(refused.shown?.acceptsContinuation == false)
    #expect(refused.shown?.isHearing(at: t0.addingTimeInterval(4)) == false)
    refused.heard(level: 0.9, at: t0.addingTimeInterval(4), joinGap: 15)
    #expect(refused.shown?.phase == .entryEnded(entry: 5, line: "That didn't sound like you.", canContinue: false))

    // Tap with later speech already heard retains the uncovered tail and submits only preview bounds.
    var tapTail = SpokenAsks()
    tapTail.heard(wake(0), joinGap: 15)
    let ask = try #require(tapTail.shown?.id)
    tapTail.heard(words: "add milk", start: t0, end: t0.addingTimeInterval(2), ask: ask)
    tapTail.heard(level: 0.9, at: t0.addingTimeInterval(3.5), joinGap: 15)
    let bounds = tapTail.sent(ask: ask, words: "add milk", localKey: "draft-1")
    #expect(bounds?.end == t0.addingTimeInterval(2))
    #expect(tapTail.shown?.phase == .listening)
    #expect(tapTail.shown?.isContinuation == true)
    #expect(tapTail.shown?.previewSince == t0.addingTimeInterval(2))
    // Cancelling/holding draft-1 does not destroy the active continuation; timeout ends only the uncovered continuation.
    tapTail.sendHeld("Stopped", wakeStart: t0, localKey: "draft-1")
    #expect(tapTail.shown?.phase == .listening)
    tapTail.advance(to: t0.addingTimeInterval(3.5 + 15 + SpokenAskState.noNewsAfter))
    #expect(tapTail.shown?.phase == .ended(.noNews))
}

@Test func threadWireEntryDecodesAndCachesSpeechCoverageWithoutMigration() throws {
    let read = try ThreadRead.parsed(
        #"{"askJoinGapMs":15000,"items":[{"kind":"entry","id":11,"at":"2026-10-19T10:02:06.000Z","words":"and check the hotel","handed":[],"reactions":[],"refs":[],"wakeStart":"2026-10-19T10:02:00.500Z","speechStart":"2026-10-19T10:02:04.000Z","speechEnd":"2026-10-19T10:02:05.500Z"}]}"#
    )
    let decoded = try #require(read.entries.first)
    #expect(decoded.wakeStart == Date(wire: "2026-10-19T10:02:00.500Z"))
    #expect(decoded.speechStart == Date(wire: "2026-10-19T10:02:04.000Z"))
    #expect(decoded.speechEnd == Date(wire: "2026-10-19T10:02:05.500Z"))
    // Local cache round-trip preserves coverage fields.
    let roundTripped = try JSONDecoder().decode(ThreadWireEntry.self, from: JSONEncoder().encode(decoded))
    #expect(roundTripped == decoded)
}

@Test func trailingSilenceInPreviewDoesNotHideAnswerAndSilentRehearClearsWhileRealSpeechStays() throws {
    // 1. Speech ended at t=5, preview audioEnd is t=7 (incl. 2 s trailing silence), host covers [0, 5]:
    // answer shows immediately without triggering a re-hear or hiding the answer for 180 s.
    var trailing = SpokenAsks()
    trailing.heard(wake(0), joinGap: 15)
    let ask1 = try #require(trailing.shown?.id)
    trailing.heard(level: 0.85, at: t0.addingTimeInterval(5), joinGap: 15)
    trailing.heard(words: "check my flight", start: t0, end: t0.addingTimeInterval(7), ask: ask1)
    trailing.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(5))
    trailing.received([try entry(10, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 5, answer: "Flight at 9.")])
    #expect(trailing.shown?.phase == .answered(entry: 10, firstLine: "Flight at 9."))
    #expect(trailing.shown?.needsPreviewRehear == nil)

    // 2. Loud noise at t=6.5 triggers needsPreviewRehear after host covers [0, 5], then silent re-hear returns no speech:
    // rehearFoundNoSpeech clears the pending transcribing tail immediately so the answer is not hidden 180 s.
    var noisy = SpokenAsks()
    noisy.heard(wake(0), joinGap: 15)
    let ask2 = try #require(noisy.shown?.id)
    noisy.heard(level: 0.85, at: t0.addingTimeInterval(6.5), joinGap: 15)
    noisy.heard(words: "check my flight", start: t0, end: t0.addingTimeInterval(7), ask: ask2)
    noisy.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(6.5))
    noisy.received([try entry(11, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 5, answer: "Flight at 9.")])
    #expect(noisy.shown?.phase == .transcribing)
    #expect(noisy.shown?.needsPreviewRehear == true)
    noisy.rehearFoundNoSpeech(ask: ask2, since: t0.addingTimeInterval(5))
    #expect(noisy.shown?.phase == .answered(entry: 11, firstLine: "Flight at 9."))

    // 3. Real speech after t=5: re-hear returns real words and retains the continuation (answer does not clobber it).
    var real = SpokenAsks()
    real.heard(wake(0), joinGap: 15)
    let ask3 = try #require(real.shown?.id)
    real.heard(level: 0.85, at: t0.addingTimeInterval(6.5), joinGap: 15)
    real.heard(words: "check my flight and hotel", start: t0, end: t0.addingTimeInterval(7), ask: ask3)
    real.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(6.5))
    real.received([try entry(12, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 5, answer: "Flight at 9.")])
    #expect(real.shown?.needsPreviewRehear == true)
    real.heard(words: "and hotel", start: t0.addingTimeInterval(5), end: t0.addingTimeInterval(7), ask: ask3)
    #expect(real.shown?.phase == .transcribing)
    #expect(real.shown?.words == "and hotel")
    #expect(real.shown?.needsPreviewRehear == nil)
}

@Test func joinedWakeAdvancesActiveWakeKeyAndPreviewSeedAfterFirstAnswer() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(wake(5), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.received([try entry(1, at: 3, wakeStart: 0, speechStart: 0, speechEnd: 2, answer: "Done 1.")])
    // Active wake key and preview seed advance to wake 5, never staying on wakes.first (t=0) or coverage end (t=2).
    #expect(asks.shown?.activeWakeStart == t0.addingTimeInterval(5))
    #expect(asks.shown?.previewSince == t0.addingTimeInterval(5))
    #expect(asks.shown?.isContinuation == nil)
    // Stale speechEnded for covered wake 0 is ignored; speechEnded for wake 5 works.
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(2))
    #expect(asks.shown?.phase == .listening)
    asks.heard(
        words: "check hotel", start: t0.addingTimeInterval(4.5), end: t0.addingTimeInterval(7), ask: ask)
    let bounds = try #require(asks.sendablePreviewBounds(for: ask))
    #expect(bounds.wakeStart == t0.addingTimeInterval(5))
    #expect(bounds.start == t0.addingTimeInterval(4.5))
    #expect(bounds.end == t0.addingTimeInterval(7))
}

// 22 Dec 2026: Life was already on his request when his tap reached it, the phone still listened, and his × on the
// rest stopped the request.
@MainActor @Test func cancellingTheRestAfterASendNeverCancelsWhatWasSent() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"error","entry":475,"code":"wake_already_asked","text":"Life already has this one."}"#
    }
    let clock = Mutex(t0.addingTimeInterval(1))
    let thread = LifeThread(api: life, cache: nil, now: { clock.withLock { $0 } })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let ask = try #require(thread.heyLife.shown?.id)
    let sentEnd = t0.addingTimeInterval(35)
    for second in stride(from: 2.0, to: 39, by: 1.5) {
        clock.withLock { $0 = t0.addingTimeInterval(second) }
        thread.heardLevel(0.9, at: t0.addingTimeInterval(second))
    }
    thread.heardWords("Hey Life, add oat milk", start: t0, end: sentEnd, ask: ask)
    #expect(thread.sendHeyLifeWords() != nil)
    try await until { life.askedRequests.withLock { $0.count == 1 } }
    // The recording's own entry covers less than he sent: what he sent past it is no rest.
    thread.adopt([try entry(475, at: 30, wakeStart: 0, speechStart: 0, speechEnd: 20)])
    #expect(thread.heyLife.shown?.isContinuation == true)

    clock.withLock { $0 = t0.addingTimeInterval(48) }
    life.asked = { _ in throw MCPError.offline }
    thread.cancelHeyLife(ask: ask)
    try await until { life.askedRequests.withLock { $0.count == 2 } }
    // Kept, and sent again as it was on reconnect.
    clock.withLock { $0 = t0.addingTimeInterval(90) }
    life.asked = { _ in #"{"done":true}"# }
    await thread.sendWaiting(screen: MainSessionScreen())
    let cancels = life.askedRequests.withLock { Array($0.dropFirst()) }
    #expect(cancels.count == 2)
    for cancel in cancels {
        #expect(cancel.stop == true)
        #expect(cancel.wakeStart == MainSessionRequest.instant(t0))
        #expect(cancel.speechStart == MainSessionRequest.instant(sentEnd))
        #expect(cancel.wroteAt == MainSessionRequest.instant(t0.addingTimeInterval(48)))
    }
    // The request still shows, and its answer still lands; the rest opens nothing more.
    #expect(thread.heyLife.shown?.phase == .answering(entry: 475, step: nil))
    thread.heardLevel(0.9, at: t0.addingTimeInterval(49))
    #expect(thread.heyLife.shown?.phase == .answering(entry: 475, step: nil))
    thread.adopt([try entry(475, at: 30, wakeStart: 0, speechStart: 0, speechEnd: 20, answer: "Added.")])
    #expect(thread.heyLife.shown?.phase == .answered(entry: 475, firstLine: "Added."))
    // A new "Hey Life" listens and cancels as a wake of its own.
    let next = t0.addingTimeInterval(95)
    thread.noteSpokenWake(start: next, end: next.addingTimeInterval(1))
    #expect(thread.heyLife.shown?.phase == .listening)
    thread.cancelHeyLife(ask: try #require(thread.heyLife.shown?.id))
    try await until { life.askedRequests.withLock { $0.count == 4 } }
    let whole = try #require(life.askedRequests.withLock { $0.last })
    #expect(whole.wakeStart == MainSessionRequest.instant(next))
    #expect(whole.speechStart == nil)
}

@Test func cancellingNamesTheWholeWakeBeforeAnySendAndOnlyTheRestAfterAHandsFreeOne() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(3), joinGap: 15)
    var before = asks
    let ask = try #require(asks.shown?.id)
    #expect(before.cancel(ask: ask) == [HeyLifeCancel(wakeStart: t0, rest: nil)])
    #expect(before.shown == nil)

    let end = t0.addingTimeInterval(3)
    asks.speechEnded(wakeStart: t0, at: end)
    #expect(
        asks.sentVerified(ask: ask, words: "Hey Life, add milk", speechEnd: end, audioStart: t0, audioEnd: end) == true)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(6), joinGap: 15)
    #expect(asks.cancel(ask: ask) == [HeyLifeCancel(wakeStart: t0, rest: end)])
    // Its words still wait for their entry: shown as sent.
    #expect(asks.shown?.sent == "Hey Life, add milk")
}

// The recording's request shows in the thread before he tapped Send: his × is for the words after it.
@Test func cancellingAfterTheRecordingAskedDropsOnlyTheWordsAfterItOnceItsEntryShows() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(9), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    // Life may have it already, but he can't see that yet.
    var unseen = asks
    #expect(unseen.cancel(ask: ask) == [HeyLifeCancel(wakeStart: t0, rest: nil)])

    asks.received([try entry(5, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 4)])
    #expect(asks.shown?.isContinuation == true)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(11), joinGap: 15)
    #expect(asks.cancel(ask: ask) == [HeyLifeCancel(wakeStart: t0, rest: t0.addingTimeInterval(4))])
    #expect(asks.shown?.phase == .answering(entry: 5, step: nil))

    // An entry that doesn't say where its words end: the rest starts where he was heard again.
    var bare = SpokenAsks()
    bare.heard(wake(0), joinGap: 15)
    bare.received([try entry(5, at: 6, wakeStart: 0)])
    bare.heard(level: 0.9, at: t0.addingTimeInterval(8), joinGap: 15)
    #expect(bare.cancel(ask: ask) == [HeyLifeCancel(wakeStart: t0, rest: t0.addingTimeInterval(8))])
}

@Test func cancellingMultiWakeAskReturnsEveryJoinedWakeAndSpokenCancelReconcilesCleanly() throws {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(wake(4), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    var manual = asks
    #expect(
        manual.cancel(ask: ask)
            == [
                HeyLifeCancel(wakeStart: t0, rest: nil),
                HeyLifeCancel(wakeStart: t0.addingTimeInterval(4), rest: nil),
            ])
    #expect(manual.shown == nil)

    // Live spoken cancel emits reason "spoken_cancelled" only on the primary wake (joined wakes stay invisible
    // tombstones so one ask never creates duplicate visible rows) and clears local active once server entry arrives.
    var spoken = asks
    #expect(
        spoken.spokenCancelled(ask: ask)
            == [
                HeyLifeCancel(wakeStart: t0, rest: nil, reason: "spoken_cancelled"),
                HeyLifeCancel(wakeStart: t0.addingTimeInterval(4), rest: nil, reason: nil),
            ])
    #expect(spoken.shown?.phase == .ended(.spokenCancelled))
    spoken.received([
        try entry(
            12, at: 6, wakeStart: 0, error: HeyLifePresentation.spokenCancelledLine)
    ])
    #expect(
        spoken.shown?.phase
            == .entryEnded(entry: 12, line: HeyLifePresentation.spokenCancelledLine, canContinue: false))
}

@MainActor @Test func wakeDismissedOutcomeClearsPendingWordsWithoutErrorHapticAndPersistsOfflineCancels() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("hey-life-cancel-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)

    // 1) Offline manual cancel persists across relaunch and flushes on reconnect.
    let offline = FakeLife()
    offline.asked = { _ in throw MCPError.offline }
    let first = LifeThread(api: offline, cache: cache, now: { t0.addingTimeInterval(5) })
    first.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    first.noteSpokenWake(start: t0.addingTimeInterval(3), end: t0.addingTimeInterval(4))
    first.cancelHeyLife(ask: try #require(first.heyLife.shown?.id))
    await first.savesWritten()

    let online = FakeLife()
    online.asked = { _ in #"{"done":true}"# }
    let relaunched = LifeThread(api: online, cache: cache, now: { t0.addingTimeInterval(60) })
    await relaunched.sendWaiting(screen: MainSessionScreen())
    let sentCancels = online.askedRequests.withLock { $0 }
    #expect(sentCancels.count == 2)
    #expect(
        sentCancels.allSatisfy { $0.stop == true && $0.wroteAt == MainSessionRequest.instant(t0.addingTimeInterval(5)) }
    )

    // 2) Live verified wake dismissed by server returns wake_dismissed: drops pending words, no error haptic, updates SpokenAsks.
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"error","entry":77,"what":"Hey Life was heard, but you cancelled it.","code":"wake_dismissed"}"#
    }
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(10) })
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    let askID = try #require(thread.heyLife.shown?.id)
    thread.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(3))
    _ = thread.sendHeyLifeWords(
        "Hey Life do something actually skip that", ask: askID, speechEnd: t0.addingTimeInterval(3),
        audioStart: t0, audioEnd: t0.addingTimeInterval(3))
    try await until {
        if case .entryEnded(entry: 77, line: HeyLifePresentation.spokenCancelledLine, canContinue: false) =
            thread.heyLife.shown?.phase
        {
            return true
        }
        return false
    }
    #expect(thread.asksFailed == 0)
    #expect(thread.entries.isEmpty)
}

// The phone app restarted: nothing here remembers a send, but the thread it kept shows the request.
@MainActor @Test func cancellingAfterARelaunchNeverStopsARequestTheKeptThreadShows() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"done":true}"# }
    let thread = LifeThread(api: life, cache: nil, now: { t0.addingTimeInterval(12) })
    thread.adopt([try entry(5, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 4)])
    thread.noteSpokenWake(start: t0, end: t0)
    #expect(thread.heyLife.shown?.phase == .answering(entry: 5, step: nil))
    thread.heardLevel(0.9, at: t0.addingTimeInterval(11))
    thread.cancelHeyLife(ask: try #require(thread.heyLife.shown?.id))
    try await until { life.askedRequests.withLock { $0.count == 1 } }
    let cancel = try #require(life.askedRequests.withLock { $0.first })
    #expect(cancel.stop == true)
    #expect(cancel.wakeStart == MainSessionRequest.instant(t0))
    #expect(cancel.speechStart == MainSessionRequest.instant(t0.addingTimeInterval(4)))
    #expect(thread.heyLife.shown?.phase == .answering(entry: 5, step: nil))
}

// MARK: A request that closed (he turned to something else)

/// He asked up to 3 s and talked to someone else up to 7 s; the request closed at 3 s.
private func closedAsk() throws -> (asks: SpokenAsks, ask: UUID) {
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(7), joinGap: 15)
    asks.heard(words: "call the bank are you coming", start: t0, end: t0.addingTimeInterval(7), ask: ask)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(3), request: "call the bank")
    return (asks, ask)
}

@Test func talkAfterAClosedRequestNeitherReopensItNorFollowsIt() throws {
    var (asks, ask) = try closedAsk()
    #expect(asks.shown?.phase == .transcribing && asks.shown?.words == "call the bank")
    asks.heard(level: 0.9, at: t0.addingTimeInterval(8), joinGap: 15)
    #expect(asks.shown?.phase == .transcribing && asks.shown?.isHearing(at: t0.addingTimeInterval(8)) == false)
    // A preview still on its way holds the other talk too.
    asks.heard(words: "call the bank are you coming to", start: t0, end: t0.addingTimeInterval(8), ask: ask)
    #expect(asks.shown?.words == "call the bank")
    let isSent = asks.sentVerified(
        ask: ask, words: "Hey Life, call the bank", speechEnd: t0.addingTimeInterval(3), audioStart: t0,
        audioEnd: t0.addingTimeInterval(3))
    #expect(isSent)
    #expect(asks.shown?.sent == "Hey Life, call the bank" && asks.shown?.isContinuation == nil)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(9), joinGap: 15)
    #expect(asks.shown?.sent == "Hey Life, call the bank" && asks.shown?.isContinuation == nil)
}

@Test func aClosedRequestsRecordingOrTappedSendShowsItsAnswer() throws {
    var (asks, _) = try closedAsk()
    asks.received([try entry(5, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 3, answer: "Calling.")])
    #expect(asks.shown?.phase == .answered(entry: 5, firstLine: "Calling."))
    var (tapped, ask) = try closedAsk()
    let bounds = tapped.sent(ask: ask, words: "call the bank")
    #expect(bounds?.end == t0.addingTimeInterval(3))
    #expect(tapped.shown?.sent == "call the bank" && tapped.shown?.isContinuation == nil)
}

@Test func aFollowUpSaidBeforeTheListeningTimeRanOutIsKept() throws {
    // No close: the window ran out while he spoke on. The recording's entry covers only the first part.
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(7), joinGap: 15)
    asks.advance(to: t0.addingTimeInterval(23))
    #expect(asks.shown?.phase == .transcribing && asks.shown?.acceptsContinuation == false)
    asks.received([try entry(5, at: 24, wakeStart: 0, speechStart: 0, speechEnd: 3, answer: "Calling.")])
    #expect(asks.shown?.isContinuation == true)
}

@Test func theRestOfAClosedRequestIsStillWaitedFor() throws {
    // Its recording came in two: the first entry covers up to 1 s of a request that closed at 3 s.
    var (asks, _) = try closedAsk()
    asks.received([try entry(5, at: 6, wakeStart: 0, speechStart: 0, speechEnd: 1, answer: "Which bank?")])
    #expect(asks.shown?.isContinuation == true)
}

@Test func aNewHeyLifeAfterACloseOpensItsOwnAskAndOneAfterAQuietStillJoins() throws {
    var (asks, ask) = try closedAsk()
    asks.heard(wake(8), joinGap: 15)
    #expect(asks.asks.count == 2 && asks.shown?.id != ask && asks.shown?.phase == .listening)
    #expect(asks.asks.first?.phase == .transcribing)
    var quiet = SpokenAsks()
    quiet.heard(wake(0), joinGap: 15)
    quiet.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(3))
    quiet.heard(wake(8), joinGap: 15)
    #expect(quiet.asks.count == 1)
}

@Test func aPagesArrivalAfterHisLastWordOpensNoFollowUpOnceSent() throws {
    // His last loud frame ended at 2 s, in a page that came at 3.8 s; the checked audio went to 3 s.
    var asks = SpokenAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(level: 0.9, at: t0.addingTimeInterval(3.8), joinGap: 15)
    asks.speechEnded(wakeStart: t0, at: t0.addingTimeInterval(2))
    let isSent = asks.sentVerified(
        ask: ask, words: "Hey Life, call the bank", speechEnd: t0.addingTimeInterval(2), audioStart: t0,
        audioEnd: t0.addingTimeInterval(3))
    #expect(isSent && asks.shown?.isContinuation == nil)
    #expect(asks.shown?.acceptsContinuation == true)
}

/// The Lock Screen showed "[330 metres tall](https://…" (23 Dec 2026): his computer's own first line has the same cases
/// (`live-activities.test.ts`).
@Test func anAnswersFirstLineIsItsWords() {
    #expect(
        SpokenAsks.firstLine("The tower is [330 metres tall](https://example.com/tower), since **2022**.\n\nMore.")
            == "The tower is 330 metres tall, since 2022.")
    #expect(SpokenAsks.firstLine("## Tomorrow\n\n- Lunch at *noon*") == "Tomorrow")
    #expect(SpokenAsks.firstLine("- Lunch at `noon`\n- Gym") == "Lunch at noon")
    #expect(SpokenAsks.firstLine("- **Thursday**\n  - Lunch at noon\n  - Gym") == "Thursday")
    #expect(SpokenAsks.firstLine("![](https://example.com/a.png)\n\nThat is the tower.") == "That is the tower.")
    #expect(SpokenAsks.firstLine("```\nlet x = 1\n```\n\nThat is the code.") == "That is the code.")
    #expect(SpokenAsks.firstLine("| a | b |\n|---|---|\n| 1 | 2 |") == nil)
    #expect(SpokenAsks.firstLine("Booked for Friday.\nMore.") == "Booked for Friday.")
}
