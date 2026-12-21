import Foundation
import LifeTransport
import LifeWire

/// Pure presentation model for the Hey Life readiness card (`read_hey_life_readiness` + phone state).
/// Local and deterministic, counts only (never percentages), dash-free copy, hidden on older hosts without the tool.
public struct HeyLifeReadinessModel: Sendable, Equatable {
    /// Chain order: the first failing row determines the card headline.
    public enum RowID: String, Sendable, Equatable, CaseIterable, Identifiable {
        case pendant
        case instantFeedback
        case computer
        case voice
        case aiAccount

        public var id: String { rawValue }

        public var title: String {
            switch self {
            case .pendant: "Pendant"
            case .instantFeedback: "Instant feedback"
            case .computer: "Your computer"
            case .voice: "Your voice"
            case .aiAccount: "AI account"
            }
        }
    }

    public struct Row: Sendable, Equatable, Identifiable {
        public let id: RowID
        public let title: String
        public let detail: String
        public let isFailing: Bool

        public init(id: RowID, detail: String, isFailing: Bool) {
            self.id = id
            self.title = id.title
            self.detail = detail
            self.isFailing = isFailing
        }
    }

    public let headline: String
    public let isReady: Bool
    public let rows: [Row]

    /// Builds the card model, returning `nil` when `readiness` is unavailable (older host without `read_hey_life_readiness`).
    public init?(
        readiness: HeyLifeReadiness?,
        isPendantListening: Bool,
        isInstantFeedbackOn: Bool,
        now: Date = .now,
        timeZone: TimeZone = .current
    ) {
        guard let readiness else { return nil }

        let pendantRow = Row(
            id: .pendant,
            detail: isPendantListening ? "Listening" : "Disconnected",
            isFailing: !isPendantListening
        )

        let feedbackRow = Row(
            id: .instantFeedback,
            detail: isInstantFeedbackOn ? "On" : "Off",
            isFailing: !isInstantFeedbackOn
        )

        let computerRow = Row(
            id: .computer,
            detail: readiness.voiceServerReachable ? "Writing down your words" : "Not answering",
            isFailing: !readiness.voiceServerReachable
        )

        let verified = max(0, readiness.wakes.verified)
        let refused = max(0, readiness.wakes.refusedForVoice)
        let total = verified + refused
        let voiceDetail =
            total == 0
            ? "No requests this week"
            : "Recognized \(verified) of \(total) requests this week"
        let voiceFailing = refused > 0 && refused >= verified
        let voiceRow = Row(
            id: .voice,
            detail: voiceDetail,
            isFailing: voiceFailing
        )

        let aiRow = Self.aiAccountRow(provider: readiness.provider, now: now, timeZone: timeZone)

        let rows = [pendantRow, feedbackRow, computerRow, voiceRow, aiRow]
        self.rows = rows

        if let firstFailing = rows.first(where: \.isFailing) {
            self.isReady = false
            self.headline = "Hey Life needs attention: \(firstFailing.title)"
        } else {
            self.isReady = true
            self.headline = "Hey Life is ready"
        }
    }

    /// Reads `read_hey_life_readiness` from the paired host, returning `nil` on older hosts that lack the tool
    /// or when the read fails so callers hide the readiness card cleanly.
    public static func load(using api: any LifeAPI) async -> HeyLifeReadiness? {
        do {
            return try await api.readHeyLifeReadiness()
        } catch {
            return nil
        }
    }

    private static func aiAccountRow(
        provider: HeyLifeReadiness.Provider,
        now: Date,
        timeZone: TimeZone
    ) -> Row {
        if let failure = provider.lastFailureAt,
            provider.lastAnswerAt.map({ failure > $0 }) ?? true
        {
            let clock = Self.clockTime(failure, timeZone: timeZone)
            return Row(
                id: .aiAccount,
                detail: "Didn’t answer at \(clock). Check it on your computer.",
                isFailing: true
            )
        }
        if let answer = provider.lastAnswerAt {
            let relative = Self.relativeTime(from: answer, to: now)
            return Row(
                id: .aiAccount,
                detail: "Answered \(relative)",
                isFailing: false
            )
        }
        return Row(
            id: .aiAccount,
            detail: "No answers yet",
            isFailing: false
        )
    }

    /// Deterministic, plain, dash-free relative time for the AI account row.
    public static func relativeTime(from date: Date, to now: Date) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(date)))
        if seconds < 60 { return "just now" }
        let minutes = seconds / 60
        if minutes < 60 { return minutes == 1 ? "1 minute ago" : "\(minutes) minutes ago" }
        let hours = minutes / 60
        if hours < 24 { return hours == 1 ? "1 hour ago" : "\(hours) hours ago" }
        let days = hours / 24
        return days == 1 ? "1 day ago" : "\(days) days ago"
    }

    private static func clockTime(_ date: Date, timeZone: TimeZone) -> String {
        var format = Date.FormatStyle(date: .omitted, time: .shortened)
        format.timeZone = timeZone
        return date.formatted(format)
    }
}
