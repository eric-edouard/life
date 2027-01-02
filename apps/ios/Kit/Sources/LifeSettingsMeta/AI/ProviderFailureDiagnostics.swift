import Foundation
import LifeWire

#if canImport(FoundationModels)
    import FoundationModels
    import LifeNavigation
#endif

/// Privacy-safe snapshot of a provider or connection failure, used for on-device diagnostics when AI providers fail.
public struct ProviderFailureContext: Equatable, Sendable {
    public let errorMessage: String?
    public let errorCode: MainSessionErrorCode?
    public let failureAction: MainSessionFailureAction?
    public let providerName: String?
    public let isOutOfReach: Bool
    public let isOffline: Bool
    public let usedUpAccounts: [String]
    public let alerts: [SettingsAlert]

    public init(
        errorMessage: String? = nil,
        errorCode: MainSessionErrorCode? = nil,
        failureAction: MainSessionFailureAction? = nil,
        providerName: String? = nil,
        isOutOfReach: Bool = false,
        isOffline: Bool = false,
        usedUpAccounts: [String] = [],
        alerts: [SettingsAlert] = []
    ) {
        self.errorMessage = errorMessage
        self.errorCode = errorCode
        self.failureAction = failureAction
        self.providerName = providerName
        self.isOutOfReach = isOutOfReach
        self.isOffline = isOffline
        self.usedUpAccounts = usedUpAccounts
        self.alerts = alerts
    }

    /// True when any AI provider, agent service, or connection issue warrants an on-device diagnostic suggestion.
    public var hasProviderFailure: Bool {
        if let errorMessage, !errorMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        if errorCode != nil || failureAction != nil { return true }
        if isOutOfReach || isOffline { return true }
        if !usedUpAccounts.isEmpty { return true }
        return alerts.contains { alert in
            switch alert {
            case .memoryAIStopped, .offline, .outOfReach, .unknownPhone: true
            case .stepStopped(let id, _, _): id == "ai" || id == "agents"
            default: false
            }
        }
    }

    /// Builds a failure context from live Settings, integrations, reachability, and an optional failed ask.
    public static func from(
        errorMessage: String? = nil,
        errorCode: MainSessionErrorCode? = nil,
        failureAction: MainSessionFailureAction? = nil,
        settings: SettingsView?,
        integrations: IntegrationList?,
        isOutOfReach: Bool,
        isOffline: Bool = false,
        now: Date = .now
    ) -> Self {
        let alerts = SettingsAlert.inOrder(
            isOutOfReach: isOutOfReach, isOffline: isOffline, view: settings, integrations: integrations, now: now)
        let overview = settings?.aiOverview
        var usedUp: [String] = []
        if let memory = overview?.memory, let usage = memory.usage, usage.usedPercent >= 100 {
            usedUp.append(memory.provider)
        }
        for account in overview?.accounts ?? [] {
            let active = account.windows.filter { $0.modelIds?.isEmpty ?? true }
            if active.contains(where: { ($0.usedPercent ?? 0) >= 100 }), !usedUp.contains(account.label) {
                usedUp.append(account.label)
            }
        }
        let providerName = overview?.askLife.effective ?? overview?.memory.provider
        return Self(
            errorMessage: errorMessage,
            errorCode: errorCode,
            failureAction: failureAction,
            providerName: providerName,
            isOutOfReach: isOutOfReach,
            isOffline: isOffline,
            usedUpAccounts: usedUp,
            alerts: alerts
        )
    }

    /// Compact, sanitized text handed to the on-device model. Never includes tokens, messages, or personal notes.
    public var diagnosticSummaryInput: String {
        var lines: [String] = []
        if isOffline { lines.append("Phone network: offline") }
        if isOutOfReach { lines.append("Computer connection: unreachable") }
        if let providerName, !providerName.isEmpty { lines.append("Active AI provider: \(providerName)") }
        if let errorCode { lines.append("Failure code: \(errorCode.rawValue)") }
        if let failureAction { lines.append("Suggested action: \(failureAction.rawValue)") }
        if let errorMessage, !errorMessage.isEmpty {
            lines.append("Error message: \(String(errorMessage.prefix(240)))")
        }
        if !usedUpAccounts.isEmpty {
            lines.append("Used-up accounts: \(usedUpAccounts.joined(separator: ", "))")
        }
        for alert in alerts {
            switch alert {
            case .memoryAIStopped(.usedUp(let name, _)):
                lines.append("Alert: Memory AI \(name) is used up")
            case .memoryAIStopped(.signedOut(let name)):
                lines.append("Alert: Memory AI \(name) is signed out")
            case .memoryAIStopped(.other(let why)):
                lines.append("Alert: Memory AI stopped (\(why ?? "unknown reason"))")
            case .stepStopped(let id, let name, let about):
                lines.append("Alert: Step \(id) (\(name)) stopped (\(about ?? "no details"))")
            case .offline, .outOfReach, .unknownPhone, .leftTyped, .accessGone, .backupStopped, .signedOut,
                .pendantFull:
                break
            }
        }
        return lines.isEmpty ? "An AI provider failed to answer." : lines.joined(separator: "\n")
    }
}

