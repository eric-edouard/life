import Foundation

/// What an AI setting picks: an account, and its model and options when he chose them. No model: the account's own.
public struct AISelection: Equatable, Sendable {
    public let instanceId: String
    public let model: String?
    private let whole: SettingValue

    /// `agentService.defaultSelection`'s value, or `roleSelections`', which holds Ask Life's under `main`.
    public init?(_ value: SettingValue) {
        guard case .record(let parts) = value else { return nil }
        if let main = parts["main"] {
            guard let own = AISelection(main) else { return nil }
            self = own
            return
        }
        guard let id = parts["instanceId"]?.text else { return nil }
        (instanceId, model, whole) = (id, parts["model"]?.text, value)
    }

    /// `account`'s own default model and effort.
    public static func account(_ id: String) -> SettingValue { .record(["instanceId": .string(id)]) }

    /// `selection` as Ask Life's own; null follows the agents'.
    public static func forAskLife(_ selection: SettingValue) -> SettingValue {
        guard case .record(let parts) = selection, parts["main"] == nil else { return selection }
        return .record(["main": selection])
    }

    /// "Claude, Opus, high effort", the parts he chose alone; without its account, "Opus, high effort".
    public func words(in choices: [Setting.Choice], withAccount: Bool = true) -> String {
        let mine = choices.compactMap(\.agent).filter { $0.instanceId == instanceId }
        let exact = choices.first { choice in choice.agent != nil && AISelection(choice.value)?.whole == whole }?.agent
        let account = mine.first?.account ?? instanceId
        let name = model.map { id in mine.first { $0.modelId == id }?.modelName ?? id }
        let parts = [withAccount ? account : nil, name, exact?.effort.map { "\($0.lowercased()) effort" }]
            .compactMap(\.self)
        return parts.isEmpty ? "Default model" : parts.joined(separator: ", ")
    }
}

extension Setting.AgentOption {
    /// The model alone: `model` may carry its list price after a dot.
    public var modelName: String { model.components(separatedBy: " · ")[0] }
}

extension AgentMenu {
    /// Opened on what is stored, a model or an effort he never chose left open.
    public init(choices: [Setting.Choice], stored: SettingValue) {
        self.init(choices: choices, value: stored)
        guard selected == nil, let held = AISelection(stored) else { return }
        chooseDefaultModel(of: held.instanceId)
        if let model = held.model { chooseModel(model) }
    }
}

extension AgentMenu {
    /// What Save writes: Life's own choice when the draft is one, else the account, with the model when he picked one.
    public var draft: SettingValue? {
        if let selected { return selected }
        guard let account else { return nil }
        var parts: [String: SettingValue] = ["instanceId": .string(account)]
        if let model { parts["model"] = .string(model) }
        return .record(parts)
    }
}

/// What each account starts with (`agentService.instanceDefaults`): one selection per account, without its id.
public struct AccountDefaults: Sendable {
    private let all: [String: SettingValue]

    public init(_ value: SettingValue) { if case .record(let all) = value { self.all = all } else { all = [:] } }

    public var accounts: [String] { all.keys.sorted() }

    /// `id`'s, as a whole selection; its account alone when he chose nothing.
    public func selection(of id: String) -> SettingValue {
        guard case .record(var own)? = all[id] else { return AISelection.account(id) }
        own["instanceId"] = .string(id)
        return .record(own)
    }

    /// The whole value with `id`'s replaced by `selection`; null once no account holds one.
    public func setting(_ id: String, to selection: SettingValue) -> SettingValue {
        var next = all
        if case .record(var own) = selection {
            own["instanceId"] = nil
            next[id] = own.isEmpty ? nil : .record(own)
        } else {
            next[id] = nil
        }
        return next.isEmpty ? .null : .record(next)
    }
}

extension Setting {
    /// The numbers its control takes; nil when it takes none.
    public var numbers: ClosedRange<Double>? {
        let (low, high): (Double, Double) =
            switch control {
            case .stepper(let min, let max): (Double(min ?? 0), Double(max ?? 999))
            case .number(let min, let max): (min ?? 0, max ?? 1_000_000)
            default: (1, 0)
            }
        return low <= high ? low...high : nil
    }
}
