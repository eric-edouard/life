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
        if let offTitle = Self.offTitle(settings) {
            driver = nil
            providerName = nil
            modelTitle = isOutOfReach ? "Offline" : offTitle
            effort = nil
            effortFraction = nil
            self.isCompacting = false
            context = nil
            cacheText = ""
            pendingSwitchText = nil
            hasKnownModel = false
            return
        }
        self.isCompacting = isCompacting

        // Prefer live mainSession wire status; fall back to SettingsView's aiOverview.askLife before first thread read.
        let overview = settings?.aiOverview?.askLife
        let overviewAccount = overview?.instanceId.flatMap { id in
            settings?.aiOverview?.accounts?.first { $0.instanceId == id }
        }
        let resolvedDriver = status?.provider ?? overviewAccount?.driver
        let resolvedProviderName = status?.providerName ?? overviewAccount?.label

        let chosenModel = Self.modelName(status, settings)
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

    public static func needsAISetup(_ settings: SettingsView?) -> Bool {
        guard let overview = settings?.aiOverview else { return false }
        if let setup = overview.askLife.setup { return setup == .needed }
        return overview.askLife.effective == "Off" && overview.memory.configuredProvider == nil
    }

    /// What stands in place of a model while Ask Life is known to be off; nil otherwise.
    public static func offTitle(_ settings: SettingsView?) -> String? {
        if needsAISetup(settings) { return "AI not set up" }
        return AskLifeReadiness(settings) == .paused ? "Automatic work is off" : nil
    }

    private static func modelName(_ status: MainSessionStatus?, _ settings: SettingsView?) -> String? {
        if let model = status?.model?.trimmingCharacters(in: .whitespacesAndNewlines), !model.isEmpty {
            return model
        }
        guard let user = settings?.aiOverview?.askLife, user.hasNoAccount != true else { return nil }
        let pieces = user.effective.components(separatedBy: " · ")
        let name = pieces[pieces.count > 1 ? 1 : 0].trimmingCharacters(in: .whitespacesAndNewlines)
        return ["", "Off", "No account", "Not set", "Not set up"].contains(name) ? nil : name
    }

    public static func canStartFirstConversation(
        status: MainSessionStatus?,
        settings: SettingsView?,
        isOutOfReach: Bool = false
    ) -> Bool {
        guard !isOutOfReach, let settings, modelName(status, settings) != nil else { return false }
        for step in settings.setupSteps ?? [] where step.id == "ai" || step.id == "agents" {
            if step.state != .done && step.state != .working { return false }
        }
        if let overview = settings.aiOverview {
            if overview.askLife.setup != nil { return false }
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