/// On-device diagnosis for a provider failure, paired with a verified Settings deep link.
public struct ProviderDiagnosis: Equatable, Sendable {
    public enum Source: Equatable, Sendable {
        case appleFoundationModel
        case fallback
    }

    public let summary: String
    /// A validated page slug in `SettingsLinks.pages` (e.g. `"ai-usage"`, `"connection"`).
    public let settingsSlug: String
    public let actionLabel: String
    public let source: Source

    public init(summary: String, settingsSlug: String, actionLabel: String, source: Source) {
        self.summary = summary
        self.settingsSlug = settingsSlug
        self.actionLabel = actionLabel
        self.source = source
    }

    /// Deep link (`life://open?screen=settings/<slug>`) parsed by `LinkAction` and routed through `SettingsLinks`.
    public var deepLink: URL? {
        URL(string: "life://open?screen=settings/\(settingsSlug)")
    }

    /// Full Settings navigation stack for this destination.
    public var settingsPath: [SettingsPath]? {
        SettingsLinks.path(of: settingsSlug)
    }
}

/// On-device provider-failure diagnostics powered by Apple's `FoundationModels` (`SystemLanguageModel.default`) on
/// supported iOS 26+ devices, with strict `SettingsLinks` deep-link validation and deterministic fallback when
/// Apple Intelligence is unavailable or unsupported. Runs strictly on-device; nothing leaves the iPhone.
public enum ProviderFailureDiagnostics {
    public struct Destination: Equatable, Sendable {
        public let slug: String
        public let defaultLabel: String
        public let purpose: String
    }

    /// Raw model response before slug validation and copy sanitization.
    public struct RawReply: Equatable, Sendable {
        public let summary: String
        public let settingsPage: String
        public let actionLabel: String

        public init(summary: String, settingsPage: String, actionLabel: String) {
            self.summary = summary
            self.settingsPage = settingsPage
            self.actionLabel = actionLabel
        }
    }

    public typealias ModelRunner = @Sendable (String, String) async throws -> RawReply?

    /// Curated subset of `SettingsLinks.pages` relevant to AI provider and connection failures.
    public static let allowedDestinations: [Destination] = [
        Destination(
            slug: "ai-usage",
            defaultLabel: "Open AI usage",
            purpose: "Check remaining AI quotas, switch away from a used-up account, or review usage."),
        Destination(
            slug: "ai-usage/agents",
            defaultLabel: "Choose agent AI",
            purpose: "Change which AI provider or model answers your questions and runs agents."),
        Destination(
            slug: "ai-usage/memory",
            defaultLabel: "Choose Memory AI",
            purpose: "Fix or switch the AI provider that builds your memory."),
        Destination(
            slug: "ai-usage/spending-limit",
            defaultLabel: "Check spending limit",
            purpose: "Review or raise your monthly AI spending cap."),
        Destination(
            slug: "ai-usage/limits",
            defaultLabel: "Check AI limits",
            purpose: "Review subscription reserve and automatic stop limits."),
        Destination(
            slug: "computer/setup",
            defaultLabel: "Open computer setup",
            purpose: "Sign in to an AI provider or finish a setup step on your computer."),
        Destination(
            slug: "connection",
            defaultLabel: "Check connection",
            purpose: "Fix the link between this phone and your computer."),
        Destination(
            slug: "diagnostics",
            defaultLabel: "Open diagnostics",
            purpose: "Run connection and service checks."),
    ]

    public static var allowedSlugs: [String] { allowedDestinations.map(\.slug) }

