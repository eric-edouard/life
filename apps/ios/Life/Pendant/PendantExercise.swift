import AudioPipeline
import CaptureTypes
import Foundation
import Library
import PendantProtocol
import Timeline

/// No new recording command. Read just the exercise from the pendant's ordinary local recording.
@MainActor struct PendantExercise {
    let source: VoiceExercise
    let sample: PendantVoiceSample
    let start: Date

    static func begin(_ pendant: CaptureStore, sync: SyncStore) async throws -> Self {
        guard let id = pendant.knownPeripheral, let store = pendant.sourceStore, sync.library != nil,
            sync.macDictatingSince == nil
        else { throw Failure.unavailable }
        let source = try await settle(pendant, id: id, kind: CaptureStore.pairedKind)
        let sample = try await PendantVoiceSample.begin(store: store, deviceID: source.kind.deviceID)
        // Let the peripheral finish dropping the Bluetooth link before the first word.
        if case .batches = source.kind.traits.listening { try await Task.sleep(for: .seconds(1)) }
        try Task.checkCancellation()
        guard await pendant.beginExercise(source), !Task.isCancelled,
            source.canSpeak(pendant.status, paired: pendant.knownPeripheral), sync.macDictatingSince == nil
        else { throw Failure.unavailable }
        return Self(source: source, sample: sample, start: .now)
    }

    private static func settle(_ pendant: CaptureStore, id: UUID, kind: DeviceKind) async throws -> VoiceExercise {
        try Task.checkCancellation()
        let requested = Date.now
        await pendant.syncNow()
        for _ in 0..<120 {
            try await Task.sleep(for: .milliseconds(250))
            guard pendant.knownPeripheral == id, CaptureStore.pairedKind == kind else { throw Failure.unavailable }
            if let ready = VoiceExercise(status: pendant.status, paired: id, kind: kind, syncedSince: requested) {
                return ready
            }
            if case .failed = pendant.status.sync, case .resting = pendant.status.connection { break }
        }
        throw Failure.unavailable
    }

    func finish(_ pendant: CaptureStore, sync: SyncStore, end: Date) async throws -> Data {
        guard end > start else { throw Failure.unavailable }
        let range = CaptureInstant(start)..<CaptureInstant(min(start.addingTimeInterval(20), end))
        // Wait for the tail to seal before requesting its pages.
        try await Task.sleep(for: .seconds(2))
        guard source.canSpeak(pendant.status, paired: pendant.knownPeripheral) else { throw Failure.unavailable }
        _ = try await Self.settle(pendant, id: source.peripheral, kind: source.kind)
        guard try await allowed(pendant, sync: sync, range: range),
            let data = try await sample.audio(in: range), !data.isEmpty, data.count <= 1_048_576,
            try await allowed(pendant, sync: sync, range: range)
        else { throw Failure.unavailable }
        return data
    }

    func allowed(_ pendant: CaptureStore, sync: SyncStore, range: Range<CaptureInstant>) async throws -> Bool {
        guard let library = sync.library, try await library.quietRanges(in: range).isEmpty else { return false }
        try Task.checkCancellation()
        return sync.macDictatingSince == nil && pendant.knownPeripheral == source.peripheral
            && CaptureStore.pairedKind == source.kind
    }

    enum Failure: Error { case unavailable }
}
