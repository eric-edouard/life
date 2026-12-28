@testable import AudioPipeline
import Foundation
import Synchronization
import Testing
import Timeline

private let button = CaptureInstant(millis: 1_800_000_000_000)

private func audioTail() -> PressAudio {
    let audio = PressAudio()
    audio.setQuietGuard(.init(isActiveDictation: { _ in false }, quietRanges: { _ in [] }))
    audio.setEnabled(true)
    return audio
}

private func page(_ audio: PressAudio, from: Int64, count: Int, index: UInt64? = nil, boot: UInt64 = 1) {
    audio.observe(
        packets: Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: count),
        deviceTimeMillis: button.millis + from, receivedAt: button.advanced(by: from + Int64(count * 20)).date,
        pageIndex: index, boot: boot)
}

@Test func pressAudioCutsAtThirtySecondsPreviousPressAndCrossingPacket() {
    let audio = audioTail()
    page(audio, from: -33_000, count: 1651)
    #expect(audio.cut(at: button, previous: nil).count == 1500)
    #expect(audio.cut(at: button, previous: button.advanced(by: -4_000)).count == 200)
    let cut = audio.cut(at: button.advanced(by: 10), previous: nil)
    #expect(cut.last?.endMs == button.millis)
    #expect(cut.first?.startMs == button.millis - 29_980)
    audio.setEnabled(false)
    audio.setEnabled(true)
    #expect(audio.cut(at: button, previous: nil).isEmpty)
}

@Test func pressAudioRejectsUnknownLossAndExcludesQuietAndDictation() {
    let audio = audioTail()
    page(audio, from: -2_020, count: 50)
    page(audio, from: -1_000, count: 50)
    #expect(audio.cut(at: button, previous: nil).isEmpty)
    audio.setQuietGuard(
        .init(
            isActiveDictation: { _ in false },
            quietRanges: { _ in
                [button.advanced(by: -800)..<button.advanced(by: -505)]
            }))
    #expect(audio.cut(at: button, previous: nil).count == 25)
    audio.setQuietGuard(.init(isActiveDictation: { _ in true }, quietRanges: { _ in [] }))
    #expect(audio.cut(at: button, previous: nil).isEmpty)
}

@Test func pressAudioRechecksQuietAfterCutAndFailsClosed() async {
    let audio = audioTail()
    page(audio, from: -1_000, count: 50)
    let checked = Mutex(0)
    let clip = await audio.clip(at: button, previous: button.advanced(by: -1_000)) { _ in
        checked.withLock {
            $0 += 1; return $0 == 2
        }
    }
    #expect(checked.withLock { $0 } == 2)
    #expect(clip == nil)
    let unreadable = await audio.clip(at: button, previous: button.advanced(by: -1_000)) { _ in
        throw CocoaError(.fileReadUnknown)
    }
    #expect(unreadable == nil)
}

@Test func pressAudioWaitsForLateLivePageAndInvalidatesAcrossPause() async throws {
    let audio = audioTail()
    page(audio, from: -2_000, count: 50)
    async let clip = audio.clip(at: button, previous: button.advanced(by: -2_000)) { _ in false }
    try await Task.sleep(for: .milliseconds(50))
    page(audio, from: -1_000, count: 50)
    let result = await clip
    let received = try #require(result)
    #expect(received.to == button.date)
    #expect(received.from == button.advanced(by: -2_000).date)
    audio.setEnabled(false)
    audio.setEnabled(true)
    #expect(!audio.isCurrent(received))
}

@Test func pressAudioKeepsEvidenceOfSilenceAndRejectsMissingPagesAndRestarts() {
    for (index, boot, expected) in [(2, 1, 250), (3, 1, 0), (2, 2, 0)] {
        let audio = audioTail()
        page(audio, from: -66_000, count: 50, index: 1)
        page(audio, from: -5_000, count: 250, index: UInt64(index), boot: UInt64(boot))
        #expect(audio.cut(at: button, previous: nil).count == expected)
    }
    let audio = audioTail()
    page(audio, from: -5_000, count: 250, index: 2)
    #expect(audio.cut(at: button, previous: nil).isEmpty)
    page(audio, from: -6_000, count: 50, index: 0)
    #expect(audio.cut(at: button, previous: nil).isEmpty)
}

@Test func pressAudioRecognizesQuietRemovedBeforeBuffering() {
    let audio = audioTail()
    audio.setQuietGuard(
        .init(
            isActiveDictation: { _ in false },
            quietRanges: { _ in
                [button.advanced(by: -1_000)..<button.advanced(by: -500)]
            }))
    page(audio, from: -1_000, count: 50)
    #expect(audio.cut(at: button, previous: nil).count == 25)
}

@Test func pressBufferDoesNotExtendWakePreRollOrReadmitPartialPages() {
    var wake = SpokenAskLiveAudio()
    for (index, offset) in [(1, -5_000), (2, -2_000), (1, -5_000)] {
        let start = button.millis + Int64(offset)
        let stamp = SpokenAskLiveAudio.PageStamp(pageIndex: UInt64(index), deviceTimeMillis: start)
        let timed = SpokenAskLiveAudio.timedPackets(
            packets: Array(repeating: Data([1]), count: index == 1 ? 150 : 100),
            deviceTimeMillis: start, receivedAt: button.date, pageStamp: stamp, boot: 1, uptimeMillis: nil)
        wake.appendToPreRoll(timed, pageStamp: stamp, isFreshForPreRoll: true)
    }
    #expect(wake.preRoll.count == 200)
    #expect(wake.preRoll.first?.startMs == button.millis - 4_000)
}
