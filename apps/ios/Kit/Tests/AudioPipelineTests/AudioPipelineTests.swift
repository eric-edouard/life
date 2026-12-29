import AVFoundation
import Foundation
import PendantProtocol
import SourceStore
import Synchronization
import Testing
import Timeline

@testable import AudioPipeline

private let device = "limitless-pendant"
private let base: Int64 = 1_790_000_000_000

private func temporaryDirectory() -> URL {
    FileManager.default.temporaryDirectory.appending(path: "audio-pipeline-\(UUID().uuidString)")
}

/// Speech-like test signal: a gliding harmonic voice, 3 s on, 1 s off, over faint noise.
private func signal(seconds: Double) -> [Float] {
    var seed: UInt64 = 42
    return (0..<Int(seconds * 16_000)).map { index in
        seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        let noise = Float(seed >> 40) / Float(1 << 24) * 0.01 - 0.005
        let time = Float(index) / 16_000
        guard Int(time) % 4 != 3 else { return noise }
        let pitch = 120 + 30 * sin(time * 0.7)
        let voice = (1...6).reduce(Float(0)) { $0 + sin(2 * .pi * pitch * Float($1) * time) / Float($1) }
        return 0.15 * voice * (0.5 + 0.5 * sin(2 * .pi * 4 * time)) + noise
    }
}

private func encode(_ samples: [Float]) throws -> [Data] {
    let encoder = try OpusPacketEncoder(bitRate: 24_000)
    return try encoder.encode(samples) + encoder.encode(nil)
}

private func decode(_ packets: [Data]) throws -> (samples: [Float], outcomes: [OpusPacketDecoder.Outcome]) {
    let decoder = try OpusPacketDecoder()
    var samples: [Float] = []
    let outcomes = packets.map { decoder.decode($0, into: &samples) }
    return (samples, outcomes)
}

/// A stored page as the Pendant sends it: `StorageBufferMsg` around a `FlashPage` stamped when it opens, with one audio
/// chunk per packet at its offset.
private func page(_ index: UInt64, packets: [Data], offsets: [Int]? = nil) -> RawPage {
    let stamp = base + Int64(index) * Int64(packets.count) * 20
    var buffer = ProtoWriter()
    buffer.varint(2, 7)
    buffer.varint(5, index)
    buffer.message(6) { flash in
        flash.varint(1, UInt64(stamp))
        flash.varint(2, UInt64(stamp - base))
        for (offset, packet) in packets.enumerated() {
            flash.message(3) { chunk in
                chunk.varint(1, UInt64(offsets?[offset] ?? offset * 20))
                chunk.message(2) { $0.bytes(4, packet) }
            }
        }
    }
    return RawPage(
        key: PageKey(deviceID: device, index: index), session: 7, deviceTimeMillis: stamp, payload: buffer.data,
        receivedAt: .now)
}

/// A store holding `seconds` of encoded test signal as pages of 50 packets (1 s), indices from 0.
private func store(seconds: Int, at directory: URL) async throws -> (SourceStore, [Data]) {
    let store = try SourceStore(directory: directory)
    let packets = Array(try encode(signal(seconds: Double(seconds))).prefix(seconds * 50))
    for index in 0..<seconds {
        _ = try await store.persist(page(UInt64(index), packets: Array(packets[index * 50..<(index + 1) * 50])))
    }
    return (store, packets)
}

@Test func opusRoundTripIsExactToThePacket() throws {
    let samples = signal(seconds: 2.5)
    let packets = try encode(samples)
    #expect(packets.count == (samples.count + 104 + 319) / 320)

    let decoded = try decode(packets)
    #expect(decoded.samples.count == packets.count * PendantAudio.samplesPerPacket)
    #expect(decoded.outcomes.allSatisfy { $0 == .decoded })
}

@Test func shortDtxPacketsDecodeAndCorruptPacketsBecomeGaps() throws {
    var packets = try encode(signal(seconds: 1))
    packets[10] = Data([packets[10][0]])  // TOC only: a DTX/concealment packet
    packets[20] = Data([0xFF, 0xFF, 0x12, 0x34])  // code 3 with 63 frames: invalid

    let decoded = try decode(packets)
    #expect(decoded.samples.count == packets.count * PendantAudio.samplesPerPacket)
    #expect(decoded.outcomes[10] == .decoded)
    #expect(decoded.outcomes[20] == .rejected)
    #expect(decoded.outcomes.enumerated().allSatisfy { $0.offset == 20 || $0.element == .decoded })
}

@Test func workerWritesPlaybackFilesWhoseOffsetsMapExactlyToCaptureTime() async throws {
    let directory = temporaryDirectory()
    let (store, packets) = try await store(seconds: 12, at: directory)
    var corrupt = page(12, packets: Array(packets.prefix(50)))
    corrupt.payload = Data([0x30, 0xFF])
    _ = try await store.persist(corrupt)
    let output = DerivedAudioDirectory(url: directory.appending(path: "derived"))
    let worker = DerivedAudioWorker(store: store, output: output, canRunHeavyWork: { true })

    #expect(await worker.run { _ in } == 1)

    let manifest = try output.manifest(deviceID: device)
    let segment = try #require(manifest.segments.only)
    let start = CaptureInstant(millis: base)
    #expect(segment.interval == start..<start.advanced(by: 12_000))
    #expect(segment.pages == 0...11)
    #expect(try output.decodeGaps(deviceID: device) == [DecodeGap(page: 12, packet: nil, reason: .unreadablePage)])

    let file = try AVAudioFile(forReading: output.directory(device).appending(path: segment.file))
    #expect(file.length == 12 * 16_000)
    let analyzers = Set(segment.activity.map(\.analyzer))
    #expect(analyzers.isSuperset(of: [EnergyDetector.analyzer, SoundClassifier.analyzer]))
}

