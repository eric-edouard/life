import SourceStore
import Foundation
import CaptureTypes

extension CaptureStatus {
    /// The battery level with what the Pendant was doing, for learning its drain (`BatteryLife`). Only a connected,
    /// not charging Pendant with a confirmed recording state is observed.
    public func batteryReading(at now: Date) -> BatteryReading? {
        guard let percent = batteryPercent?.value else { return nil }
        let state: BatteryReading.State =
            switch (connection, charging?.value, recording) {
            case (.ready, .charging?, _): .unobserved
            case (.ready, _, .recording): .recording
            case (.ready, _, .paused): .paused
            default: .unobserved
            }
        return BatteryReading(at: now, percent: percent, state: state)
    }
}
