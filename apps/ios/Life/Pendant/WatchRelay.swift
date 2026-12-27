import Foundation
import Glance
import WatchConnectivity
import Wire

/// Sends the Pendant glance and sanitized Watch snapshot to the Watch, and handles its live commands.
///
/// The application context carries both the latest `RecordingGlance` and `WatchSnapshot` (free, latest wins), sound at
/// most every `soundStep`. The complication's budgeted transfers, which wake the Watch to redraw, go only on a change
/// of recording state, never for newer evidence or sound; with few left they're kept for recording and connection changes.
final class WatchRelay: NSObject {
    /// ponytail: kept back from the daily complication budget for recording and connection changes.
    private static let reserve = 10
    private static let sequenceKey = "watchGlanceSequence"
    private static let snapshotSequenceKey = "watchSnapshotSequence"

    /// Pauses or resumes; says why not, or `nil` once confirmed or waiting for the Pendant. Set by `CaptureStore`.
    var setRecording: ((Bool) async -> String?)?
    /// Answers a non-sensitive card live from the Watch (never queued). Set by `AppDelegate`.
    var answerCard: ((WatchCardAnswer) async -> WatchActionReply)?

    private var sent: RecordingGlance?
    private var sentAt = Date.distantPast
    private var lastSequence: UInt64 =
        (UserDefaults.standard.object(forKey: sequenceKey) as? NSNumber)?.uint64Value ?? 0
    private var lastSnapshotSequence: UInt64 =
        (UserDefaults.standard.object(forKey: snapshotSequenceKey) as? NSNumber)?.uint64Value ?? 0
    private var lastSnapshot: WatchSnapshot?
    private var latestGlanceData: Data?
    private var latestSnapshotData: Data?

    private var cardsReadAt: Date?
    private var waitingCount = 0
    private var cards: [WatchCard] = []
    private var nextEventReadAt: Date?
    private var nextEvent: WatchEvent?
    private var workReadAt: Date?
    private var working: [String] = []

    private let session: WCSession? = PhoneServices.usesWatch && WCSession.isSupported() ? .default : nil

    override init() {
        super.init()
        session?.delegate = self
        session?.activate()
    }

    func send(_ glance: RecordingGlance, now: Date) {
        let change = sent.map(glance.change(from:)) ?? .state
        guard change != .none, change != .sound || now.timeIntervalSince(sentAt) >= RecordingGlance.soundStep
        else { return }
        let nextSequence = max(lastSequence + 1, UInt64(max(0, now.timeIntervalSince1970 * 1000)))
        var stamped = glance
        stamped.sequence = nextSequence
        stamped.sentAt = now
        let data: Data
        do {
            data = try JSONEncoder().encode(stamped)
        } catch {
            return
        }
        lastSequence = nextSequence
        UserDefaults.standard.set(NSNumber(value: nextSequence), forKey: Self.sequenceKey)
        latestGlanceData = data
        let essential = stamped.connected != sent?.connected || stamped.microphone != sent?.microphone
        sent = stamped
        sentAt = now
        pushContext()
        guard let session, isReady(session), change == .state, session.isComplicationEnabled else { return }
        let left = session.remainingComplicationUserInfoTransfers
        guard left > Self.reserve || (left > 0 && essential) else { return }
        session.transferCurrentComplicationUserInfo([WatchMessage.glance: data])
    }

    /// Updates waiting cards on the Watch when meaningfully changed.
    func updateCards(readAt: Date, waitingCount: Int, cards: [WatchCard], now: Date = .now) {
        cardsReadAt = readAt
        self.waitingCount = waitingCount
        self.cards = Array(cards.prefix(WatchSnapshot.maxCards))
        pushSnapshotIfChanged(now: now)
    }

    /// Updates next upcoming calendar event on the Watch when meaningfully changed.
    func updateEvent(readAt: Date, event: WatchEvent?, now: Date = .now) {
        nextEventReadAt = readAt
        nextEvent = event
        pushSnapshotIfChanged(now: now)
    }

    /// Updates active agent work lines on the Watch when meaningfully changed.
    func updateWork(readAt: Date, doing: [String], now: Date = .now) {
        workReadAt = readAt
        working = Array(doing.prefix(WatchSnapshot.maxWorkLines))
        pushSnapshotIfChanged(now: now)
    }

    /// Clears cards/event/work (e.g. when Hidden in Life is revealed) without dropping pendant status.
    func clearContent(now: Date = .now) {
        cardsReadAt = nil
        waitingCount = 0
        cards = []
        nextEventReadAt = nil
        nextEvent = nil
        workReadAt = nil
        working = []
        pushSnapshotIfChanged(now: now)
    }

