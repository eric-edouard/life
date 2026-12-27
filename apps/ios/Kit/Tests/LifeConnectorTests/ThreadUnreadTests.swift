@testable import LifeCache
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import Wire

private let noon = Date(timeIntervalSince1970: 1_766_500_000)

private func said(
    _ minute: Double, words: String = "", answer: String? = nil, answeredAfter: Double = 0,
    phase: ThreadEntry.Phase = .answered
) -> ThreadEntry {
    var entry = ThreadEntry(id: UUID(), at: noon + minute * 60, words: words, key: "", phase: phase)
    entry.answer = answer
    entry.answeredAt = answer == nil ? nil : entry.at + answeredAfter * 60
    return entry
}

private func timeline(_ entries: [ThreadEntry], _ requests: [RequestThreadItem] = []) -> ThreadTimeline {
    ThreadTimeline(entries: entries, lateReplies: { _ in [] }, calendar: .current, requests: requests)
}

@Test func unreadStartsAtTheOldestWordsLifeSaidSinceHeRead() throws {
    let read = said(0, answer: "Good morning.")
    let brief = said(10, answer: "Here is your day.")
    let later = said(20, answer: "The parcel came.")
    let thread = timeline([read, brief, later])
    let unread = try #require(thread.unread(after: read.at))
    #expect(unread.first == brief.id)
    #expect(unread.index == 1)
    #expect(unread.count == 2)
    #expect(thread.lifeLastSpokeAt == later.at)
    #expect(thread.unread(after: later.at) == nil)
}

@Test func anAnswerThatCameAfterHeLeftIsUnreadHoweverOldHisAsk() throws {
    let ask = said(0, words: "Which train?", answer: "The 10:04.", answeredAfter: 15)
    #expect(timeline([ask]).unread(after: noon + 5 * 60)?.first == ask.id)
}

@Test func hisOwnWordsAndWhatHasNoAnswerAreNeverUnread() {
    let entries = [
        said(1, words: "Still going", phase: .sending), said(2, words: "Failed", phase: .failed),
        said(3, words: "Reacted to", answer: ""),
    ]
    #expect(timeline(entries).unread(after: noon) == nil)
    #expect(timeline(entries).lifeLastSpokeAt == nil)
}

@Test func onlyAnOpenRequestStandingOnItsOwnCounts() throws {
    func request(_ ref: String, state: String) throws -> RequestThreadItem {
        try #require(
            ThreadRead.parsed(
                #"{"items":[{"kind":"ask","ref":"\#(ref)","at":"2027-01-01T10:00:00.000Z","state":"\#(state)","isOpen":false}]}"#
            ).cards.first)
    }
    let open = try request("dec_open", state: "needs_you")
    let settled = try request("dec_settled", state: "settled")
    #expect(timeline([], [open, settled]).unread(after: noon)?.count == 1)
    var answer = said(0, answer: "I drafted a reply.")
    answer.refs = ["dec_open"]
    #expect(timeline([answer], [open]).unread(after: noon) == nil)
}

@MainActor @Test func whatHeReadIsKeptOnThePhoneAndGoesWithThePairing() async throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    let first = LifeThread(api: FakeLife(), cache: cache)
    first.adopt([try wireEntry(4, words: "", answer: "Good morning.")])
    first.hasRead(through: noon)
    first.hasRead(through: noon - 60)
    await first.savesWritten()
    let resumed = LifeThread(api: FakeLife(), cache: cache)
    resumed.restoreIfNeeded()
    #expect(resumed.readThrough == noon)
    resumed.startOver()
    #expect(resumed.readThrough == nil)
}

@Test func catchingUpReadsFromThereAndNoLongerHoldsTheBottom() {
    var state = ThreadScrollState()
    state.applyJump(.unread(UUID()))
    #expect(state.mode == .reading)
    #expect(!state.anchorsBottomOnSizeChanges)
}
