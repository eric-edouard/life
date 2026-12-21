import Foundation
import Glance
import LifeNavigation
import Testing
import Wire
@testable import LifeThreadState
@testable import LifeWire

// What every surface of a "Hey Life" ask draws (the thread's bubble, the toast, the Live Activity): the presentation
// per state, where a tap opens, the activity's state and its no-news bound, and the phone's own ends. Made-up asks.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)

private func wake(_ at: TimeInterval, heard: TimeInterval = 1) -> HeyLifeState.Wake {
    .init(start: t0.addingTimeInterval(at), end: t0.addingTimeInterval(at + heard))
}

private func ask(_ phase: HeyLifeState.Phase, level: Double? = nil) -> HeyLifeState {
    HeyLifeState(wakes: [wake(0)], phase: phase, joinsUntil: t0.addingTimeInterval(16), level: level)
}

private func entry(_ id: Int, at: TimeInterval, wakeStart: TimeInterval? = nil) throws -> ThreadWireEntry {
    var json: [String: Any] = [
        "id": id, "at": t0.addingTimeInterval(at).timeIntervalSinceReferenceDate, "words": "Made-up ask",
        "handed": [], "reactions": [], "refs": [],
    ]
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
        .macAsleep: "Your computer is asleep. Life will hear this when it wakes.",
        .uploadFailed: "This phone couldn’t send your words. It will try again.",
        .transcriptionOff: "Transcription is off, so Life can’t hear requests.",
        .wakeRefused: "Hey Life is off on your computer.",
        .noNews: "Life hasn’t heard back from your computer about this.",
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
    let cases: [(HeyLifeState.Phase, String, ScreenLink)] = [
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

@Test func onlyListeningDrawsTheLevelAndSaysHeCanKeepTalking() {
    let listening = HeyLifePresentation(ask(.listening, level: 0.6))
    #expect(listening.level == 0.6)
    #expect(listening.subline == "You can keep talking.")
    for phase: HeyLifeState.Phase in [.transcribing, .answering(entry: 1, step: nil), .ended(.offline)] {
        let shown = HeyLifePresentation(ask(phase, level: 0.6))
        #expect(shown.level == nil)
        #expect(shown.subline != "You can keep talking.")
    }
}

@Test func anEntryLinkIsOnlyAPositiveIdAndOtherScreensStillParse() {
    #expect(ScreenLink("entry/42") == .entry(42))
    #expect(ScreenLink("entry/0") == nil)
    #expect(ScreenLink("entry/x") == nil)
    #expect(ScreenLink("entry/") == nil)
    #expect(ScreenLink("settings/transcription") == .settings("transcription"))
}

// MARK: The Live Activity's state

@Test func theActivitysStateIsTheAskItselfAndRoundTrips() throws {
    for phase: HeyLifeState.Phase in [
        .listening, .transcribing, .answering(entry: 1, step: "Reading mail"), .answered(entry: 1, firstLine: "Done."),
        .entryEnded(entry: 2, line: "You stopped this.", canContinue: false), .ended(.pendantDropped),
    ] {
        let state = ask(phase, level: 0.4)
        let decoded = try JSONDecoder().decode(HeyLifeState.self, from: JSONEncoder().encode(state))
        #expect(decoded == state)
        // A small payload, far under ActivityKit's 4 KB.
        #expect(try JSONEncoder().encode(state).count < 1024)
    }
}

@Test func aStaleActivityWithNoNewsSaysSoAndOneWithNewsOrAnEndStaysAsItIs() {
    // The same bound as the reducer's `noNews`: its join window's close plus `noNewsAfter`.
    let staleAt = t0.addingTimeInterval(16 + HeyLifeState.noNewsAfter)
    #expect(ask(.listening).staleAt == staleAt)
    #expect(ask(.transcribing).staleAt == staleAt)
    #expect(ask(.transcribing).shown(isStale: true).phase == .ended(.noNews))
    #expect(ask(.listening).shown(isStale: false).phase == .listening)
    for phase: HeyLifeState.Phase in [
        .answering(entry: 1, step: nil), .answered(entry: 1, firstLine: nil), .ended(.offline),
        .entryEnded(entry: 1, line: "You stopped this.", canContinue: false),
    ] {
        #expect(ask(phase).staleAt == nil)
        #expect(ask(phase).shown(isStale: true).phase == phase)
    }
}

// MARK: The phone's own signals

@Test func hisVoiceKeepsTheJoinWindowOpenButQuietOrNoiseLaterDoesNot() {
    var asks = HeyLifeAsks()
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

@Test func thePendantStoppingEndsAnAskOnlyWhileItListens() throws {
    var asks = HeyLifeAsks()
    asks.heard(wake(0), joinGap: 15)
    asks.interrupted(.pendantDropped)
    #expect(asks.shown?.phase == .ended(.pendantDropped))

    var later = HeyLifeAsks()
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
    var changes: [HeyLifeState?] = []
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