@Test func playbackAnalyzedBeforeSileroIsRebuiltOnce() async throws {
    let directory = temporaryDirectory()
    let (store, _) = try await store(seconds: 12, at: directory)
    let output = DerivedAudioDirectory(url: directory.appending(path: "derived"))
    let worker = DerivedAudioWorker(store: store, output: output, canRunHeavyWork: { true })
    #expect(await worker.run { _ in } == 1)
    #expect(try output.staleAnalysis().isEmpty)

    var old = try #require(output.manifest(deviceID: device).segments.only)
    old.windows = [
        StoredWindow(
            ActivityWindow(interval: old.interval, activity: .speech, confidence: 1, analyzer: "energy-vad 1"))
    ]
    try output.write(old)
    #expect(try output.staleAnalysis().map(\.pages) == [0...11])

    try await worker.requeueStaleAnalysis()
    #expect(!FileManager.default.fileExists(atPath: output.audioURL(device, pages: 0...11).path))
    #expect(await worker.run { _ in } == 1)
    #expect(try output.staleAnalysis().isEmpty)
    let rebuilt = try #require(output.manifest(deviceID: device).segments.only)
    #expect(rebuilt.activity.contains { $0.analyzer == SileroDetector.analyzer })

    // Done once: the next call queues nothing, even if a stale sidecar comes back.
    try output.write(old)
    try await worker.requeueStaleAnalysis()
    #expect(await worker.run { _ in } == 0)
}

@Test func packetsDecodeAtTheirOffsetsWithSilenceWhereNoneWasSent() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    let packets = Array(try encode(signal(seconds: 2)).prefix(100))
    // One page: 1 s of audio, 600 ms the Pendant sent nothing for (DTX), then 1 s more.
    let offsets = (0..<100).map { $0 < 50 ? $0 * 20 : 1_600 + ($0 - 50) * 20 }
    _ = try await store.persist(page(0, packets: packets, offsets: offsets))
    let scan = try await PageScan.scan(store, deviceID: device, indices: 0...0)
    let source = SourceAudio(store: store, deviceID: device, pages: scan.pages, clock: ClockModel(syncs: []))
    let start = CaptureInstant(millis: base)

    let audio = try await source.samples(start..<start.advanced(by: 2_600))

    #expect(source.spans.map(\.interval) == [start..<start.advanced(by: 2_600)])
    #expect(audio.samples.count == 2_600 * 16)
    #expect(audio.samples[16_000..<25_600].allSatisfy { $0 == 0 })
    #expect(audio.samples[25_600...].contains { $0 != 0 })
    #expect(audio.gaps.isEmpty)
}

@Test func omiRecordsDecodeBackToBackFromTheirFirstStamp() async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    let omi = DeviceKind.omi.deviceID
    let packets = Array(try encode(signal(seconds: 1)).prefix(50))
    // Ten records of five frames, all stamped in the same second, as an Omi writes 100 ms of audio each.
    for index in 0..<10 {
        let record = OmiRecord.encode(
            timestampSeconds: UInt32(base / 1000), frames: Array(packets[index * 5..<(index + 1) * 5]))
        _ = try await store.persist(
            RawPage(
                key: PageKey(deviceID: omi, index: UInt64(index)), session: 0, deviceTimeMillis: base,
                payload: record, receivedAt: .now))
    }
    let scan = try await PageScan.scan(store, deviceID: omi, indices: 0...9)
    let source = SourceAudio(store: store, deviceID: omi, pages: scan.pages, clock: ClockModel(syncs: []))
    let start = CaptureInstant(millis: base)

    let audio = try await source.samples(start..<start.advanced(by: 1_000))

    #expect(scan.gaps.isEmpty)
    #expect(source.spans.map(\.interval) == [start..<start.advanced(by: 1_000)])
    #expect(audio.gaps.isEmpty)
    #expect(audio.samples[15_000...].contains { $0 != 0 }, "the last record plays at the end of the second")
}

@Test func preparedAudioIsDeterministicAndExactlyAsLongAsItsTimeMap() async throws {
    let directory = temporaryDirectory()
    let (store, _) = try await store(seconds: 10, at: directory)
    let scan = try await PageScan.scan(store, deviceID: device, indices: 0...9)
    let source = SourceAudio(store: store, deviceID: device, pages: scan.pages, clock: ClockModel(syncs: []))
    let start = CaptureInstant(millis: base)
    let part = try #require(
        TimeMap(segments: [
            start.advanced(by: 500)..<start.advanced(by: 3_210), start.advanced(by: 6_000)..<start.advanced(by: 9_990),
        ]))

    let first = try await PreparedAudio.render(part, from: source, to: directory.appending(path: "a.ogg"))
    let second = try await PreparedAudio.render(part, from: source, to: directory.appending(path: "b.ogg"))

    #expect(first.sha256 == second.sha256)
    #expect(first.durationMillis == part.preparedMillis)
    let file = try AVAudioFile(forReading: first.url)
    #expect(file.length == AVAudioFramePosition(part.preparedMillis * 48))
}

