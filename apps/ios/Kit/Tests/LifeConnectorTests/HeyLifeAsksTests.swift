import Foundation
import Glance
import Synchronization
import Testing
import Wire
@testable import LifeThreadState
@testable import LifeWire

// Replays of "Hey Life" asks with made-up entries: each a sequence of events with its own time.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)

private func wake(_ at: TimeInterval, heard: TimeInterval = 1) -> HeyLifeState.Wake {
    .init(start: t0.addingTimeInterval(at), end: t0.addingTimeInterval(at + heard))
}

/// A thread entry as Life reads it, its times seconds after `t0`.
private func entry(
    _ id: Int, at: TimeInterval, wakeStart: TimeInterval? = nil, answer: String? = nil, error: String? = nil,
    canContinue: Bool = false, step: (String, String)? = nil
) throws -> ThreadWireEntry {
    var json: [String: Any] = [
        "id": id, "at": t0.addingTimeInterval(at).timeIntervalSinceReferenceDate, "words": "Made-up ask",
        "handed": [], "reactions": [], "refs": [],
    ]
    if let wakeStart { json["wakeStart"] = t0.addingTimeInterval(wakeStart).timeIntervalSinceReferenceDate }
    if let answer { json["answer"] = answer }
    if let error { json["error"] = error }
    if canContinue { json["canContinue"] = true }
    if let step { json["progress"] = ["verb": step.0, "what": step.1] }
    return try JSONDecoder.json().decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: json))
}

// MARK: The reducer

@Test func aWakeListensUntilLifesJoinGapClosesThenTranscribesThenEndsWithNoNews() {
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    #expect(asks.shown?.phase == .listening)
    #expect(asks.nextChange == t0.addingTimeInterval(16))
    asks.advance(to: t0.addingTimeInterval(15.9))
    #expect(asks.shown?.phase == .listening)
    asks.advance(to: t0.addingTimeInterval(16))
    #expect(asks.shown?.phase == .transcribing)
    // No news is counted from the join window's close, not from the wake.
    #expect(asks.nextChange == t0.addingTimeInterval(16 + HeyLifeState.noNewsAfter))
    asks.advance(to: t0.addingTimeInterval(15.9 + HeyLifeState.noNewsAfter))
    #expect(asks.shown?.phase == .transcribing)
    asks.advance(to: t0.addingTimeInterval(16 + HeyLifeState.noNewsAfter))
    #expect(asks.shown?.phase == .ended(.noNews))
    #expect(asks.nextChange == nil)
}

