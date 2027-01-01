import Foundation
import LifeWire

/// Pure display projection for the main session pill (`MainSessionPill`), testable in Kit without UI.
public struct MainSessionPillPresentation: Equatable, Sendable {
    public struct ContextDisplay: Equatable, Sendable {
        public let usedText: String
        public let totalText: String?
        public let fraction: Double?

        public var summary: String {
            if let totalText { return "\(usedText) / \(totalText)" }
            return "\(usedText) tokens"
        }

        /// How full it is, or what it holds where no limit is known.
        public var share: String {
            fraction.map { "\(Int(($0 * 100).rounded()))% full" } ?? "\(usedText) used"
        }
    }

    public let driver: String?
    public let providerName: String?
    public let modelTitle: String
    public let effort: String?
    public let effortFraction: Double?
    public let isCompacting: Bool
    public let context: ContextDisplay?
    public var contextText: String { context?.summary ?? "Unknown" }
    public let cacheText: String
    /// Life's warmth and how full its context is, on one line.
    public var standing: String { [cacheText, context?.share].compactMap { $0 }.joined(separator: " · ") }
    public let pendingSwitchText: String?
    public let hasKnownModel: Bool

    public var voiceOverLabel: String {
        if isCompacting {
            return "Compacting conversation"
        }
        var parts: [String] = []
        if let providerName, !providerName.isEmpty { parts.append(providerName) }
        parts.append(modelTitle)
        if let effort, !effort.isEmpty { parts.append("\(effort) effort") }
        return parts.joined(separator: ", ")
    }

    public init(
        status: MainSessionStatus?,
        settings: SettingsView?,
        isCompacting: Bool,
        isWorking: Bool,
        isOutOfReach: Bool,
        now: Date
    ) {
        self.isCompacting = isCompacting

        // Prefer live mainSession wire status; fall back to SettingsView's aiOverview.askLife before first thread read.
        let overview = settings?.aiOverview?.askLife
        let overviewAccount = overview?.instanceId.flatMap { id in
            settings?.aiOverview?.accounts?.first { $0.instanceId == id }
        }
        let resolvedDriver = status?.provider ?? overviewAccount?.driver
        let resolvedProviderName = status?.providerName ?? overviewAccount?.label

        let rawModel = status?.model?.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackModel: String? = {
            guard overview?.hasNoAccount != true,
                let effective = overview?.effective, !effective.isEmpty,
                effective != "Off", effective != "No account", effective != "Not set"
            else { return nil }
            let pieces = effective.components(separatedBy: " · ")
            return pieces.count > 1 ? pieces[1] : effective
        }()
        let chosenModel = (rawModel?.isEmpty == false ? rawModel : nil) ?? fallbackModel
        self.driver = resolvedDriver
        self.providerName = resolvedProviderName
        self.hasKnownModel = chosenModel != nil
        self.modelTitle = chosenModel ?? (isOutOfReach ? "Offline" : "Model unavailable")

        let rawEffort = status?.effort?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.effort = rawEffort?.isEmpty == false ? rawEffort : nil
        self.effortFraction = MainSessionPickerModel(status: status, settings: settings).currentEffortFraction

        if let ctx = status?.context {
            let usedText = Self.formatTokens(ctx.usedTokens)
            let limit = ctx.autoCompactThreshold.flatMap { $0 > 0 ? $0 : nil } ?? ctx.maxTokens
            if let limit, limit > 0 {
                let fraction = min(max(Double(ctx.usedTokens) / Double(limit), 0), 1)
                self.context = ContextDisplay(
                    usedText: usedText,
                    totalText: Self.formatTokens(limit),
                    fraction: fraction
                )
            } else {
                self.context = ContextDisplay(usedText: usedText, totalText: nil, fraction: nil)
            }
        } else {
            self.context = nil
        }

        self.cacheText = Self.formatCache(
            status?.cache,
            isWorking: isWorking || status?.working == true,
            isOutOfReach: isOutOfReach,
            now: now
        )

        let activeSwitch = status?.pendingSwitch ?? overview?.switch
        if let activeSwitch {
            self.pendingSwitchText =
                activeSwitch.status == .failed
                ? "Could not switch to \(activeSwitch.target): \(activeSwitch.reason)"
                : "Switching to \(activeSwitch.target) on next message"
        } else {
            self.pendingSwitchText = nil
        }
    }