@Test func preparedAudioRemuxesPacketAlignedSegmentsWithoutReencoding() async throws {
    let directory = temporaryDirectory()
    let (store, _) = try await store(seconds: 10, at: directory)
    let scan = try await PageScan.scan(store, deviceID: device, indices: 0...9)
    let source = SourceAudio(store: store, deviceID: device, pages: scan.pages, clock: ClockModel(syncs: []))
    let start = CaptureInstant(millis: base)
    let aligned = try #require(
        TimeMap(segments: [
            start.advanced(by: 1_000)..<start.advanced(by: 3_000),
            start.advanced(by: 6_000)..<start.advanced(by: 9_000),
        ]))
    // Packet-aligned segments yield raw Opus packets; mid-packet edges return nil and fall back to PCM.
    #expect(try await source.contiguousOpusPackets(aligned.segments[0])?.count == 100)
    #expect(try await source.contiguousOpusPackets(start.advanced(by: 500)..<start.advanced(by: 3_210)) == nil)

    let first = try await PreparedAudio.render(aligned, from: source, to: directory.appending(path: "remux-a.ogg"))
    let second = try await PreparedAudio.render(aligned, from: source, to: directory.appending(path: "remux-b.ogg"))
    #expect(first.sha256 == second.sha256)
    #expect(first.durationMillis == aligned.preparedMillis)
    let file = try AVAudioFile(forReading: first.url)
    #expect(file.length == AVAudioFramePosition(aligned.preparedMillis * 48))
}

@Test func workerFailureNeverMovesAck() async throws {
    let directory = temporaryDirectory()
    let (store, _) = try await store(seconds: 3, at: directory)
    let ackable = try await store.ackableIndex(deviceID: device, startingAt: 0)
    let blocked = directory.appending(path: "not-a-directory")
    try Data().write(to: blocked)
    let worker = DerivedAudioWorker(
        store: store, output: DerivedAudioDirectory(url: blocked), canRunHeavyWork: { true })

    #expect(await worker.run { _ in } == 0)

    #expect(try await store.ackableIndex(deviceID: device, startingAt: 0) == ackable)
    #expect(ackable == 2)
    #expect(try await store.claimJob() == nil)  // backed off, not lost
    #expect(try await store.claimJob(now: .now.addingTimeInterval(120)) != nil)
}

/// Pages whose device id this build doesn't know (a later build's pendant, after going back) are kept as they are: never
/// read as another kind's, their job waits, and they hold up nobody else's.
@Test(arguments: ["omi-future", "third-pendant"])
func pagesOfAnUnknownDeviceAreKeptAndTheirJobWaits(unknown: String) async throws {
    let directory = temporaryDirectory()
    let store = try SourceStore(directory: directory)
    let packets = try encode(signal(seconds: 1))
    // First in the queue, and a payload that a Limitless reading would accept.
    var stored: [Data] = []
    for index in UInt64(0)..<3 {
        var raw = page(index, packets: packets)
        raw.key = PageKey(deviceID: unknown, index: index)
        #expect(try await store.persist(raw) == .stored)
        stored.append(raw.payload)
    }
    _ = try await store.persist(page(0, packets: packets))
    let output = DerivedAudioDirectory(url: directory.appending(path: "derived"))
    let worker = DerivedAudioWorker(store: store, output: output, canRunHeavyWork: { true })

    #expect(await worker.run { _ in /* nothing to hand on */ } == 1, "the known pendant's job ran")
    #expect(await worker.run { _ in /* nothing to hand on */ } == 0)

    #expect(try await store.queuedJobs(deviceID: device).isEmpty)
    #expect(try await store.queuedJobs(deviceID: unknown) == [0...2])
    #expect(try await store.failedJobCount() == 0)
    #expect(try output.manifest(deviceID: unknown).segments.isEmpty)
    #expect(try await store.pages(deviceID: unknown, from: 0, limit: 10).map(\.payload) == stored)
    await #expect(throws: AudioPipelineError.unknownDevice(unknown)) {
        try await PageScan.scan(store, deviceID: unknown, indices: 0...2)
    }
    await #expect(throws: AudioPipelineError.unknownDevice(unknown)) {
        try await PageScan.scan(store, deviceID: unknown, afterSeq: 0)
    }
    #expect(throws: DecodeGap.Reason.unreadablePage) { try opusPackets(stored[0], deviceID: unknown) }
    let job = try #require(try await store.claimJob())
    #expect(job.deviceID == unknown && job.attempts == 1, "no attempt was spent on it")
}

