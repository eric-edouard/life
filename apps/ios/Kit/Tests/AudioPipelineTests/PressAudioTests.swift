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

private func page(_ audio: PressAudio, from: Int64, count: Int) {
    audio.observe(
        packets: Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: count),
        deviceTimeMillis: button.millis + from, receivedAt: button.advanced(by: from + Int64(count * 20)).date,
        pageIndex: nil)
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

@Test func pressAudioTakesOnlyTheContiguousTailAndExcludesQuietAndDictation() {
    let audio = audioTail()
    page(audio, from: -2_020, count: 50)
    page(audio, from: -1_000, count: 50)
    #expect(audio.cut(at: button, previous: nil).count == 50)
    audio.setQuietGuard(.init(isActiveDictation: { _ in false }, quietRanges: { _ in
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
    let clip = await audio.clip(at: button, previous: nil) { _ in
        checked.withLock { $0 += 1; return $0 == 2 }
    }
    #expect(checked.withLock { $0 } == 2)
    #expect(clip == nil)
    let unreadable = await audio.clip(at: button, previous: nil) { _ in throw CocoaError(.fileReadUnknown) }
    #expect(unreadable == nil)
}

@Test func pressAudioWaitsForLateLivePageAndInvalidatesAcrossPause() async throws {
    let audio = audioTail()
    page(audio, from: -2_000, count: 50)
    async let clip = audio.clip(at: button, previous: nil) { _ in false }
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
