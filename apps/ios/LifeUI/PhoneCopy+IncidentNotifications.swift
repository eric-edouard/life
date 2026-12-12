extension PhoneCopy {
    /// Local notification words for Mac reach and Pendant incidents (`IncidentNotifier`).
    enum IncidentNotification {
        static let macUnreachableBody =
            "Life can’t reach it right now. Everything waits safely on this iPhone until it’s back."
        static let macBackTitle = "Your computer is back"
        static let macBackBody = "Life can reach it again."
        static let catchUpAlreadyOnPhone = "Everything it recorded is already on this iPhone."
        static func catchUpPages(_ pages: Int) -> String { "Catching up \(pages) pages." }
        static let catchUpMeanwhile = "Catching up on what it recorded meanwhile."
        static let recordingStoppedTitle = "Pendant stopped recording"
        static let recordingStoppedBody = "It reported it isn’t recording, and you didn’t pause it."
        static let recordingControlFailedTitle = "Pause or resume didn’t take effect"
        static let recordingControlFailedBody =
            "The Pendant didn’t confirm the change. Open Life to check what it’s doing."
        static let storageWriteFailedTitle = "Can’t save recordings on this iPhone"
        static let storageWriteFailedBody =
            "Nothing is deleted from the Pendant until they’re saved. Open Life for details."
        static let integrityTitle = "Some Pendant pages need a look"
        static let integrityBody = "Life kept them on the Pendant and stopped clearing past them."
        static let pendantStorageLowTitle = "Pendant storage almost full"
        static let pendantStorageLowBody = "It stops recording when full. Keep it near your iPhone so it can sync."
        static let phoneStorageLowTitle = "iPhone storage almost full"
        static let phoneStorageLowBody = "Life needs space to save new recordings."
        static let noContactTitle = "No sync with your Pendant for a day"
        static let noContactBody = "Recordings stay on the Pendant until it syncs. Open Life near your Pendant."
        static let batteryLowTitle = "Pendant battery low"
        static let batteryLowBody = "Charge it soon. It stops recording when the battery runs out."
        static let recordingPausedTitle = "Recording paused on your Pendant"
        static let recordingPausedBody = "It reported it isn’t recording. Hold its button about 2 s to resume."
        static let recordingResumedTitle = "Recording resumed on your Pendant"
        static let recordingResumedBody = "It reported it’s recording again."
        static let pendantDisconnectedTitle = "Pendant not answering"
        static let pendantDisconnectedBody =
            "Away from your phone, it keeps recording. With you, restart it (never through purple): hold until red, release, hold until off, press. It keeps every recording."
        static let pendantReconnectedTitle = "Pendant reconnected"
        static let answerFromNotification =
            "This answer can’t be given from the notification."
        static let openToAnswer = "Open it to answer."
    }
}
