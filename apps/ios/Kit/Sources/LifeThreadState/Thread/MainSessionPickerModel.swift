import Foundation
import LifeWire

/// Pure model/provider/thinking-effort selector state for the main thread top pill (Variant A).
/// Only exposes linked providers that actually have selectable models; hides the provider row when only one is linked;
/// treats Pi (`pi`) as a first-class provider alongside Claude, Codex, Antigravity, etc.
public struct MainSessionPickerModel: Equatable, Sendable {
    public struct Provider: Identifiable, Equatable, Sendable {
        public let id: String
        public let label: String
        public let driver: String?
    }

    public struct ModelChoice: Identifiable, Equatable, Sendable {
        public let id: String
        public let name: String
        public let isSelected: Bool
        /// True when this OpenRouter (`pi`) model may retain data and has not yet been accepted in Settings.
        public let requiresRetentionConsent: Bool
    }

    public struct EffortChoice: Identifiable, Equatable, Sendable {
        public let id: String
        public let label: String
        public let value: SettingValue
        /// `(index + 1) / count` so the top effort for this model always fills the speedometer.
        public let fraction: Double
        public let isSelected: Bool
    }

    public let setting: Setting?
    public let providers: [Provider]
    public let currentAccountId: String?
    public let currentModelId: String?
    public let currentEffortLabel: String?
    public let efforts: [EffortChoice]

    private let catalogChoices: [Setting.Choice]

    public var showsProviderSelector: Bool { providers.count > 1 }
    public var canSwitchModel: Bool {
        guard setting != nil else { return false }
        if providers.count > 1 { return true }
        guard let only = providers.first else { return false }
        return models(for: only.id).count > 1
    }

    /// Fraction `(i + 1) / n` for the currently active thinking level, or `nil` if this model has no thinking levels.
    public var currentEffortFraction: Double? {
        efforts.first(where: \.isSelected)?.fraction
    }