/// 12 s of audio derived by the worker (analysis included), from a capture long past.
private func derivedArchive() async throws
    -> (SourceStore, DerivedAudioWorker, DerivedAudioDirectory, PlaybackSegment)
{
    let directory = temporaryDirectory()
    let (store, _) = try await store(seconds: 12, at: directory)
    let output = DerivedAudioDirectory(url: directory.appending(path: "derived"))
    let worker = DerivedAudioWorker(store: store, output: output, canRunHeavyWork: { true })
    #expect(await worker.run { _ in } == 1)
    return (store, worker, output, try #require(output.manifest(deviceID: device).segments.only))
}

@Test func evictionDeletesOldAudioButKeepsItsSidecarAndAnalysis() async throws {
    let (store, worker, output, old) = try await derivedArchive()
    // Ended three days ago: kept.
    let recent = try output.writePlayback(
        deviceID: device, pages: 100...101, start: CaptureInstant(.now.addingTimeInterval(-3 * 86_400)), millis: 1_000
    ) { Array(repeating: 0, count: $0.count) }
    #expect(!old.activity.isEmpty)

    // Written just now: the grace day keeps even old audio.
    #expect(try await worker.evictPlayback() == 0)
    #expect(try await worker.evictPlayback(now: .now.addingTimeInterval(2 * 86_400)) == 1)

    let segments = try output.manifest(deviceID: device).segments
    let evicted = try #require(segments.first { $0.pages == old.pages })
    #expect(evicted.evicted == true)
    #expect(evicted.activity == old.activity)
    #expect(evicted.interval == old.interval)
    #expect(!FileManager.default.fileExists(atPath: output.audioURL(device, pages: old.pages).path))
    #expect(segments.first { $0.pages == recent.pages }?.evicted == nil)
    #expect(FileManager.default.fileExists(atPath: output.audioURL(device, pages: recent.pages).path))
    // A restored backup rebuilds missing audio, but not evicted audio, and a job never writes it again.
    #expect(try output.missingAudio().isEmpty)
    try await store.requeueJob(deviceID: device, indices: old.pages)
    #expect(await worker.run { _ in } == 1)
    #expect(!FileManager.default.fileExists(atPath: output.audioURL(device, pages: old.pages).path))
}

/// Sidecars written before the pendant's folder moved to its own slot (#5898) name the old one: eviction wrote them back
/// there, threw and ran again at every sync, which kept the phone hot (26 to 29 Dec 2026).
@Test func evictionWorksAfterThePendantsFolderMoved() async throws {
    let (_, worker, output, old) = try await derivedArchive()
    let moved = "\(device)-0a1b2c3d"
    output.migrateDeviceID(from: device, to: moved)

    #expect(try output.manifest(deviceID: moved).segments.map(\.deviceID) == [moved])
    #expect(try await worker.evictPlayback(now: .now.addingTimeInterval(2 * 86_400)) == 1)
    #expect(output.segment(moved, pages: old.pages)?.evicted == true)
    #expect(!FileManager.default.fileExists(atPath: output.audioURL(moved, pages: old.pages).path))
}

@Test func aHotPhoneStillSendsSpeechAndLeavesBackupsForLater() {
    #expect(DerivedAudioWorker.allowsSpeech(at: .serious))
    #expect(!DerivedAudioWorker.allowsSpeech(at: .critical))
    #expect(!DerivedAudioWorker.allowsHeavyWork(at: .serious, isLowPower: false))
    #expect(!DerivedAudioWorker.allowsHeavyWork(at: .nominal, isLowPower: true))
    #expect(DerivedAudioWorker.allowsHeavyWork(at: .fair, isLowPower: false))
}

/// The day's eviction decodes only the sidecars of playback files still on disk and past the grace day: an archive's
/// thousands of evicted sidecars took a sync run 84 s while a "Hey Life" ask waited (21 Dec 2026). Unreadable sidecars
/// stand in for ones that must not be decoded.
@Test func evictionReadsNoSidecarWhoseAudioIsGoneOrStillInItsGraceDay() async throws {
    let (_, worker, output, old) = try await derivedArchive()
    let unreadable = Data("not a sidecar".utf8)
    try unreadable.write(to: output.sidecarURL(device, pages: 500...501))  // evicted long ago: no audio
    try unreadable.write(to: output.sidecarURL(device, pages: 600...601))  // written just now
    try Data().write(to: output.audioURL(device, pages: 600...601))
    let later = Date.now.addingTimeInterval(2 * 86_400)
    // Written an hour before `later`: inside its grace day then.
    try FileManager.default.setAttributes(
        [.modificationDate: later.addingTimeInterval(-3_600)],
        ofItemAtPath: output.audioURL(device, pages: 600...601).path)

    #expect(try await worker.evictPlayback(now: later) == 1)
    #expect(output.segment(device, pages: old.pages)?.evicted == true)
    #expect(FileManager.default.fileExists(atPath: output.audioURL(device, pages: 600...601).path))
}

/// Samples from an array, starting at `start`.
private struct ArrayAudio: CaptureAudio {
    let start: CaptureInstant
    let samples: [Float]

    func pcm(_ interval: Range<CaptureInstant>) async throws -> [Float] {
        let first = Int(start.distance(to: interval.lowerBound)) * PendantAudio.samplesPerMilli
        return Array(samples[first..<first + Int(interval.millis) * PendantAudio.samplesPerMilli])
    }
}

/// The server joins speech fragments into one Ogg by moving their packets (`audio.ts` `joinOggOpus`); its map's
/// `starts` says where each stretch begins (`fixtures/fragments`). Decoded here, each tone burst is where it says.
@Test func aJoinedOggPlaysEachToneWhereTheServersMapSays() throws {
    struct Fixture: Decodable {
        struct Tone: Decodable { var prepared: Double }
        struct Joined: Decodable { var file: String; var seconds: Double }
        var joined: Joined
        var tones: [Tone]
    }
    let fixtures = URL(filePath: #filePath).deletingLastPathComponent().appending(
        path: "../../../../../fixtures/fragments")
    let fixture = try JSONDecoder().decode(
        Fixture.self, from: Data(contentsOf: fixtures.appending(path: "fragments.json")))
    let file = try AVAudioFile(forReading: fixtures.appending(path: fixture.joined.file))
    let rate = file.processingFormat.sampleRate
    #expect(Double(file.length) == fixture.joined.seconds * rate)
    let buffer = try #require(
        AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)))
    try file.read(into: buffer)
    let samples = UnsafeBufferPointer(start: buffer.floatChannelData?[0], count: Int(buffer.frameLength))
    // A burst starts where a loud sample follows 50 ms of quiet.
    var onsets: [Double] = []
    var quiet = 0
    for (index, sample) in samples.enumerated() {
        if abs(sample) <= 0.1 {
            quiet += 1
            continue
        }
        if quiet > Int(rate / 20) { onsets.append(Double(index) / rate * 1000) }
        quiet = 0
    }
    #expect(onsets.count == fixture.tones.count)
    for (onset, tone) in zip(onsets, fixture.tones) {
        #expect(abs(onset - tone.prepared) < 1, "a tone at \(onset) ms, the map says \(tone.prepared)")
    }
}

extension Array {
    fileprivate var only: Element? { count == 1 ? first : nil }
}