    /// Whether Life can answer and remember a first conversation (setup interview) right now:
    /// requires an available model (not "Model unavailable"), agents not pending/broken, and Memory AI not deferred.
    public static func canStartFirstConversation(
        status: MainSessionStatus?,
        settings: SettingsView?,
        isOutOfReach: Bool = false
    ) -> Bool {
        guard !isOutOfReach else { return false }
        let presentation = MainSessionPillPresentation(
            status: status, settings: settings, isCompacting: false, isWorking: false,
            isOutOfReach: false, now: .now)
        guard presentation.hasKnownModel else { return false }
        if let agentsState = settings?.setupSteps?.first(where: { $0.id == "agents" })?.state,
            agentsState != .done && agentsState != .working
        {
            return false
        }
        if let aiState = settings?.setupSteps?.first(where: { $0.id == "ai" })?.state,
            aiState != .done && aiState != .working
        {
            return false
        }
        if let overview = settings?.aiOverview {
            if overview.askLife.hasNoAccount == true || overview.memory.configuredProvider == nil { return false }
        }
        return true
    }

    /// Formats a token count concisely (`850`, `48k`, `1.2M`).
    public static func formatTokens(_ count: Int) -> String {
        if count >= 1_000_000 {
            let millions = Double(count) / 1_000_000.0
            let rounded = (millions * 10).rounded() / 10
            return rounded.truncatingRemainder(dividingBy: 1) == 0
                ? "\(Int(rounded))M"
                : String(format: "%.1fM", rounded)
        }
        if count >= 1000 {
            let thousands = Double(count) / 1000.0
            if count < 10_000 {
                let rounded = (thousands * 10).rounded() / 10
                return rounded.truncatingRemainder(dividingBy: 1) == 0
                    ? "\(Int(rounded))k"
                    : String(format: "%.1fk", rounded)
            }
            return "\(Int(thousands.rounded()))k"
        }
        return "\(max(0, count))"
    }

    public static func formatAge(minutes: Int) -> String {
        if minutes < 1 { return "<1m" }
        if minutes < 60 { return "\(minutes)m" }
        if minutes >= 1440 { return "\(minutes / 1440)d" }
        let hours = minutes / 60
        let rem = minutes % 60
        return rem > 0 ? "\(hours)h \(rem)m" : "\(hours)h"
    }

    public static func formatCache(
        _ cache: MainSessionStatus.CacheStatus?,
        isWorking: Bool,
        isOutOfReach: Bool,
        now: Date
    ) -> String {
        if isOutOfReach { return "Offline" }
        if isWorking { return "Working" }
        guard let cache else { return "Unknown" }

        let idleText: String? = cache.completedAt.map { completed in
            let minutes = max(0, Int(floor(now.timeIntervalSince(completed) / 60)))
            return "\(formatAge(minutes: minutes)) idle"
        }

        // Re-evaluate provider-reported expiry live against `now`.
        if let expiresAt = cache.expiresAt {
            let leftSeconds = expiresAt.timeIntervalSince(now)
            if leftSeconds <= 0 {
                return idleText.map { "Expired, \($0)" } ?? "Expired"
            }
            let leftMinutes = Int(floor(leftSeconds / 60))
            let warning = cache.ttlMs == 300_000 ? 1 : 5
            let label = leftMinutes <= warning ? "Expiring" : "Warm"
            return "\(label), \(formatAge(minutes: max(0, leftMinutes))) left"
        }

        let estimate = cache.completedAt.flatMap { completed in
            cache.forecast?.last { now.timeIntervalSince(completed) >= Double($0.minute) * 60 }
        }
        switch estimate?.state ?? cache.state {
        case .warm: return "Warm"
        case .expiring: return "Expiring"
        case .expired: return idleText.map { "Expired, \($0)" } ?? "Expired"
        case .likelyWarm: return idleText.map { "Likely warm, \($0)" } ?? "Likely warm"
        case .likelyCold: return idleText.map { "Likely cold, \($0)" } ?? "Likely cold"
        case .uncertain: return idleText.map { "Uncertain, \($0)" } ?? "Uncertain"
        case .working: return "Working"
        case .fresh: return "Fresh"
        case .switching: return "Switching"
        case .new: return "New"
        case .offline: return "Offline"
        case .updating: return "Updating"
        case .multiple: return "Multiple"
        case .unknown: return "Unknown"
        }
    }
}