@Test func hisSpeechEndingSaysTranscribingAtOnceAndOnlyForItsOwnListeningWake() throws {
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    // Another wake's end changes nothing.
    asks.speechEnded(wakeStart: t0.addingTimeInterval(40))
    #expect(asks.shown?.phase == .listening)
    asks.speechEnded(wakeStart: t0)
    #expect(asks.shown?.phase == .transcribing, "long before the join gap closes at 16 s")
    #expect(asks.nextChange == t0.addingTimeInterval(16 + HeyLifeState.noNewsAfter))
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
    var asks = HeyLifeAsks()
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

@Test func noReArmOnceTheJoinGapClosedOrLifeHasAnEntry() throws {
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.speechEnded(wakeStart: t0)
    // Past the join gap (16 s): his words are a new ask's, never this one's.
    asks.heard(level: 0.9, at: t0.addingTimeInterval(16), joinGap: 15)
    #expect(asks.shown?.phase == .transcribing)
    // With an entry, Life's own continuation path has his words.
    var answered = HeyLifeAsks()
    answered.heard(wake(0), joinGap: 15)
    answered.speechEnded(wakeStart: t0)
    answered.received([try entry(4, at: 6, wakeStart: 0)])
    answered.heard(level: 0.9, at: t0.addingTimeInterval(7), joinGap: 15)
    #expect(answered.shown?.phase == .answering(entry: 4, step: nil))
}

@Test func aLongMonologueWithASlowEntryIsNotNoNews() throws {
    // He keeps talking 60 s after the wake (a second wake extends it), then Life's entry takes 67 s more.
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.heard(wake(14), joinGap: 15)
    asks.heard(wake(28), joinGap: 15)
    asks.advance(to: t0.addingTimeInterval(44 + 67))
    #expect(asks.shown?.phase == .transcribing)
    asks.received([try entry(9, at: 111, wakeStart: 0)])
    #expect(asks.shown?.phase == .answering(entry: 9, step: nil))
}

@Test func anEntryOnlyMovesItsAskForward() throws {
    var asks = HeyLifeAsks()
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
    var asks = HeyLifeAsks()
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
    // The first ask's entry, matched by its second wake, moves the first ask alone; the newest still listens.
    asks.received([try entry(1, at: 30, wakeStart: 10)])
    #expect(asks.asks[0].phase == .answering(entry: 1, step: nil))
    #expect(asks.shown?.id == newest.id)
    #expect(asks.shown?.phase == .listening)
}

@Test func anEntryMovesItsAskThroughAnsweringToAnsweredOrToItsOwnEndedLine() throws {
    var asks = HeyLifeAsks()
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
    var asks = HeyLifeAsks()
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
    clock.withLock { $0 = t0.addingTimeInterval(16 + HeyLifeState.noNewsAfter) }
    thread.noteSpokenWake(start: t0, end: t0.addingTimeInterval(1))
    #expect(thread.heyLife.shown?.phase == .ended(.noNews))
    #expect(thread.heyLifeBeforeEntry == nil)
    thread.startOver()
    #expect(thread.heyLife.shown == nil)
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
    let shown = { (phase: HeyLifeState.Phase) -> Shown in
        let p = HeyLifePresentation(HeyLifeState(wakes: [wake(0)], phase: phase, joinsUntil: t0))
        return (p.title, p.subline, p.glyph, p.action)
    }
    #expect(shown(.listening) == ("Life is listening…", "You can keep talking.", .listening, nil))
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

@Test func liveWordsShowOnlyUntilLifesEntryHasHisRealWords() throws {
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(words: "  Book a table ", ask: ask)
    #expect(asks.shown?.words == "Book a table")
    #expect(HeyLifePresentation(try #require(asks.shown)).words == "Book a table")
    // Blank words and another ask's words change nothing.
    asks.heard(words: " ", ask: ask)
    asks.heard(words: "Other", ask: UUID())
    #expect(asks.shown?.words == "Book a table")
    asks.advance(to: t0.addingTimeInterval(16))
    asks.heard(words: "Book a table for two", ask: ask)
    #expect(asks.shown?.words == "Book a table for two")
    #expect(HeyLifePresentation(try #require(asks.shown)).words == "Book a table for two")
    // Once Life's entry has his words, a late preview is not his ask any more.
    asks.received([try entry(7, at: 20, wakeStart: 0)])
    asks.heard(words: "Book a table for two at eight", ask: ask)
    #expect(asks.shown?.words == "Book a table for two")
    #expect(HeyLifePresentation(try #require(asks.shown)).words == nil)
}

// MARK: His tap on Send (hey-life-send-tap)

@Test func aTappedAskNeverReArmsLoudAudioInsideTheJoinGapLeavesItsPhaseAndEndsNothing() throws {
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    asks.heard(words: "Add test oat milk", ask: ask)
    asks.speechEnded(wakeStart: t0)
    asks.sent(ask: ask, words: "Add test oat milk")
    let tapped = try #require(asks.shown)
    // His tap means the ask is done: loud audio 3 s later, inside Life's join gap, re-arms nothing.
    asks.heard(level: 0.9, at: t0.addingTimeInterval(7), joinGap: 15)
    #expect(asks.shown == tapped)
    #expect(asks.shown?.phase == .transcribing)
    #expect(asks.shown?.isHearing(at: t0.addingTimeInterval(8)) == false, "no live level or words, no second end")
    #expect(HeyLifePresentation(try #require(asks.shown)).title == "Life is answering")
    // A new "Hey Life" inside the gap is a new ask with its own Listening bubble, never the tapped one again.
    asks.heard(wake(9), joinGap: 15)
    let next = try #require(asks.shown)
    #expect(next.id != ask)
    #expect(next.phase == .listening)
    #expect(next.sent == nil)
    #expect(asks.asks.first { $0.id == ask } == tapped)
}

@Test func histapSendsTheLiveWordsHeSeesAndEverySurfaceSaysLifeIsAnsweringAtOnce() throws {
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    let ask = try #require(asks.shown?.id)
    // Nothing to send before any words show.
    #expect(asks.shown?.canSend == false)
    asks.heard(words: "Add test oat milk", ask: ask)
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
    // He keeps talking: the words he sent stay what was sent; the window closing changes nothing he sees.
    asks.heard(words: "Add test oat milk and bread", ask: ask)
    asks.advance(to: t0.addingTimeInterval(20))
    #expect(asks.shown?.sent == "Add test oat milk")
    #expect(HeyLifePresentation(try #require(asks.shown)).title == "Life is answering")
    // A second tap sends nothing more.
    asks.sent(ask: ask, words: "Add test oat milk")
    #expect(asks.shown?.sent == "Add test oat milk")
    // Life's entry for the tapped words carries the wake's start: it moves the ask on like a spoken one.
    asks.received([try entry(9, at: 3, wakeStart: 0, answer: "Added.")])
    #expect(asks.shown?.phase == .answered(entry: 9, firstLine: "Added."))
}

@Test func verifiedSendWorksWithoutPreviewWordsOnlyOnMatchingActiveSpeechEnd() throws {
    var asks = HeyLifeAsks()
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
