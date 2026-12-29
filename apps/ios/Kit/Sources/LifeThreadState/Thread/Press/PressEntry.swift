import Foundation
import Glance
import LifeWire

extension ThreadWireEntry {
    /// Unknown or unfinished entries cannot release a button held under this wake.
    public var releasesPress: Bool? {
        if words?.isEmpty == false { return false }
        if let markedWakeEnd { return markedWakeEnd == "noRequest" }
        if answer != nil || error != nil { return false }
        return nil
    }
}

extension [ThreadWireEntry] {
    /// What Life's own record says of a button held under the wake at `start`: only the end "noRequest" sends it, since
    /// the recording may still find a wake the live check missed. After a day nobody waits for it.
    public func releasesPress(heldUnder start: Date, now: Date) -> Bool? {
        lazy.filter { $0.wakeStart.map { SpokenAskState.Wake.isSame($0, start) } == true }
            .compactMap(\.releasesPress).first ?? (now.timeIntervalSince(start) > 86_400 ? false : nil)
    }
}

/// Single source of truth for every pendant-press string on iPhone and Mac.
public enum PressCopy {
    /// Shown on the notification, Live Activity, and above the turn in the thread.
    public static let pressed = "Pendant button pressed"
    /// Life's working line before the first real step arrives.
    public static let processing = "Processing your request"
    /// Notification body when the pendant is paused.
    public static let pausedNotification = "Your pendant is paused"
    /// Shown in the thread when the pendant was paused and no custom answer arrived yet.
    public static let pausedSentence = "Your pendant is paused, so Life didn’t hear you."
    /// Action pill on the phone holding the pendant while paused.
    public static let resumeRecording = "Resume recording"
    /// Shown in place of the resume button once recording has resumed.
    public static let recordingAgain = "Recording again"
    /// Shown when neither mode evidence nor an answer arrived within the limit.
    public static let heardNothing = "Life heard nothing from your pendant."
}
