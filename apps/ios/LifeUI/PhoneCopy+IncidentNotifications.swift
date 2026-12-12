extension PhoneCopy {
    /// Local notification words for Mac reach and Pendant incidents (`IncidentNotifier`).
    internal enum IncidentNotification {
        internal static let macUnreachableBody: String =
            "Life can’t reach it right now. Everything waits safely on this iPhone until it’s back."
        internal static let macBackTitle: String = "Your computer is back"
        internal static let macBackBody: String = "Life can reach it again."
        internal static let catchUpAlreadyOnPhone: String = "Everything it recorded is already on this iPhone."
        internal static let catchUpMeanwhile: String = "Catching up on what it recorded meanwhile."
        internal static let recordingStoppedTitle: String = "Pendant stopped recording"
        internal static let recordingStoppedBody: String = "It reported it isn’t recording, and you didn’t pause it."
        internal static let recordingControlFailedTitle: String = "Pause or resume didn’t take effect"
        internal static let recordingControlFailedBody: String =
            "The Pendant didn’t confirm the change. Open Life to check what it’s doing."
        internal static let storageWriteFailedTitle: String = "Can’t save recordings on this iPhone"
        internal static let storageWriteFailedBody: String =
            "Nothing is deleted from the Pendant until they’re saved. Open Life for details."
        internal static let integrityTitle: String = "Some Pendant pages need a look"
        internal static let integrityBody: String = "Life kept them on the Pendant and stopped clearing past them."
        internal static let pendantStorageLowTitle: String = "Pendant storage almost full"
        internal static let pendantStorageLowBody: String =
            "It stops recording when full. Keep it near your iPhone so it can sync."
        internal static let phoneStorageLowTitle: String = "iPhone storage almost full"
        internal static let phoneStorageLowBody: String = "Life needs space to save new recordings."
        internal static let noContactTitle: String = "No sync with your Pendant for a day"
        internal static let noContactBody: String =
            "Recordings stay on the Pendant until it syncs. Open Life near your Pendant."
        internal static let batteryLowTitle: String = "Pendant battery low"
        internal static let batteryLowBody: String =
            "Charge it soon. It stops recording when the battery runs out."
        internal static let recordingPausedTitle: String = "Recording paused on your Pendant"
        internal static let recordingPausedBody: String =
            "It reported it isn’t recording. Hold its button about 2 s to resume."
        internal static let recordingResumedTitle: String = "Recording resumed on your Pendant"
        internal static let recordingResumedBody: String = "It reported it’s recording again."
        internal static let pendantDisconnectedTitle: String = "Pendant not answering"
        internal static let pendantDisconnectedBody: String =
            "Away from your phone, it keeps recording. With you, restart it (never through purple): hold until red, release, hold until off, press. It keeps every recording."
        internal static let pendantReconnectedTitle: String = "Pendant reconnected"
        internal static let answerFromNotification: String = "This answer can’t be given from the notification."
        internal static let openToAnswer: String = "Open it to answer."

        internal static func catchUpPages(_ pages: Int) -> String { "Catching up \(pages) pages." }
    }
}