/// Synthetic speech, then silence, then faint noise (Fixtures/vad-fixture.wav). The frame probabilities match the
/// Python reference (silero-vad 6.0.0, ONNX) the speech policy was audited with.
@Test func sileroMatchesTheReferenceModel() throws {
    let fixtures = try #require(Bundle.module.url(forResource: "Fixtures", withExtension: nil))
    let file = try AVAudioFile(forReading: fixtures.appending(path: "vad-fixture.wav"))
    let buffer = try #require(
        AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)))
    try file.read(into: buffer)
    let samples = Array(UnsafeBufferPointer(start: buffer.floatChannelData?[0], count: Int(buffer.frameLength)))
    let reference = try JSONDecoder().decode(
        [Float].self, from: Data(contentsOf: fixtures.appending(path: "vad-fixture.json")))

    let detector = try SileroDetector()
    try detector.append(samples)
    #expect(detector.probabilities.count == reference.count)
    let worst = zip(detector.probabilities, reference).map { abs($0 - $1) }.max() ?? 1
    #expect(worst < 0.05)

    let start = CaptureInstant(millis: 0)
    let windows = try detector.windows(start: start, millis: Int64(samples.count / 16))
    #expect(windows.prefix(3).allSatisfy { $0.activity == .speech })
    #expect(windows.suffix(3).allSatisfy { $0.activity == .silence })

    // Leave both recurrent state and an incomplete frame behind before the next file.
    try detector.append(Array(samples.prefix(777)))
    try detector.reset()
    let fresh = try SileroDetector()
    let next = Array(samples.prefix(4096))
    try detector.append(next)
    try fresh.append(next)
    #expect(detector.probabilities == fresh.probabilities)
}

@Test func manifestFollowsSidecarWritesAndRemovals() throws {
    let directory = DerivedAudioDirectory(url: temporaryDirectory())
    let start = CaptureInstant(millis: base)
    let silence = { (range: Range<Int>) in [Float](repeating: 0, count: range.count) }
    let first = try directory.writePlayback(
        deviceID: device, pages: 0...9, start: start, millis: 2_000, samples: silence)
    #expect(try directory.manifest(deviceID: device).segments == [first])
    // Read from memory, then a new sidecar, a rewritten one and a removed one each show on the next read.
    let second = try directory.writePlayback(
        deviceID: device, pages: 10...14, start: start.advanced(by: 3_000), millis: 2_000, samples: silence)
    #expect(try directory.manifest(deviceID: device).segments == [first, second])
    var evicted = second
    evicted.evicted = true
    try directory.write(evicted)
    #expect(try directory.manifest(deviceID: device).segments == [first, evicted])
    try FileManager.default.removeItem(at: directory.sidecarURL(device, pages: first.pages))
    #expect(try directory.manifest(deviceID: device).segments == [evicted])
}

@Test func aRecentWindowReadsOnlyTheClockSyncsFromItsPagesOn() async throws {
    let (store, _) = try await store(seconds: 10, at: temporaryDirectory())
    for index in [0, 4, 8] as [UInt64] {
        try await store.recordClockSync(
            ClockSync(firstPageIndex: index, phoneMillis: base, deviceMillisBeforeSet: nil), deviceID: device)
    }
    #expect(try await ClockModel.load(store, deviceID: device, from: 0).anchors.count == 3)
    let recent = try await ClockModel.load(store, deviceID: device, from: 6)
    #expect(recent.syncs.count == 3 && recent.anchors.map(\.pageIndex) == [4, 8], "the sync before page 6 on")
    // A sync whose first page isn't stored has no anchor: the one before it still times the pages after it.
    try await store.recordClockSync(
        ClockSync(firstPageIndex: 20, phoneMillis: base, deviceMillisBeforeSet: nil), deviceID: device)
    #expect(try await ClockModel.load(store, deviceID: device, from: 30).anchors.map(\.pageIndex) == [8])
}

@Test func aDictationIsEncodedInMemoryAsTheSameOggAsAFileExactlyAsLongAndCappedAtTenMinutes() async throws {
    // 1.23 s of a tone in uneven chunks: a partial last page, and a last packet short of 20 ms.
    let tone = (0..<19_680).map { Float(sin(Double($0) * 0.05)) * 0.3 }
    let recording = try DictationRecording()
    for chunk in stride(from: 0, to: tone.count, by: 1_000) {
        try recording.append(Array(tone[chunk..<min(chunk + 1_000, tone.count)]))
    }
    #expect(recording.millis == 1_230)
    #expect(recording.takeLevel() > 0.1)
    let memory = try recording.finish()

    // The same samples through the file writer give the same bytes.
    let url = FileManager.default.temporaryDirectory.appending(path: "dictation-\(UUID().uuidString).ogg")
    let encoder = try OpusPacketEncoder(bitRate: PreparedAudio.bitRate)
    let writer = try OggOpusWriter(url: url, preSkip: encoder.leadingSamples)
    for chunk in stride(from: 0, to: tone.count, by: 1_000) {
        try writer.append(encoder.encode(Array(tone[chunk..<min(chunk + 1_000, tone.count)])))
    }
    try writer.append(encoder.encode(nil))
    _ = try writer.finish(totalSamples: tone.count)
    #expect(memory == (try Data(contentsOf: url)))
    #expect(try AVAudioFile(forReading: url).length == AVAudioFramePosition(1_230 * 48))

    #expect(DictationRecording.capMillis == 600_000)
    let capMillis: Int64 = 2_000
    let long = try DictationRecording(encoding: .oggOpus, capMillis: capMillis)
    let second = [Float](repeating: 0, count: PendantAudio.sampleRate)
    for _ in 0..<3 { try long.append(second) }
    #expect(long.millis == capMillis)
}

