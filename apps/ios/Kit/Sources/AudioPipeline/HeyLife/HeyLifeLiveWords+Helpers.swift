import Foundation
import PendantProtocol
import Synchronization
import Timeline

extension HeyLifeLiveWords {
    func cancelHearing() {
        run.withLock { old in
            old?.cancel()
            old = nil
        }
    }

    func cancelVerification() {
        let active = verification.withLock { current -> ActiveVerification? in
            let old = current
            current = nil
            return old
        }
        active?.cancel()
    }

    func clearVerification(generation: Int) {
        verification.withLock { current in
            if current?.generation == generation { current = nil }
        }
    }

    func isCurrentSpeculative(ask: UUID, generation: Int) -> Bool {
        state.withLock { state in
            guard state.isEnabled, let now = state.listened else { return false }
            return now.ask == ask && !now.isStopped && now.generation == generation
        }
    }

    func isCurrentVerification(ask: UUID, generation: Int) -> Bool {
        state.withLock { state in
            guard state.isEnabled, let now = state.listened else { return false }
            return now.ask == ask && !now.isStopped && !now.isListening && now.generation == generation
        }
    }

    func isQuietFree(for snapshot: VerifySnapshot) -> Bool {
        guard let quiet = quietGuard.withLock({ $0 }) else { return true }
        return !quiet.isActiveDictation(snapshot.lastReceivedAt) && quiet.quietRanges(snapshot.audioSpan).isEmpty
    }

    func hear(
        _ ask: UUID, since: Date, generation: Int, hear: Hear,
        words: @escaping @Sendable (Preview) async -> Void,
        onEmptyRehear: (@Sendable (UUID, Date) async -> Void)?
    ) async {
        var isFirst = true
        while !Task.isCancelled {
            let needsSleep = shouldSleepBeforeHearing(ask: ask, generation: generation, isFirst: isFirst)
            isFirst = false
            if needsSleep {
                do { try await Task.sleep(for: every) } catch { return }
            }
            guard !Task.isCancelled else { return }
            switch nextHearing(ask: ask, generation: generation) {
            case .stop:
                return
            case .wait:
                continue
            case .emptyRehear:
                await onEmptyRehear?(ask, since)
                return
            case .hear(let snapshot):
                if await runOneHearing(
                    snapshot, ask: ask, since: since, generation: generation, hear: hear, words: words,
                    onEmptyRehear: onEmptyRehear)
                {
                    return
                }
                guard shouldContinueHearing(ask: ask, generation: generation) else { return }
            }
        }
    }

    private func shouldSleepBeforeHearing(ask: UUID, generation: Int, isFirst: Bool) -> Bool {
        state.withLock { state in
            guard let now = state.listened, now.ask == ask, now.generation == generation else { return false }
            return !isFirst || now.version == now.lastHeardVersion
        }
    }

    private func nextHearing(ask: UUID, generation: Int) -> NextHearing {
        let quiet = quietGuard.withLock { $0 }
        return state.withLock { state in
            guard var now = state.listened, now.ask == ask, now.generation == generation else { return .stop }
            let packets = SpokenAskLiveAudio.nonQuiet(now.packets, guard: quiet)
            if packets.count != now.packets.count {
                now.quietDrops += SpokenAskLiveAudio.holes(in: now.packets, keeping: packets)
                now.packets = packets
                now.seenPages = Set(packets.compactMap(\.pageStamp))
            }
            if packets.isEmpty {
                if now.isRehearOnce && !now.isListening {
                    now.lastHeardVersion = now.version
                    state.listened = now
                    return .emptyRehear
                }
                state.listened = now
                return now.isListening ? .wait : .stop
            }
            let lastReceivedAt = packets.last?.receivedAt ?? .now
            if quiet?.isActiveDictation(lastReceivedAt) == true {
                state.listened = now
                return now.isListening ? .wait : .stop
            }
            guard now.version > now.lastHeardVersion, let bounds = SpokenAskLiveAudio.bounds(of: packets) else {
                state.listened = now
                return now.isListening ? .wait : .stop
            }
            now.lastHeardVersion = now.version
            now.isHearing = true
            state.listened = now
            return .hear(
                HearingSnapshot(
                    packets: packets.map(\.data), starts: packets.map(\.startMs), from: bounds.from, to: bounds.to,
                    audioStart: bounds.audioStart, audioEnd: bounds.audioEnd,
                    lastReceivedAt: lastReceivedAt, isContinuation: now.isContinuation))
        }
    }

