extension PhoneCopy {
    /// Local notification words for Mac reach and Pendant incidents (`IncidentNotifier`).
    public enum IncidentNotification {
        /// Mac unreachable notification body.
        public static let macUnreachableBody: String =
            "Life can’t reach it right now. Everything waits safely on this iPhone until it’s back."
        /// Mac back notification title.
        public static let macBackTitle: String = "Your computer is back"
        /// Mac back notification body.
        public static let macBackBody: String = "Life can reach it again."
        /// Reconnected catch-up when nothing new arrived.
        public static let catchUpAlreadyOnPhone: String = "Everything it recorded is already on this iPhone."
        /// Reconnected catch-up while pages sync.
        public static let catchUpMeanwhile: String = "Catching up on what it recorded meanwhile."
        /// Pendant stopped recording title.
        public static let recordingStoppedTitle: String = "Pendant stopped recording"
        /// Pendant stopped recording body.
        public static let recordingStoppedBody: String = "It reported it isn’t recording, and you didn’t pause it."
        /// Recording control failed title.
        public static let recordingControlFailedTitle: String = "Pause or resume didn’t take effect"
        /// Recording control failed body.
        public static let recordingControlFailedBody: String =
            "The Pendant didn’t confirm the change. Open Life to check what it’s doing."
        /// Storage write failed title.
        public static let storageWriteFailedTitle: String = "Can’t save recordings on this iPhone"
        /// Storage write failed body.
        public static let storageWriteFailedBody: String =
            "Nothing is deleted from the Pendant until they’re saved. Open Life for details."
        /// Integrity incident title.
        public static let integrityTitle: String = "Some Pendant pages need a look"
        /// Integrity incident body.
        public static let integrityBody: String = "Life kept them on the Pendant and stopped clearing past them."
        /// Pendant storage low title.
        public static let pendantStorageLowTitle: String = "Pendant storage almost full"
        /// Pendant storage low body.
        public static let pendantStorageLowBody: String =
            "It stops recording when full. Keep it near your iPhone so it can sync."
        /// Pendant storage low body, for a pendant that records over its oldest audio when full (Omi).
        public static let pendantStorageLowReplacingBody: String =
            "When full, new audio replaces the oldest. Keep it near your iPhone so it can sync."
        /// Phone storage low title.
        public static let phoneStorageLowTitle: String = "iPhone storage almost full"
        /// Phone storage low body.
        public static let phoneStorageLowBody: String = "Life needs space to save new recordings."
        /// No contact title.
        public static let noContactTitle: String = "No sync with your Pendant for a day"
        /// No contact body.
        public static let noContactBody: String =
            "Recordings stay on the Pendant until it syncs. Open Life near your Pendant."
        /// Battery low title.
        public static let batteryLowTitle: String = "Pendant battery low"
        /// Battery low body.
        public static let batteryLowBody: String =
            "Charge it soon. It stops recording when the battery runs out."
        /// Recording paused title.
        public static let recordingPausedTitle: String = "Recording paused on your Pendant"
        /// Recording paused body.
        public static let recordingPausedBody: String =
            "It reported it isn’t recording. Hold its button about 2 s to resume."
        /// Recording resumed title.
        public static let recordingResumedTitle: String = "Recording resumed on your Pendant"
        /// Recording resumed body.
        public static let recordingResumedBody: String = "It reported it’s recording again."
        /// Pendant disconnected title.
        public static let pendantDisconnectedTitle: String = "Pendant not answering"
        /// Pendant disconnected body.
        public static let pendantDisconnectedBody: String =
            "Away from your phone, it keeps recording. With you, restart it (never through purple): hold until red, release, hold until off, press. It keeps every recording."
        /// Pendant reconnected title.
        public static let pendantReconnectedTitle: String = "Pendant reconnected"
        /// Answer blocked from notification banner.
        public static let answerFromNotification: String = "This answer can’t be given from the notification."
        /// Prompt to open Life to answer.
        public static let openToAnswer: String = "Open it to answer."

        /// Reconnected catch-up naming a page count.
        public static func catchUpPages(_ pages: UInt64) -> String { "Catching up \(pages) pages." }
    }
}