/// A loud syllable followed by a quiet tail within one bar still shows: the bar is the loudness of all of it.
@Test func aDictationsLevelIsEverythingHeardSinceTheLastTake() throws {
    let recording = try DictationRecording()
    try recording.append([Float](repeating: 0.5, count: 320))
    try recording.append([Float](repeating: 0, count: 640))
    #expect(abs(recording.takeLevel() - (0.25 / 3).squareRoot()) < 1e-4)
    #expect(abs(recording.takeLevel() - (0.25 / 3).squareRoot()) < 1e-4, "nothing new: the last level again")
    try recording.append([Float](repeating: 0, count: 320))
    #expect(recording.takeLevel() == 0)
}

@MainActor @Test func aLatePlaybackStopNeverLetsGoOfTheSessionADictationTookAfterIt() throws {
    let applied = Mutex<[AudioSessionOwner.Use?]>([])
    var playbackEnded = 0
    let owner = AudioSessionOwner { use in applied.withLock { $0.append(use) } }
    #expect(!owner.isRecording)
    let playback = try owner.take(.playback) { playbackEnded += 1 }
    #expect(!owner.isRecording)
    let recording = try owner.take(.recording) {}
    #expect(owner.isRecording)
    #expect(playbackEnded == 1, "the newer lease ends the player")
    owner.release(playback)
    #expect(owner.isRecording)
    #expect(applied.withLock { $0 } == [.playback, .recording], "the player's late stop leaves the microphone on")
    owner.release(recording)
    #expect(!owner.isRecording)
    #expect(applied.withLock { $0 } == [.playback, .recording, nil])

    // The app's own let-go of an earlier turn, arriving late, ends nothing; the system taking the session ends the
    // holder and lets it go, once.
    var recordingEnded = 0
    _ = try owner.take(.recording) { recordingEnded += 1 }
    owner.sessionBecameInactive(byApp: true)
    #expect(recordingEnded == 0)
    owner.sessionBecameInactive(byApp: false)
    owner.sessionBecameInactive(byApp: false)
    #expect(recordingEnded == 1 && applied.withLock { Array($0.suffix(2)) } == [.recording, nil])

    // A set-up that fails leaves no holder.
    let failing = AudioSessionOwner { if $0 != nil { throw AudioPipelineError.unsupportedInput } }
    #expect(throws: AudioPipelineError.unsupportedInput) { _ = try failing.take(.recording) {} }
}

@Test func theMicrophoneIsResampledTo16kHzMonoTheSameInPiecesAsWhole() throws {
    // A fake input: 44.1 kHz mono, one second of a tone, as the tap hands it.
    let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1))
    func buffer(_ from: Int, _ count: Int) throws -> AVAudioPCMBuffer {
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)))
        buffer.frameLength = AVAudioFrameCount(count)
        for index in 0..<count { buffer.floatChannelData![0][index] = Float(sin(Double(from + index) * 0.03)) * 0.3 }
        return buffer
    }
    let whole = try Resampler(from: format).samples(of: buffer(0, 44_100))
    let pieces = try Resampler(from: format)
    let pieced = try stride(from: 0, to: 44_100, by: 1_024).flatMap {
        try pieces.samples(of: buffer($0, min(1_024, 44_100 - $0)))
    }
    #expect(abs(whole.count - 16_000) < 64 && abs(pieced.count - whole.count) < 64)
    let shared = min(whole.count, pieced.count) - 64
    #expect(zip(whole.prefix(shared), pieced.prefix(shared)).allSatisfy { abs($0 - $1) < 1e-4 })
}

@MainActor @Test func aBufferThatCantBeTakenEndsTheRecordingAndNothingAfterItIsTaken() async throws {
    let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1))
    let other = try #require(AVAudioFormat(standardFormatWithSampleRate: 22_050, channels: 1))
    func buffer(_ format: AVAudioFormat) throws -> TapBuffer {
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4_800))
        buffer.frameLength = 4_800
        for index in 0..<4_800 { buffer.floatChannelData![0][index] = Float(sin(Double(index) * 0.03)) * 0.3 }
        return TapBuffer(copying: buffer)
    }
    let recording = try DictationRecording()
    let (buffers, sink) = MicCapture.Buffers.makeStream()
    for next in [format, other, format] { sink.yield(try buffer(next)) }
    sink.finish()
    await #expect(throws: AudioPipelineError.unsupportedInput) {
        try await MicCapture.take(buffers, with: Resampler(from: format), into: recording)
    }
    // The converter holds back its filter's delay, so the first buffer alone gives what one fresh resampler gives.
    let first = try Resampler(from: format).samples(of: try #require(buffer(format).pcm(as: format)))
    #expect(recording.millis == Int64(first.count / PendantAudio.samplesPerMilli), "the first buffer only")

    // A queue with no room left ends the stream with an overrun, after what it holds.
    let (full, tap) = MicCapture.Buffers.makeStream(bufferingPolicy: .bufferingOldest(1))
    for _ in 0..<2 { MicCapture.offer(try buffer(format), to: tap) }
    let overrun = try DictationRecording()
    await #expect(throws: AudioPipelineError.microphoneOverrun) {
        try await MicCapture.take(full, with: Resampler(from: format), into: overrun)
    }
    #expect(overrun.millis > 0)
}