    /// Runs one hearing; returns true when the loop should stop immediately.
    private func runOneHearing(
        _ snapshot: HearingSnapshot, ask: UUID, since: Date, generation: Int, hear: Hear,
        words: @escaping @Sendable (Preview) async -> Void,
        onEmptyRehear: (@Sendable (UUID, Date) async -> Void)?
    ) async -> Bool {
        guard !snapshot.packets.isEmpty, let ogg = SpokenAskLiveAudio.oggOf(snapshot.packets) else {
            let wasEmptyRehear = state.withLock { state -> Bool in
                guard state.listened?.ask == ask, state.listened?.generation == generation else { return false }
                state.listened?.isHearing = false
                return state.listened?.isRehearOnce == true && state.listened?.isListening == false
            }
            if wasEmptyRehear, !Task.isCancelled { await onEmptyRehear?(ask, since) }
            return false
        }
        let heard = await hear(ogg, snapshot.from, snapshot.to, snapshot.isContinuation)
        let isCurrentRehear = state.withLock { state -> Bool in
            guard state.listened?.ask == ask, state.listened?.generation == generation else { return false }
            state.listened?.isHearing = false
            return state.listened?.isRehearOnce == true && state.listened?.isListening == false
        }
        switch heard {
        case .words(let text, let timed):
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                let quiet = quietGuard.withLock { $0 }
                let span = CaptureInstant(snapshot.audioStart)..<CaptureInstant(snapshot.audioEnd)
                let suppressed =
                    quiet.map { $0.isActiveDictation(snapshot.lastReceivedAt) || !$0.quietRanges(span).isEmpty }
                    ?? false
                if !suppressed, !Task.isCancelled,
                    state.withLock({ $0.listened?.ask == ask && $0.listened?.generation == generation })
                {
                    await words(
                        Preview(
                            ask: ask, words: trimmed, timed: timed.map { Self.placed($0, starts: snapshot.starts) },
                            audioStart: snapshot.audioStart, audioEnd: snapshot.audioEnd))
                }
            } else if isCurrentRehear, !Task.isCancelled {
                // Silent re-hear confirmed no speech past the covered interval.
                await onEmptyRehear?(ask, since)
            }
            return false
        case .held:
            return false
        case .stop:
            state.withLock {
                if $0.listened?.ask == ask, $0.listened?.generation == generation { $0.listened?.isStopped = true }
            }
            if isCurrentRehear, !Task.isCancelled { await onEmptyRehear?(ask, since) }
            return true
        }
    }

    private func shouldContinueHearing(ask: UUID, generation: Int) -> Bool {
        state.withLock { state in
            guard let now = state.listened, now.ask == ask, now.generation == generation else { return false }
            return now.isListening || now.version > now.lastHeardVersion
        }
    }

    /// A word placed on the pendant's clock, by the packets (starting at `starts`) its seconds fall in.
    private static func placed(_ word: HeardWord, starts: [Int64]) -> Preview.Word {
        let packetSeconds = SpokenAskLiveAudio.packetSeconds
        func instant(_ seconds: TimeInterval, in packet: Int) -> Date {
            let packet = min(max(packet, 0), starts.count - 1)
            return Date(timeIntervalSince1970: Double(starts[packet]) / 1000 + seconds - Double(packet) * packetSeconds)
        }
        return Preview.Word(
            text: word.text, start: instant(word.start, in: Int((word.start / packetSeconds).rounded(.down))),
            end: instant(word.end, in: Int((word.end / packetSeconds).rounded(.up)) - 1))
    }

    /// The packets from the last gap over `maxLostMillis` before the wake `at` on: audio lost before it holds none of
    /// his request, so a small gap no longer clips "Hey" while a real break or pendant restart still cuts the pre-roll.
    static func contiguousIntoWake(
        _ packets: [SpokenAskLiveAudio.TimedPacket], at: Date
    ) -> [SpokenAskLiveAudio.TimedPacket] {
        let latest = Int64((at.timeIntervalSince1970 * 1000).rounded()) + DeviceKind.packetMillis
        let start = packets.indices.dropFirst().last {
            packets[$0].startMs <= latest
                && SpokenAskLiveAudio.lostMillis(between: packets[$0 - 1], and: packets[$0]) ?? .max > maxLostMillis
        }
        return Array(packets[(start ?? 0)...])
    }
}

struct VerifySkip: Error, Sendable {
    let reason: String
    init(_ reason: String) { self.reason = reason }
}

enum VerifyOutcome: Sendable {
    case verified(String)
    case skipped(String)
}

/// One wait, ended once by whichever comes first (`HeyLifeLiveWords.verifiedWords`).
final class Waiting: Sendable {
    private enum WaitState {
        case pending
        case waiting(CheckedContinuation<VerifyOutcome, Never>)
        case done(VerifyOutcome)
    }

    private let state = Mutex<WaitState>(.pending)

    func start(_ continuation: CheckedContinuation<VerifyOutcome, Never>) {
        let ready: VerifyOutcome? = state.withLock { state in
            switch state {
            case .pending:
                state = .waiting(continuation)
                return nil
            case .done(let outcome):
                return outcome
            case .waiting:
                return nil
            }
        }
        if let ready { continuation.resume(returning: ready) }
    }

    func end(_ outcome: VerifyOutcome) {
        let continuation: CheckedContinuation<VerifyOutcome, Never>? = state.withLock { state in
            switch state {
            case .pending:
                state = .done(outcome)
                return nil
            case .waiting(let continuation):
                state = .done(outcome)
                return continuation
            case .done:
                return nil
            }
        }
        continuation?.resume(returning: outcome)
    }
}
