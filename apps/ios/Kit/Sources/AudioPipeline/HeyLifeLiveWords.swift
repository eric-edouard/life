import Foundation
import PendantProtocol
import Synchronization
import Timeline

/// A "Hey Life" ask's live words: the pendant's frames since its wake, heard about once a second by the paired
/// computer (`POST /dictation/hey-life`, its local Parakeet). The words show only on this phone; the ask itself still
/// comes the normal way. One hearing runs at a time, with one last one once the ask stops listening.
///
/// The stretch it names (`from`..`to`) must hold all its audio, or the computer may hear his dictation to the Mac
/// past its hold: `from` is the earliest of the first page's receipt less its length and the pendant's own clock where
/// that is plausible; `to` is the newest page's receipt. Pages the pendant stamped before the wake are left out.
public final class HeyLifeLiveWords: Sendable {
    /// What one hearing brought: his words so far, held (it may be his dictation to the Mac: try again with more), or
    /// stop (Hey Life or transcription off, no speech service, a refusal: nothing more comes of this ask).
    public enum Heard: Equatable, Sendable {
        case words(String)
        case held
        case stop
    }

    public typealias Hear = @Sendable (_ ogg: Data, _ from: Date, _ to: Date) async -> Heard

    private struct Listened: Sendable {
        let ask: UUID
        let since: Date
        var packets: [Data] = []
        var from: Date?
        var to: Date?
        var isListening = true
        var isStopped = false
        /// Each run's own number: only the newest run may clear `run`.
        var generation = 0
    }

    private let every: Duration
    private let listened = Mutex<Listened?>(nil)
    private let run = Mutex<Task<Void, Never>?>(nil)

    /// `every`: the pace of hearings (the pendant's own pace by default); each takes everything since the wake, so a
    /// slower beat only delays words.
    public init(every: Duration = .seconds(1)) { self.every = every }

    /// Each live pendant page (`StoredAudioPage`), kept only while an ask listens.
    public func observe(packets: [Data], deviceTimeMillis: Int64, receivedAt: Date) {
        guard !packets.isEmpty else { return }
        let seconds = Double(packets.count) * Double(DeviceKind.packetMillis) / 1000
        let stamped =
            deviceTimeMillis > ClockModel.earliestPlausibleMillis
            ? Date(timeIntervalSince1970: Double(deviceTimeMillis) / 1000) : nil
        listened.withLock { listened in
            guard var now = listened, now.isListening, !now.isStopped else { return }
            // A catch-up burst's page from before the wake is not this ask's.
            if let stamped, stamped.addingTimeInterval(seconds) < now.since { return }
            let start = min(receivedAt.addingTimeInterval(-seconds), stamped ?? .distantFuture)
            now.from = min(now.from ?? start, start)
            now.to = max(now.to ?? receivedAt, receivedAt)
            now.packets += packets
            listened = now
        }
    }

    /// Follows the newest ask (`listening`, the ask listening now, nil when none; `since`, its first wake's start):
    /// while it listens its words are heard; once it stops, one last hearing, then nothing. The same ask listening again
    /// (a later wake joined it) keeps what it heard; a newer ask drops the older one's.
    @preconcurrency
    public func follow(
        listening ask: UUID?, since: Date?, hear: @escaping Hear,
        words: @escaping @Sendable (String, UUID) async -> Void
    ) {
        guard let ask, let since else {
            listened.withLock { $0?.isListening = false }
            return
        }
        let start = listened.withLock { listened -> Int? in
            if var same = listened, same.ask == ask {
                let wasListening = same.isListening
                same.isListening = true
                if !wasListening && !same.isStopped { same.generation += 1 }
                listened = same
                return wasListening || same.isStopped ? nil : same.generation
            }
            let generation = (listened?.generation ?? 0) + 1
            listened = Listened(ask: ask, since: since, generation: generation)
            return generation
        }
        guard let start else { return }
        let task = Task { [self] in await self.hear(ask, generation: start, hear: hear, words: words) }
        run.withLock { old in
            old?.cancel()
            old = task
        }
    }

    /// Waits for the run going now, if any (tests).
    func settled() async { await run.withLock { $0 }?.value }

    private func hear(
        _ ask: UUID, generation: Int, hear: Hear, words: @Sendable (String, UUID) async -> Void
    ) async {
        var sent = 0
        while !Task.isCancelled {
            do {
                try await Task.sleep(for: every)
            } catch {
                return
            }
            guard let now = listened.withLock({ $0 }), now.ask == ask, now.generation == generation,
                !Task.isCancelled
            else { return }
            if now.packets.count > sent, let from = now.from, let to = now.to {
                let ogg: Data?
                do {
                    ogg = try DictationRecording.oggOpus(pendantPackets: now.packets)
                } catch {
                    ogg = nil
                }
                if let ogg {
                    sent = now.packets.count
                    switch await hear(ogg, from, to) {
                    case .words(let text):
                        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !text.isEmpty, !Task.isCancelled { await words(text, ask) }
                    case .held: break
                    case .stop:
                        listened.withLock { if $0?.ask == ask { $0?.isStopped = true } }
                        return
                    }
                }
            }
            guard now.isListening else { return }
        }
    }
}
