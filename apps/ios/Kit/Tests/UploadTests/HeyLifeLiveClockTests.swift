import AudioPipeline
import Foundation
import PendantProtocol
import Synchronization
import Testing

@testable import Capture

// "Hey Life" pages as the Pendant writes them, from their bytes to the words sent to be verified.

private let liveBase: Int64 = 1_800_000_000_000

private func instant(_ millis: Int64) -> Date { Date(timeIntervalSince1970: Double(liveBase + millis) / 1000) }

/// 1.5 s of audio in a page opened `opened` ms from `liveBase`, its first packet `offset` ms later.
private func livePage(
    _ index: UInt64, opened: Int64, offset: Int64 = 0, uptime: UInt64, boot: UInt64 = 4
) throws -> StoredAudioPage {
    var page = FakePendantTransport.Page(
        index: index, session: Int64(index), timestampMillis: UInt64(liveBase + opened),
        opusPackets: Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 75))
    page.audioOffsetMillis = offset
    page.boot = boot
    page.uptimeMillis = uptime
    let content = try DeviceKind.limitless.decodePage(FakePendantTransport.storageBuffer(page))
    return StoredAudioPage(
        pageIndex: index, openedMillis: liveBase + opened, content: content,
        receivedAt: instant(opened + offset + 1_500))
}

/// The words verified from `pages` after a wake at `wake`, or why none were sent to be verified.
private func verified(_ pages: [StoredAudioPage], wake: Date) async -> (HeyLifeLiveWords.VerifiedWords?, String?) {
    let live = HeyLifeLiveWords(every: .seconds(60))
    let ask = UUID()
    let why = Mutex<String?>(nil)
    live.follow(
        listening: ask, since: wake, hear: { _, _, _, _ in .held },
        words: { _ in
            // Only the verified words count here.
        })
    for page in pages {
        live.observe(
            packets: page.packets, deviceTimeMillis: page.deviceTimeMillis, receivedAt: page.receivedAt,
            pageIndex: page.pageIndex, boot: page.boot, uptimeMillis: page.uptimeMillis)
    }
    let words = await live.verifiedWords(
        ask: ask, within: .seconds(30), onSkip: { reason in why.withLock { $0 = reason } },
        verify: { _, _, _ in "Hey Life, call the bank" })
    return (words, why.withLock { $0 })
}

@Test func aRecordingsFirstPageOpeningASecondBeforeItsAudioIsNoLostSound() async throws {
    // Lifecycle chunks fill the first 1,079 ms of the page; the next page opens where its audio ends.
    let first = try livePage(100, opened: -1_079, offset: 1_079, uptime: 50_000)
    let second = try livePage(101, opened: 1_500, uptime: 52_579)
    #expect(first.deviceTimeMillis == liveBase)
    // The wake is placed on the same instants: the 1.5 s that end with the page the detector heard.
    var gate = HeyLifeWakeGate()
    let wake = try #require(
        gate.candidate(
            score: 1, threshold: 0.5, deviceTimeMillis: first.deviceTimeMillis, packetCount: first.packets.count,
            receivedAt: first.receivedAt))
    gate.accept(wake)
    #expect(wake.start == instant(0) && wake.end == instant(1_500))
    let (words, why) = await verified([first, second], wake: wake.start)
    #expect(why == nil)
    #expect(words?.audioStart == instant(0) && words?.audioEnd == instant(3_000))
    // The page between them lost: refused.
    let later = try livePage(102, opened: 3_000, uptime: 54_079)
    #expect(await verified([first, later], wake: wake.start).1 == "packet_gap_1500ms")
}

/// The page after one stamped 1,079 ms early, at uptime 50,000 of boot 4, whose stamps end at 421.
private struct NextPage: Sendable, CustomTestStringConvertible {
    let testDescription: String
    let index: UInt64
    let opened: Int64
    let uptime: UInt64
    var boot: UInt64 = 4
    let why: String?
}

@Test(arguments: [
    NextPage(
        testDescription: "the clock was set between two pages", index: 101, opened: 1_500, uptime: 51_500, why: nil),
    NextPage(
        testDescription: "a page is missing", index: 102, opened: 3_000, uptime: 53_000, why: "packet_gap_2579ms"),
    NextPage(
        testDescription: "a clock set back hides the missing page", index: 102, opened: 421, uptime: 53_000,
        why: "packet_gap_1500ms"),
    NextPage(
        testDescription: "an index is missing and the stamps jump", index: 102, opened: 1_500, uptime: 51_500,
        why: "packet_gap_1079ms"),
    NextPage(
        testDescription: "nothing was recorded for 11 s", index: 101, opened: 12_500, uptime: 62_500,
        why: "packet_gap_11000ms"),
    NextPage(
        testDescription: "the pendant restarted", index: 101, opened: 421, uptime: 900, boot: 5,
        why: "pendant_restarted"),
])
private func onlyAClockSetBetweenFollowingPagesIsNoLostSound(next: NextPage) async throws {
    let first = try livePage(100, opened: -1_079, uptime: 50_000)
    let second = try livePage(next.index, opened: next.opened, uptime: next.uptime, boot: next.boot)
    let (words, why) = await verified([first, second], wake: instant(-1_079))
    #expect(why == next.why)
    #expect((words != nil) == (next.why == nil))
    // Its instants stay the pendant's stamps, which the wake and the cut are on too.
    if let words { #expect(words.audioStart == instant(-1_079) && words.audioEnd == instant(3_000)) }
}
