import Foundation
import Glance
import Observation
import WatchConnectivity
import WidgetKit
import Wire

/// The Watch's side of WatchConnectivity: the Pendant glance and sanitized Watch snapshot the iPhone sends, and live
/// pause/resume and non-sensitive card answers sent back (never queued).
@Observable
final class PhoneLink: NSObject {
    /// A pause or resume on its way to the iPhone, which answers once the Pendant confirmed it or it stopped waiting.
    enum Control: Equatable {
        case idle
        case sending(RecordingGlance.Request)
        case failed(String)
    }

    /// One link for the app and the face buttons' intents, which run in this process too.
    static let shared = PhoneLink()

    private(set) var glance = RecordingGlance.stored()
    private(set) var snapshot: WatchSnapshot?
    private(set) var control = Control.idle

    @ObservationIgnored private var lastAcceptedSnapshot = WatchSnapshot.stored()
    @ObservationIgnored private let session = WCSession.default

    /// `live` false (previews) leaves WatchConnectivity alone.
    private init(live: Bool = true) {
        snapshot = lastAcceptedSnapshot.flatMap { $0.cleared ? nil : $0 }
        super.init()
        guard live else { return }
        session.delegate = self
        session.activate()
    }

    #if DEBUG
        /// Previews: what the iPhone last sent, with no iPhone behind it.
        static func preview(
            _ glance: RecordingGlance?, snapshot: WatchSnapshot? = nil, control: Control = .idle
        ) -> PhoneLink {
            let link = PhoneLink(live: false)
            link.glance = glance
            link.snapshot = snapshot
            link.control = control
            return link
        }
    #endif

    /// Runs on the iPhone through the same request as Shortcuts and the control, and returns once the iPhone
    /// answers: the Pendant confirmed, or it stopped waiting. Meanwhile the glance it sends says "Pausing…".
    func set(_ request: RecordingGlance.Request) async {
        control = .sending(request)
        guard await reachable() else {
            control = .failed("Your iPhone isn’t in reach, so nothing was sent.")
            return
        }
        do {
            let reply = try await send([WatchMessage.setRecording: request == .resume])
            control = (reply[WatchMessage.error] as? String).map(Control.failed) ?? .idle
        } catch {
            control = .failed("Your iPhone didn’t answer in time. The status above is what it last knew.")
        }
    }

    /// Answers a non-sensitive card live on the iPhone (never queued). The iPhone re-verifies non-sensitive and
    /// `cardVersion` against live server state before acting.
    func answer(_ card: WatchCard, action: WatchCardAction, replyText: String? = nil) async -> WatchActionReply {
        guard !card.isSensitive else {
            return WatchActionReply(ok: false, outcome: "Open phone", detail: "Confirm this on your phone.")
        }
        guard await reachable() else {
            return WatchActionReply(
                ok: false, outcome: "No phone", detail: "Your iPhone isn’t in reach, so nothing was sent.")
        }
        let payload = WatchCardAnswer(
            ref: card.ref, cardVersion: card.cardVersion, action: action, replyText: replyText)
        let data: Data
        do {
            data = try JSONEncoder().encode(payload)
        } catch {
            return WatchActionReply(ok: false, outcome: "Not done", detail: "Couldn’t send that request.")
        }
        do {
            let reply = try await send([WatchMessage.answerCard: data])
            if let replyData = reply[WatchMessage.actionReply] as? Data {
                do {
                    return try JSONDecoder.json().decode(WatchActionReply.self, from: replyData)
                } catch {
                    return WatchActionReply(
                        ok: false, outcome: "Not sure", detail: "Open Life on your iPhone to check.")
                }
            }
            return WatchActionReply(ok: false, outcome: "Not sure", detail: "Open Life on your iPhone to check.")
        } catch {
            return WatchActionReply(ok: false, outcome: "No answer", detail: "Your iPhone didn’t answer in time.")
        }
    }

    /// Whether the iPhone can take a message now. Just launched (from a complication or a face button), the session
    /// may still be activating.
    /// ponytail: polls 2 s; wait on `sessionReachabilityDidChange` if that proves short.
    func reachable() async -> Bool {
        for _ in 0..<10 where !session.isReachable {
            do {
                try await Task.sleep(for: .milliseconds(200))
            } catch {
                break
            }
        }
        return session.isReachable
    }

    private func send(_ message: [String: Any]) async throws -> [String: Any] {
        // WatchConnectivity's dictionaries aren't marked Sendable; each is handed over once and never touched again.
        nonisolated(unsafe) let message = message
        return try await withCheckedThrowingContinuation { continuation in
            session.sendMessage(
                message,
                replyHandler: { @Sendable reply in
                    nonisolated(unsafe) let reply = reply  // handed to the continuation once, never touched again
                    continuation.resume(returning: reply)
                },
                errorHandler: { @Sendable error in continuation.resume(throwing: error) })
        }
    }

    private func receiveGlance(_ data: Data?) {
        guard let data else { return }
        let new: RecordingGlance
        do {
            new = try JSONDecoder.json().decode(RecordingGlance.self, from: data)
        } catch {
            return
        }
        guard RecordingGlance.shouldAccept(new, over: glance) else {
            return
        }
        let change = glance.map(new.change(from:)) ?? .state
        glance = new
        new.store()
        // The complication shows no sound; newer evidence keeps its reading confirmed.
        guard change == .state || change == .evidence else { return }
        WidgetCenter.shared.reloadAllTimelines()
    }

    private func receiveSnapshot(_ data: Data?) {
        guard let data else { return }
        let incoming: WatchSnapshot
        do {
            incoming = try JSONDecoder.json().decode(WatchSnapshot.self, from: data)
        } catch {
            return
        }
        guard WatchSnapshot.shouldAccept(incoming, over: lastAcceptedSnapshot) else {
            return
        }
        lastAcceptedSnapshot = incoming
        incoming.store()
        if incoming.cleared {
            snapshot = nil
            glance = nil
            AppGroup.defaults.removeObject(forKey: AppGroup.Key.recordingGlance)
            WidgetCenter.shared.reloadAllTimelines()
        } else {
            snapshot = incoming
        }
    }

    /// Whether WatchConnectivity still holds something for this wake.
    var hasContentPending: Bool { session.hasContentPending }

    internal func request(_ request: RecordingGlance.Request?) {
        guard let request else { return }
        Task { await set(request) }
    }
}

extension PhoneLink: WCSessionDelegate {
    nonisolated func session(
        _ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: (any Error)?
    ) {
        let context = session.receivedApplicationContext
        let glanceData = context[WatchMessage.glance] as? Data
        let snapshotData = context[WatchMessage.snapshot] as? Data
        Task { @MainActor in
            receiveGlance(glanceData)
            receiveSnapshot(snapshotData)
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
        let glanceData = context[WatchMessage.glance] as? Data
        let snapshotData = context[WatchMessage.snapshot] as? Data
        Task { @MainActor in
            receiveGlance(glanceData)
            receiveSnapshot(snapshotData)
        }
    }

    /// The complication's transfers, which wake the Watch to redraw.
    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        let glanceData = userInfo[WatchMessage.glance] as? Data
        let snapshotData = userInfo[WatchMessage.snapshot] as? Data
        Task { @MainActor in
            receiveGlance(glanceData)
            receiveSnapshot(snapshotData)
        }
    }
}
