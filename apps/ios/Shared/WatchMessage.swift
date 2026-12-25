import Wire
import Foundation
import Glance

/// What the iPhone and the Watch say to each other over WatchConnectivity (property-list dictionaries).
nonisolated enum WatchMessage {
    /// iPhone to Watch: the JSON of the latest `RecordingGlance`.
    static let glance = "glance"
    /// iPhone to Watch: the JSON of the latest `WatchSnapshot` (cards, event, work, or unpair wipe).
    static let snapshot = "snapshot"
    /// Watch to iPhone: resume (`true`) or pause (`false`). Only while the iPhone is in reach, never queued: a pause
    /// that lands hours later would be wrong.
    static let setRecording = "setRecording"
    /// Watch to iPhone: live `WatchCardAnswer` JSON for a non-sensitive card (never queued).
    static let answerCard = "answerCard"
    /// iPhone to Watch: live `WatchActionReply` JSON for `answerCard`.
    static let actionReply = "actionReply"
    static let error = "error"
}

nonisolated extension WatchSnapshot {
    /// On the Watch: the last snapshot the iPhone sent (including `cleared` wipes for monotonic ordering).
    static func stored() -> WatchSnapshot? {
        AppGroup.defaults.data(forKey: AppGroup.Key.watchSnapshot).flatMap { data in
            do {
                return try JSONDecoder.json().decode(WatchSnapshot.self, from: data)
            } catch {
                return nil
            }
        }
    }

    func store() {
        do {
            AppGroup.defaults.set(try JSONEncoder().encode(self), forKey: AppGroup.Key.watchSnapshot)
        } catch {
            AppGroup.defaults.removeObject(forKey: AppGroup.Key.watchSnapshot)
        }
    }
}

nonisolated extension RecordingGlance {
    /// On the Watch: the last glance the iPhone sent, for the app and its complications.
    static func stored() -> RecordingGlance? {
        AppGroup.defaults.data(forKey: AppGroup.Key.recordingGlance).flatMap { data in
            do {
                return try JSONDecoder.json().decode(RecordingGlance.self, from: data)
            } catch {
                return nil
            }
        }
    }

    func store() {
        do {
            AppGroup.defaults.set(try JSONEncoder().encode(self), forKey: AppGroup.Key.recordingGlance)
        } catch {
            AppGroup.defaults.removeObject(forKey: AppGroup.Key.recordingGlance)
        }
    }

    /// What a tap on the Watch asks for: the opposite of the Pendant's last report while connected. Nothing while a
    /// request waits, or when there's no state to flip.
    func toggle(now: Date) -> Request? {
        guard connected, pendingRequest(now: now) == nil else { return nil }
        return switch microphone {
        case .recording: .pause
        case .paused: .resume
        case .unrecognized, nil: nil
        }
    }
}

nonisolated extension RecordingGlance.Request {
    /// A complication's tap: opens the Watch app, which sends what the face showed, never a blind toggle.
    var url: URL? { URL(string: "life://\(rawValue)") }

    init?(url: URL) {
        guard url.scheme == "life", let host = url.host() else { return nil }
        self.init(rawValue: host)
    }
}