/// Regression case `dictation-tap-inherits-main-actor`: 19 Dec 2026: the classic tap's block, written inside
/// `MicCapture.start`, inherited the main actor and the audio thread calling it trapped on every dictation. The block
/// is called here off the main actor, as the engine does.
@Test func theTapBlockRunsOffTheMainActorAsTheAudioThreadCallsIt() async throws {
    let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1))
    let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1_024))
    buffer.frameLength = 1_024
    let (buffers, sink) = MicCapture.Buffers.makeStream()
    let block = MicCapture.tapBlock(into: sink)
    // A nonisolated async test runs on the cooperative pool, off the main actor, like the engine's audio thread.
    block(buffer, AVAudioTime(sampleTime: 0, atRate: 48_000))
    sink.finish()
    var taken = 0
    for try await tap in buffers { taken += 1; #expect(tap.pcm(as: format)?.frameLength == 1_024) }
    #expect(taken == 1)
}

@Test internal func pcmDictationRecordingClampsEncodesTracksLevelAndCapsInMemory() throws {
    let recording: DictationRecording = try DictationRecording(encoding: .pcm16kMono)
    try recording.append([-2.0, -0.5, 0.0, 0.5, 2.0])
    #expect(recording.takeLevel() > 0.5)
    let data: Data = try recording.finish()
    let ints: [Int16] = data.withUnsafeBytes { raw in
        raw.bindMemory(to: Int16.self).map(Int16.init(littleEndian:))
    }
    #expect(ints == [-Int16.max, -16_384, 0, 16_384, Int16.max])

    let capMillis: Int64 = 2_000
    let capped: DictationRecording = try DictationRecording(encoding: .pcm16kMono, capMillis: capMillis)
    let chunk: [Float] = .init(repeating: 0.1, count: PendantAudio.sampleRate)
    for _ in 0..<3 { try capped.append(chunk) }
    #expect(capped.millis == capMillis)
    #expect(try capped.finish().count == Int(capMillis) * PendantAudio.samplesPerMilli * 2)
}

@Test func accumulatedAndIncrementalPreviewsAndJournalLeaveCompleteRecordingIntact() throws {
    let fileManager = FileManager()
    let totalSeconds: Int = 9
    let sampleRate: Int = 16000
    let bytesPerSample: Int = 2
    let minSeconds: Double = 8.9
    let maxSeconds: Double = 9.1
    for encoding in [DictationRecording.Encoding.oggOpus, .pcm16kMono] {
        let journal: URL = fileManager.temporaryDirectory.appending(path: "journal-\(UUID().uuidString).pcm")
        defer { do { try fileManager.removeItem(at: journal) } catch { /* ignore cleanup error */  } }
        let captured = try DictationRecording(encoding: encoding, journalURL: journal)
        let reference = try DictationRecording(encoding: encoding)
        #expect(try captured.previewAudio() == nil)
        let second: [Float] = signal(seconds: 1)
        for _ in 0..<totalSeconds {
            try captured.append(second)
            try reference.append(second)
            _ = try captured.previewAudio()
        }
        let preview: Data = try #require(try captured.previewAudio())
        if encoding == .pcm16kMono {
            #expect(preview.count == totalSeconds * sampleRate * bytesPerSample)
        } else {
            let url: URL = fileManager.temporaryDirectory.appending(path: "preview-\(UUID().uuidString).ogg")
            defer { do { try fileManager.removeItem(at: url) } catch { /* ignore cleanup error */  } }
            try preview.write(to: url)
            let file = try AVAudioFile(forReading: url)
            let seconds: Double = Double(file.length) / file.fileFormat.sampleRate
            #expect(seconds > minSeconds && seconds <= maxSeconds)
        }
        let final: Data = try captured.finish()
        #expect(final == (try reference.finish()))
        let pcm: Data = try Data(contentsOf: journal)
        #expect(pcm.count == totalSeconds * sampleRate * bytesPerSample)
        let reencoded: Data = try DictationRecording.encodeOggOpus(pcm16kMono: pcm)
        #expect(!reencoded.isEmpty)
    }
}

@Test func pendantSampleRequiresNewReceiptsAndBoundedLimitlessTime() async throws {
    let directory = temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = try SourceStore(directory: directory)
    let packets = Array(try encode(signal(seconds: 1)).prefix(50))
    let start = CaptureInstant(millis: base)
    let range = start..<start.advanced(by: 2000)
    _ = try await store.persist(page(0, packets: packets))
    let sample = try await PendantVoiceSample.begin(store: store, deviceID: device)
    #expect(try await sample.audio(in: range) == nil)
    _ = try await store.persist(page(1, packets: packets))
    #expect(try await sample.audio(in: range) == nil)
    try await store.recordClockSync(
        ClockSync(firstPageIndex: 0, phoneMillis: base, deviceMillisBeforeSet: nil), deviceID: device)
    let audio = try await sample.audio(in: range)
    #expect(audio?.starts(with: "OggS".utf8) == true)
    #expect(try await sample.audio(in: start..<start.advanced(by: 1000)) == nil)
    #expect(try await sample.audio(in: start..<start.advanced(by: 20_001)) == nil)
}

@Test func pendantSampleBoundsOmiByWholeSecondsAndRefusesMissingRecords() async throws {
    let directory = temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = try SourceStore(directory: directory)
    let omi = DeviceKind.omi.deviceID
    let frames = Array(try encode(signal(seconds: 1)).prefix(5))
    let start = CaptureInstant(millis: base)
    let sample = try await PendantVoiceSample.begin(store: store, deviceID: omi)
    func persist(_ index: Int, second: Int64) async throws {
        let stamp = base + second * 1000
        let record = OmiRecord.encode(timestampSeconds: UInt32(stamp / 1000), frames: frames)
        _ = try await store.persist(
            RawPage(
                key: PageKey(deviceID: omi, index: UInt64(index)), session: 0, deviceTimeMillis: stamp,
                payload: record, receivedAt: .now))
    }
    try await persist(0, second: -60)
    try await persist(1, second: 0)
    let range = start..<start.advanced(by: 6000)
    #expect(try await sample.audio(in: range) == nil)
    for index in 2..<32 { try await persist(index, second: Int64((index - 2) / 10 + 1)) }
    let audio = try await sample.audio(in: range)
    #expect(audio?.starts(with: "OggS".utf8) == true)
    #expect(try await sample.audio(in: start..<start.advanced(by: 3000)) == nil)
    try await persist(32, second: 4)
    #expect(try await sample.audio(in: range) == audio)
    try await persist(34, second: 4)
    #expect(try await sample.audio(in: range) == nil)
}

