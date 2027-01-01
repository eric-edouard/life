extension Setup {
    /// Named wait intervals for setup views' polling and delayed-notice tasks.
    public enum PollInterval {
        /// Interval between iCloud backup upload polls on the resting screen.
        public static let icloudUpload: Duration = .seconds(5)
        /// Interval between Move Life status polls while waiting on another Mac.
        public static let moveStatus: Duration = .seconds(4)
        /// Delay before showing the slow sign-in link fallback notice.
        public static let signInDelayedNotice: Duration = .seconds(15)
        /// Interval between WhatsApp history import status polls.
        public static let whatsAppHistory: Duration = .seconds(4)
    }

    /// Sleeps for `duration` and returns `false` if the enclosing task was cancelled.
    nonisolated public static func wait(_ duration: Duration) async -> Bool {
        do {
            try await Task.sleep(for: duration)
            return !Task.isCancelled
        } catch {
            return false
        }
    }
}
