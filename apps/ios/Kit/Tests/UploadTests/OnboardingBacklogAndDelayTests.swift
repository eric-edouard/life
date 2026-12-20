@testable import AudioPipeline
import Capture
import CaptureTypes
import Foundation
import Library
import PendantProtocol
@testable import ServerAPI
import SourceStore
import Synchronization
import Testing
import Timeline
@testable import Upload

/// M2c regression suite for:
/// 1. Owner's top priority — never block first use/pendant onboarding on preexisting audio backlog
///    (273/273 batch reads drained with 8 minutes pending on the phone).
/// 2. Repeated delayed spoken requests & 7-minute audio flow / 20-minute-old "Just heard" —
///    explicitly distinguishing phone upload queue, server receipt, transcription delay, thermal cooling,
///    and unavailable helper (never falsely reporting "caught up").
/// 3. Low Power Mode heavy-work conservation vs foreground speech upload recovery.
@Suite struct OnboardingBacklogAndDelayTests {
    private let baseNow = Date(timeIntervalSince1970: 1_760_000_000)

    @Test func soundJourneyStaysHonestOnPreexisting273PageEightMinuteUploadBacklog() {
        // 273/273 batch reads drained onto the phone with 8 minutes (480 s) pending in the phone upload queue:
        // SoundJourney stays honest across draining, stalled, cooling, and helper-away states (never "caughtUp").
        let held8Min = NotOnTheMac(
            pendantPages: 0, pendantDuration: nil, phoneDuration: .seconds(480), isPhoneUnknown: false)
        let draining = SoundJourney(
            held: held8Min, wordless: .init(), isPaired: true, isComputerAway: false, now: baseNow)
        let stalled = SoundJourney(
            held: held8Min, wordless: .init(), isPaired: true, isComputerAway: false, now: baseNow,
            uploadFailed: true)
        let cooling = SoundJourney(
            held: held8Min, wordless: .init(), isPaired: true, isComputerAway: false, now: baseNow,
            cooling: true)
        let helperDown = SoundJourney(
            held: held8Min, wordless: .init(), isPaired: true, isComputerAway: true, now: baseNow)

        #expect(draining.standing == .leavingPhone)
        #expect(stalled.standing == .uploadFailed)
        #expect(cooling.standing == .cooling)
        #expect(helperDown.standing == .computerAway)
        for view in [draining, stalled, cooling, helperDown] {
            #expect(view.standing != .caughtUp)
            #expect(view.holding(.phone) == .some(.seconds(480)))
        }
    }

    @Test func sevenMinuteFlowAndTwentyMinuteOldJustHeardDistinguishPhoneUploadServerReceiptAndTranscription() {
        // Stage 1: 7 minutes (420 s) still sitting on the phone -> leavingPhone, not server transcription.
        let onPhone = SoundJourney(
            held: NotOnTheMac(
                pendantPages: 0, pendantDuration: nil, phoneDuration: .seconds(420), isPhoneUnknown: false),
            wordless: .init(), isPaired: true, isComputerAway: false, now: baseNow)
        #expect(onPhone.standing == .leavingPhone)

        // Stage 2: Phone uploaded all 7 minutes (phoneDuration == 0), server received and queued for transcription.
        let onServer = SoundJourney(
            held: NotOnTheMac(
                pendantPages: 0, pendantDuration: nil, phoneDuration: .zero, isPhoneUnknown: false),
            wordless: .init(queuedSeconds: 420, waitingSince: baseNow - 120),
            isPaired: true, isComputerAway: false, now: baseNow)
        #expect(onServer.standing == .gettingWords)

        // Stage 3: Capture time vs delivery latency — 20-minute-old "Just heard" with speech waiting since 20 min ago.
        let twentyMinutesAgo = baseNow - 20 * 60
        let delayedWords = SoundJourney(
            held: NotOnTheMac(
                pendantPages: 0, pendantDuration: nil, phoneDuration: .zero, isPhoneUnknown: false),
            wordless: .init(queuedSeconds: 420, waitingSince: twentyMinutesAgo),
            isPaired: true, isComputerAway: false, now: baseNow)
        #expect(delayedWords.standing == .wordsLate(since: twentyMinutesAgo))

        // Stage 4: Transcription disabled on host is called out explicitly rather than blamed on the phone.
        let transcriptionOff = SoundJourney(
            held: NotOnTheMac(
                pendantPages: 0, pendantDuration: nil, phoneDuration: .zero, isPhoneUnknown: false),
            wordless: .init(queuedSeconds: 420, blockedBy: .transcriptionOff),
            isPaired: true, isComputerAway: false, now: baseNow)
        #expect(transcriptionOff.standing == .transcriptionOff)
    }