@Test func pendantSampleRefusesShortHolesThatPlaybackWouldFill() async throws {
    let directory = temporaryDirectory()
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = try SourceStore(directory: directory)
    let sample = try await PendantVoiceSample.begin(store: store, deviceID: device)
    try await store.recordClockSync(
        ClockSync(firstPageIndex: 0, phoneMillis: base, deviceMillisBeforeSet: nil), deviceID: device)
    let packets = Array(try encode(signal(seconds: 1)).prefix(50))
    let offsets = packets.indices.map { $0 * 20 + ($0 >= 25 ? 200 : 0) }
    _ = try await store.persist(page(0, packets: packets, offsets: offsets))
    let start = CaptureInstant(millis: base)
    #expect(try await sample.audio(in: start..<start.advanced(by: 1200)) == nil)
}

/// Send carries only what the computer doesn't hold, which it can only while a preview and the final are the same
/// bytes until their last page.
@Test func theFinalAndItsPreviewsShareAllButTheLastSeconds() throws {
    let recording = try DictationRecording(encoding: .oggOpus)
    let samples = signal(seconds: 90)
    try recording.append(Array(samples.prefix(89 * 16_000)))
    let preview = try #require(try recording.previewAudio())
    try recording.append(Array(samples.dropFirst(89 * 16_000)))
    let final = try recording.finish()
    let shared = zip(preview, final).prefix { $0 == $1 }.count
    // 24 kbit/s: a second is about 3 kB, a page at most a second.
    #expect(preview.count > 200_000 && preview.count - shared < 4_000)
    #expect(final.count - shared < 8_000)
}

@MainActor @Test func audioSessionInterruptionAfterTakeAsyncNotifiesHolderAndReleasesLease() async throws {
    let owner = AudioSessionOwner { _ in }
    var endedCount = 0
    let lease = try await owner.takeAsync(.recording) { endedCount += 1 }
    #expect(owner.isRecording)
    owner.sessionBecameInactive(byApp: false)
    #expect(endedCount == 1)
    #expect(!owner.isRecording)
    // A subsequent release of the already-interrupted lease is a safe no-op.
    await owner.releaseAsync(lease)
    #expect(!owner.isRecording)
}

@MainActor @Test func audioSessionInterruptionBeforeAssignmentLeavesSessionFreeAfterCleanup() async throws {
    let entered = DispatchSemaphore(value: 0)
    let releaseApply = DispatchSemaphore(value: 0)
    let owner = AudioSessionOwner { use in
        if use == .recording {
            entered.signal()
            releaseApply.wait()
        }
    }
    var endedCount = 0
    var micStarted = false
    let takeTask = Task { @MainActor in
        try await owner.takeAsync(.recording) { endedCount += 1 }
    }
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
        DispatchQueue.global().async {
            entered.wait()
            cont.resume()
        }
    }
    // Interruption arrives while takeAsync is suspended (before `current` or caller's `lease` is assigned).
    owner.sessionBecameInactive(byApp: false)
    #expect(endedCount == 0)
    var closedEarly = false
    let markClosed: @MainActor () -> Void = { closedEarly = true }
    markClosed()
    releaseApply.signal()
    var assignedLease: AudioSessionOwner.Lease? = try await takeTask.value
    #expect(owner.isRecording)
    // Caller's catch/guard sees `closing != nil`, never starts the mic, and releases `assignedLease` after `finish()`.
    if !closedEarly { micStarted = true }
    if let activeLease = assignedLease {
        assignedLease = nil
        await owner.releaseAsync(activeLease)
    }
    #expect(!micStarted)
    #expect(!owner.isRecording)
}

@MainActor @Test func lateReleaseAfterSuspendedTakeAsyncNeverDeactivatesNewerLease() async throws {
    let firstEntered = DispatchSemaphore(value: 0)
    let releaseFirst = DispatchSemaphore(value: 0)
    let applied = Mutex<[AudioSessionOwner.Use?]>([])
    let owner = AudioSessionOwner { use in
        let count = applied.withLock { list -> Int in
            list.append(use)
            return list.count
        }
        if count == 1, use == .conversation {
            firstEntered.signal()
            releaseFirst.wait()
        }
    }

    let firstTask = Task { @MainActor in
        try await owner.takeAsync(.conversation) {}
    }
    await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
        DispatchQueue.global().async {
            firstEntered.wait()
            cont.resume()
        }
    }

    // While first takeAsync is suspended, a newer conversation starts (quick End -> Start).
    let secondTask = Task { @MainActor in
        try await owner.takeAsync(.conversation) {}
    }
    await Task.yield()

    // Release the first takeAsync and immediately release its stale lease.
    releaseFirst.signal()
    let staleLease = try await firstTask.value
    await owner.releaseAsync(staleLease)

    let activeLease = try await secondTask.value
    #expect(owner.isRecording)
    #expect(
        applied.withLock { $0 } == [.conversation, .conversation], "stale release must never deactivate newer lease")

    await owner.releaseAsync(activeLease)
    #expect(!owner.isRecording)
    #expect(applied.withLock { $0 } == [.conversation, .conversation, nil])
}