    public init(status: MainSessionStatus?, settings: SettingsView?) {
        let askLife = settings?.setting("agentService.roleSelections")
        let agentDefault = settings?.setting("agentService.defaultSelection")
        self.setting = askLife

        // Only non-null catalog choices with a real agent option represent linked, ready providers.
        let validChoices = (askLife?.choices ?? []).filter { $0.value != .null && $0.agent != nil }
        self.catalogChoices = validChoices

        let overviewAccounts = settings?.aiOverview?.accounts ?? []
        var seenProviders = Set<String>()
        var linked: [Provider] = []
        for choice in validChoices {
            guard let agent = choice.agent else { continue }
            guard seenProviders.insert(agent.instanceId).inserted else { continue }
            let driver =
                overviewAccounts.first(where: { $0.instanceId == agent.instanceId })?.driver
                ?? (agent.instanceId == "pi" ? "pi" : agent.instanceId)
            linked.append(Provider(id: agent.instanceId, label: agent.account, driver: driver))
        }
        self.providers = linked

        // Resolve the currently active (account, model, effort) from Ask Life's custom value,
        // falling back to Agents default selection, then live mainSession wire status.
        let exactAskLife = askLife.flatMap { s in
            s.value == .null ? nil : validChoices.first(where: { $0.value == s.value })
        }
        let defaultSelection = agentDefault.flatMap { AISelection($0.value) }
        let overviewAsk = settings?.aiOverview?.askLife

        let resolvedAccount: String? = {
            if let id = exactAskLife?.agent?.instanceId { return id }
            if let id = overviewAsk?.instanceId, linked.contains(where: { $0.id == id }) { return id }
            if let id = defaultSelection?.instanceId, linked.contains(where: { $0.id == id }) { return id }
            if let provider = status?.provider,
                let byDriver = linked.first(where: { $0.driver == provider || $0.id == provider })
            {
                return byDriver.id
            }
            return linked.first?.id
        }()
        self.currentAccountId = resolvedAccount

        let accountChoices = validChoices.filter { $0.agent?.instanceId == resolvedAccount }
        let liveModelName = status?.model?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedModel: String? = {
            if let modelId = exactAskLife?.agent?.modelId { return modelId }
            if let liveModelName, !liveModelName.isEmpty,
                let match = accountChoices.first(where: {
                    let full = $0.agent?.model
                    let base = full?.components(separatedBy: " · ").first
                    return full?.caseInsensitiveCompare(liveModelName) == .orderedSame
                        || base?.caseInsensitiveCompare(liveModelName) == .orderedSame
                        || $0.agent?.modelId.caseInsensitiveCompare(liveModelName) == .orderedSame
                })
            {
                return match.agent?.modelId
            }
            if let modelId = defaultSelection?.model,
                accountChoices.contains(where: { $0.agent?.modelId == modelId })
            {
                return modelId
            }
            return accountChoices.first?.agent?.modelId
        }()
        self.currentModelId = resolvedModel

        let liveEffort = status?.effort?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedEffort: String? = {
            if let e = exactAskLife?.agent?.effort, !e.isEmpty { return e }
            if let liveEffort, !liveEffort.isEmpty { return liveEffort }
            return nil
        }()
        self.currentEffortLabel = resolvedEffort

        // Build thinking effort choices for the current model.
        let rawModelChoices = accountChoices.filter { $0.agent?.modelId == resolvedModel }
        let explicitEfforts = rawModelChoices.filter {
            guard let e = $0.agent?.effort?.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
            return !e.isEmpty && e.caseInsensitiveCompare("Default") != .orderedSame
        }
        let total = explicitEfforts.count
        if total > 0 {
            self.efforts = explicitEfforts.enumerated().map { idx, choice in
                let label = choice.agent?.effort ?? ""
                let selected: Bool =
                    if let exactAskLife, choice.value == exactAskLife.value {
                        true
                    } else if let resolvedEffort {
                        label.caseInsensitiveCompare(resolvedEffort) == .orderedSame
                    } else {
                        false
                    }
                return EffortChoice(
                    id: "\(choice.agent?.instanceId ?? ""):\(choice.agent?.modelId ?? ""):\(label)",
                    label: label,
                    value: choice.value,
                    fraction: Double(idx + 1) / Double(total),
                    isSelected: selected
                )
            }
        } else {
            self.efforts = []
        }
    }

    public func models(for accountId: String) -> [ModelChoice] {
        var seen = Set<String>()
        var result: [ModelChoice] = []
        for choice in catalogChoices {
            guard let agent = choice.agent, agent.instanceId == accountId else { continue }
            guard seen.insert(agent.modelId).inserted else { continue }
            let needsConsent = agent.openRouterModel != nil && agent.retention != .nothing && !agent.isAccepted
            result.append(
                ModelChoice(
                    id: agent.modelId,
                    name: agent.model,
                    isSelected: accountId == currentAccountId && agent.modelId == currentModelId,
                    requiresRetentionConsent: needsConsent
                ))
        }
        return result
    }

    /// Returns the `askLifeAI` `SettingValue` for switching to `(accountId, modelId)`, keeping the current thinking
    /// effort label if the new model supports it, else preferring `"medium"`, else the model's first choice.
    /// Returns `nil` when the selected choice requires OpenRouter data-retention consent first.
    public func settingValue(forModel modelId: String, onAccount accountId: String) -> SettingValue? {
        let candidates = catalogChoices.filter {
            $0.agent?.instanceId == accountId && $0.agent?.modelId == modelId
        }
        guard !candidates.isEmpty else { return nil }
        let chosen: Setting.Choice
        if let currentEffortLabel,
            let sameEffort = candidates.first(where: {
                $0.agent?.effort?.caseInsensitiveCompare(currentEffortLabel) == .orderedSame
            })
        {
            chosen = sameEffort
        } else if let medium = candidates.first(where: {
            $0.agent?.effort?.caseInsensitiveCompare("medium") == .orderedSame
        }) {
            chosen = medium
        } else {
            chosen = candidates[0]
        }
        if let agent = chosen.agent, agent.openRouterModel != nil && agent.retention != .nothing && !agent.isAccepted {
            return nil
        }
        return chosen.value
    }
}