    @Test func foregroundSpeechUploadsWithLowPowerModeBackupConservedAndRecoversAfterHelperOutage() async throws {
        let host = "omi-lpm-recovery-\(UUID().uuidString).test"
        let fixture = try ScannerFixture()
        let life = try await fixture.source.flashLife(deviceID: DeviceKind.omi.deviceID, evidence: "omi-lpm-test")
        let startSec: UInt32 = 1_760_000_000
        for seq in UInt64(0)..<18 {
            let sec = startSec + UInt32(seq / 6)
            let frames = (0..<5).map { _ in Data([0xB8] + [UInt8](repeating: 0x2A, count: 39)) }
            let (records, rejected) = OmiRecord.pack(timestampSeconds: sec, frames: frames)
            #expect(rejected == 0 && records.count == 1)
            let raw = RawPage(
                key: PageKey(deviceID: DeviceKind.omi.deviceID, index: life.base + seq),
                session: 0, deviceTimeMillis: Int64(sec) * 1000, payload: records[0],
                receivedAt: Date(timeIntervalSince1970: Double(sec) + 0.1))
            _ = try await fixture.source.persist(raw)
        }

        let scanner = try TimelineScanner(
            source: fixture.source, derived: fixture.derived, library: fixture.library,
            database: fixture.directory.appending(path: "timeline-lpm.sqlite"),
            deviceID: DeviceKind.omi.deviceID, flushes: false)
        await fixture.worker.run { try await scanner.index($0) }
        for var segment in try fixture.derived.manifest(deviceID: DeviceKind.omi.deviceID).segments {
            segment.windows = [
                StoredWindow(
                    ActivityWindow(
                        interval: segment.interval, activity: .speech, confidence: 0.92, analyzer: "test"))
            ]
            try fixture.derived.write(segment)
            try await scanner.index(segment)
        }

        // Simulate:
        //   1. Thermal pause (`speechAllowed == false`) pauses speech without dropping it.
        //   2. Thermal clears while Low Power Mode conserves heavy backup (`canRunHeavyWork: false`),
        //      and helper is transiently unavailable (503) -> speech stays queued.
        //   3. Helper returns while LPM still conserves heavy backup -> foreground speech uploads & clears!
        let speechPath = "/sources/omi-pendant/speech/\(life.base)"
        RebuildServer.hosts.withLock { $0[host, default: .init()].failures[speechPath] = [503] }

        let speechAllowed = Mutex(false)
        var config = Uploader.Configuration()
        config.retryMillis = 0
        let uploader = try Uploader(
            source: fixture.source, scanner: scanner, client: RebuildServer.client(host),
            directory: fixture.directory.appending(path: "upload-lpm"), flushes: false, rendersAudio: false,
            configuration: config,
            canRunHeavyWork: { false },
            canSendSpeech: { speechAllowed.withLock { $0 } })
        let frontier = Date(timeIntervalSince1970: Double(startSec + 10))

        // Phase 1: Thermal pause -> zero speech PUTs sent, audio remains queued.
        try await uploader.run(savedThrough: frontier, savedPage: life.base + 17)
        #expect(RebuildServer.requests(host, "PUT", "/sources/omi-pendant/speech/").isEmpty)

        // Phase 2: Thermal clears, LPM still on (`canRunHeavyWork: false`), helper returns 503 -> retained.
        speechAllowed.withLock { $0 = true }
        try? await uploader.run(savedThrough: frontier, savedPage: life.base + 17)
        let heldAfterOutage = whatIsNotOnTheMac(
            backlog: Observed(Backlog(pages: 0, estimatedDuration: .zero, savedPage: life.base + 17), at: frontier),
            uploads: try await uploader.status(), now: frontier)
        #expect(heldAfterOutage.phoneDuration > .zero, "transient outage must retain queued speech")

        // Phase 3: Helper returns while LPM still conserves heavy backup (`canRunHeavyWork: false`) -> speech uploads!
        try await uploader.run(savedThrough: frontier, savedPage: life.base + 17)
        let speechPuts = RebuildServer.requests(host, "PUT", "/sources/omi-pendant/speech/")
        #expect(speechPuts.count == 2, "one failed 503 attempt followed by one successful upload")
        let heldAfterRecovery = whatIsNotOnTheMac(
            backlog: Observed(Backlog(pages: 0, estimatedDuration: .zero, savedPage: life.base + 17), at: frontier),
            uploads: try await uploader.status(), now: frontier)
        #expect(heldAfterRecovery.isEmpty, "queued foreground speech clears even with LPM heavy-backup conservation on")
    }
}