    /// Whether Apple's on-device Foundation Model is available right now on this device.
    public static var isAppleFoundationModelAvailable: Bool {
        #if canImport(FoundationModels)
            if #available(iOS 26.0, macOS 26.0, *) {
                if case .available = SystemLanguageModel.default.availability {
                    return true
                }
            }
        #endif
        return false
    }

    /// Diagnoses a provider failure using Apple's on-device Foundation Model when supported and available, falling back
    /// cleanly to deterministic guidance otherwise. Never returns nil when `context.hasProviderFailure` is true.
    public static func diagnose(_ context: ProviderFailureContext) async -> ProviderDiagnosis? {
        await diagnose(context, runner: runAppleFoundationModel)
    }

    /// Testable entry point accepting an injected on-device model runner.
    public static func diagnose(
        _ context: ProviderFailureContext,
        runner: ModelRunner
    ) async -> ProviderDiagnosis? {
        guard context.hasProviderFailure else { return nil }
        let deterministic = fallback(for: context)
        let instructions = modelInstructions()
        let prompt = context.diagnosticSummaryInput
        do {
            if let raw = try await runner(instructions, prompt),
                let validated = validate(raw, fallback: deterministic)
            {
                return validated
            }
        } catch {
            return deterministic
        }
        return deterministic
    }

    /// Deterministic fallback when Apple Foundation Models is unsupported, unavailable, or fails.
    public static func fallback(for context: ProviderFailureContext) -> ProviderDiagnosis {
        if context.isOffline {
            return ProviderDiagnosis(
                summary: "This iPhone is offline. Reconnect to the internet so Life can reach your computer.",
                settingsSlug: "connection",
                actionLabel: "Check connection",
                source: .fallback
            )
        }
        if context.isOutOfReach {
            return ProviderDiagnosis(
                summary: "This iPhone can’t reach your computer right now. Check that it’s awake and online.",
                settingsSlug: "connection",
                actionLabel: "Check connection",
                source: .fallback
            )
        }
        if let memoryAlert = context.alerts.first(where: {
            if case .memoryAIStopped = $0 { return true }
            return false
        }) {
            if case .memoryAIStopped(.signedOut(let name)) = memoryAlert {
                return ProviderDiagnosis(
                    summary: "\(name) is signed out on your computer. Sign in again so Life can keep working.",
                    settingsSlug: "computer/setup",
                    actionLabel: "Open computer setup",
                    source: .fallback
                )
            }
            if case .memoryAIStopped(.usedUp(let name, _)) = memoryAlert {
                return ProviderDiagnosis(
                    summary: "\(name) hit its usage limit. Switch to another AI account or check when it resets.",
                    settingsSlug: "ai-usage/memory",
                    actionLabel: "Choose Memory AI",
                    source: .fallback
                )
            }
            return ProviderDiagnosis(
                summary: "Memory AI stopped on your computer. Review your Memory AI provider to get it running again.",
                settingsSlug: "ai-usage/memory",
                actionLabel: "Choose Memory AI",
                source: .fallback
            )
        }
        let lowered = (context.errorMessage ?? "").lowercased()
        if lowered.contains("spending limit") || lowered.contains("monthly budget") || lowered.contains("budget") {
            return ProviderDiagnosis(
                summary: "Life hit your monthly AI spending limit. Review or raise the cap to continue.",
                settingsSlug: "ai-usage/spending-limit",
                actionLabel: "Check spending limit",
                source: .fallback
            )
        }
        if !context.usedUpAccounts.isEmpty || lowered.contains("used up") || lowered.contains("quota")
            || lowered.contains("rate limit") || lowered.contains("usage limit") || context.errorCode == .blocked
        {
            let account = context.usedUpAccounts.first ?? context.providerName ?? "Your AI account"
            return ProviderDiagnosis(
                summary: "\(account) has no remaining quota right now. Check AI usage or switch to another account.",
                settingsSlug: "ai-usage",
                actionLabel: "Open AI usage",
                source: .fallback
            )
        }
        switch context.failureAction {
        case .signInOnComputer, .openAIAccounts:
            return ProviderDiagnosis(
                summary: "Your AI provider needs attention on your computer. Check its sign-in and account setup.",
                settingsSlug: "computer/setup",
                actionLabel: "Open computer setup",
                source: .fallback
            )
        case .openAgentsSettings:
            return ProviderDiagnosis(
                summary: "Your selected AI provider couldn’t answer. Switch accounts or check your AI usage.",
                settingsSlug: "ai-usage/agents",
                actionLabel: "Choose agent AI",
                source: .fallback
            )
        case .unknown, nil:
            break
        }
        if context.errorCode == .agentServiceOff || context.errorCode == .agentServiceUnreachable {
            return ProviderDiagnosis(
                summary: "Life’s agent service didn’t answer. Check your computer connection or AI provider settings.",
                settingsSlug: "ai-usage/agents",
                actionLabel: "Choose agent AI",
                source: .fallback
            )
        }
        if lowered.contains("sign in") || lowered.contains("signed out") || lowered.contains("auth")
            || lowered.contains("api key")
        {
            return ProviderDiagnosis(
                summary: "Your AI provider sign-in needs attention. Reconnect it from your computer setup.",
                settingsSlug: "computer/setup",
                actionLabel: "Open computer setup",
                source: .fallback
            )
        }
        return ProviderDiagnosis(
            summary: "The AI provider couldn’t complete this request. Check your AI usage and connection.",
            settingsSlug: "ai-usage",
            actionLabel: "Open AI usage",
            source: .fallback
        )
    }

    private static func modelInstructions() -> String {
        let destinations =
            allowedDestinations
            .map { "- \($0.slug): \($0.purpose)" }
            .joined(separator: "\n")
        return """
            You are Life's on-device diagnostic assistant on iPhone. An AI provider or connection failed, so explain \
            what likely happened in 1 to 2 short plain-English sentences and choose the single best Settings page to \
            fix it. Always refer to the user's computer as "your computer". Never use em-dashes, technical error \
            codes, or raw IDs. Keep actionLabel to 2 or 3 words in sentence case.

            Allowed settingsPage values:
            \(destinations)
            """
    }

    /// Validates the on-device model reply against `SettingsLinks.pages` and Life's copy rules.
    private static func validate(_ raw: RawReply, fallback: ProviderDiagnosis) -> ProviderDiagnosis? {
        let summary = sanitizeCopy(raw.summary, maxLength: 220)
        guard !summary.isEmpty else { return nil }
        let requestedSlug = raw.settingsPage.trimmingCharacters(in: .whitespacesAndNewlines)
        let matched = allowedDestinations.first {
            $0.slug == requestedSlug && SettingsLinks.pages[$0.slug] != nil
        }
        let slug = matched?.slug ?? fallback.settingsSlug
        let rawLabel = sanitizeCopy(raw.actionLabel, maxLength: 32)
        let wordCount = rawLabel.split(whereSeparator: \.isWhitespace).count
        let label =
            (!rawLabel.isEmpty && wordCount <= 4)
            ? rawLabel : (matched?.defaultLabel ?? fallback.actionLabel)
        return ProviderDiagnosis(
            summary: summary,
            settingsSlug: slug,
            actionLabel: label,
            source: .appleFoundationModel
        )
    }

    private static func sanitizeCopy(_ text: String, maxLength: Int) -> String {
        let cleaned =
            text
            .replacingOccurrences(of: "—", with: ", ")
            .replacingOccurrences(of: "–", with: "-")
            .replacingOccurrences(of: "\n", with: " ")
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleaned.count > maxLength else { return cleaned }
        let prefix = cleaned.prefix(maxLength)
        if let lastSpace = prefix.lastIndex(of: " ") {
            return String(prefix[..<lastSpace]) + "…"
        }
        return String(prefix) + "…"
    }

    /// Runs Apple's on-device `SystemLanguageModel.default` with guided schema generation. Never uses Private Cloud Compute.
    private static let runAppleFoundationModel: ModelRunner = { instructions, prompt in
        #if canImport(FoundationModels)
            if #available(iOS 26.0, macOS 26.0, *) {
                guard case .available = SystemLanguageModel.default.availability else { return nil }
                let root = DynamicGenerationSchema(
                    name: "ProviderDiagnosisReply",
                    properties: [
                        DynamicGenerationSchema.Property(
                            name: "summary",
                            description:
                                "One or two short plain-English sentences explaining what went wrong and what to do.",
                            schema: DynamicGenerationSchema(type: String.self)),
                        DynamicGenerationSchema.Property(
                            name: "settingsPage",
                            description: "The single best Settings page slug to open.",
                            schema: DynamicGenerationSchema(name: "SettingsPage", anyOf: allowedSlugs)),
                        DynamicGenerationSchema.Property(
                            name: "actionLabel",
                            description: "Short 2 to 3 word button label in sentence case.",
                            schema: DynamicGenerationSchema(type: String.self)),
                    ])
                let schema = try GenerationSchema(root: root, dependencies: [])
                let session = LanguageModelSession(model: SystemLanguageModel.default, instructions: instructions)
                let content = try await session.respond(
                    to: prompt,
                    schema: schema,
                    options: GenerationOptions(temperature: 0)
                ).content
                return RawReply(
                    summary: try content.value(String.self, forProperty: "summary"),
                    settingsPage: try content.value(String.self, forProperty: "settingsPage"),
                    actionLabel: try content.value(String.self, forProperty: "actionLabel")
                )
            }
        #endif
        return nil
    }
}