    /// Unpaired or switched pairings: wipes Watch snapshot via a strictly higher-sequence `cleared = true` snapshot.
    func clear(now: Date = .now) {
        cardsReadAt = nil
        waitingCount = 0
        cards = []
        nextEventReadAt = nil
        nextEvent = nil
        workReadAt = nil
        working = []
        latestGlanceData = nil
        sent = nil
        let seq = nextSnapshotSequence(now: now)
        let wiped = WatchSnapshot.cleared(sequence: seq, sentAt: now)
        let data: Data
        do {
            data = try JSONEncoder().encode(wiped)
        } catch {
            return
        }
        lastSnapshot = wiped
        latestSnapshotData = data
        pushContext()
    }

    private func pushSnapshotIfChanged(now: Date) {
        let candidate = WatchSnapshot(
            sequence: 0,
            sentAt: now,
            cleared: false,
            cardsReadAt: cardsReadAt,
            waitingCount: waitingCount,
            cards: cards,
            nextEventReadAt: nextEventReadAt,
            nextEvent: nextEvent,
            workReadAt: workReadAt,
            working: working
        )
        guard candidate.hasContentChange(from: lastSnapshot) else { return }
        var stamped = candidate
        stamped.sequence = nextSnapshotSequence(now: now)
        let data: Data
        do {
            data = try JSONEncoder().encode(stamped)
        } catch {
            return
        }
        lastSnapshot = stamped
        latestSnapshotData = data
        pushContext()
    }

    private func nextSnapshotSequence(now: Date) -> UInt64 {
        let next = max(lastSnapshotSequence + 1, UInt64(max(1, now.timeIntervalSince1970 * 1000)))
        lastSnapshotSequence = next
        UserDefaults.standard.set(NSNumber(value: next), forKey: Self.snapshotSequenceKey)
        return next
    }

    private func isReady(_ session: WCSession) -> Bool {
        session.activationState == .activated && session.isPaired && session.isWatchAppInstalled
    }

    private func pushContext() {
        guard let session, isReady(session) else { return }
        var context: [String: Any] = [:]
        if let latestGlanceData { context[WatchMessage.glance] = latestGlanceData }
        if let latestSnapshotData { context[WatchMessage.snapshot] = latestSnapshotData }
        guard !context.isEmpty else { return }
        do {
            try session.updateApplicationContext(context)
        } catch {
            return
        }
    }

    private func set(recording: Bool) async -> [String: Any] {
        guard let setRecording else { return [WatchMessage.error: GlanceCopy.lifeIsnTReadyYet] }
        return await setRecording(recording).map { [WatchMessage.error: $0] } ?? [:]
    }

    private func answer(_ data: Data) async -> [String: Any] {
        let request: WatchCardAnswer
        do {
            request = try JSONDecoder.json().decode(WatchCardAnswer.self, from: data)
        } catch {
            return encodeReply(WatchActionReply(ok: false, outcome: "Not done", detail: "Couldn’t read that request."))
        }
        guard let answerCard else {
            return encodeReply(WatchActionReply(ok: false, outcome: "Not ready", detail: GlanceCopy.lifeIsnTReadyYet))
        }
        return encodeReply(await answerCard(request))
    }

    private func encodeReply(_ reply: WatchActionReply) -> [String: Any] {
        let data: Data
        do {
            data = try JSONEncoder().encode(reply)
        } catch {
            return [:]
        }
        return [WatchMessage.actionReply: data]
    }
}

extension WatchRelay: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: (any Error)?
    ) {
        guard state == .activated else { return }
        Task { @MainActor in pushContext() }
    }

    nonisolated func sessionDidBecomeInactive(_ session: WCSession) {}

    /// The Watch moved to another iPhone and back: start again.
    nonisolated func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    /// A live Watch command while the iPhone is reachable: the Watch waits for the answer (never queued).
    nonisolated func session(
        _ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void
    ) {
        // WatchConnectivity lets the reply be sent once, from any thread.
        nonisolated(unsafe) let reply = replyHandler
        if let recording = message[WatchMessage.setRecording] as? Bool {
            Task { @MainActor in reply(await set(recording: recording)) }
        } else if let data = message[WatchMessage.answerCard] as? Data {
            Task { @MainActor in reply(await answer(data)) }
        } else {
            reply([:])
        }
    }
}
