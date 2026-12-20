import AudioPipeline
import Foundation
import Testing

@MainActor @Test func voiceSampleCapsOggEvenWhenTheStopTimerRunsLate() throws {
    let mic = try MicCapture(encoding: .oggOpus, journalURL: nil, capMillis: 20_000)
    try mic.recording.append(Array(repeating: 0.1, count: 21 * 16_000))
    #expect(mic.recording.millis == 20_000)
    let bytes = try mic.recording.finish()
    #expect(bytes.starts(with: Data("OggS".utf8)))
    #expect(bytes.count <= 1_048_576)
}
