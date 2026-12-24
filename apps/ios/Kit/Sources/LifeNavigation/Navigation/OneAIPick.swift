import LifeWire

/// The one AI everything runs on, and what a tap on its account, its thinking or its model sends.
public struct OneAIPick: Sendable {
    /// How hard it thinks, in three words. Other efforts stay in the exact model's menus.
    public enum Depth: String, CaseIterable, Sendable {
        case fast = "Fast"
        case normal = "Normal"
        case deep = "Deep"

        var effort: String {
            switch self {
            case .fast: "low"
            case .normal: "medium"
            case .deep: "high"
            }
        }
    }

    public let instanceId: String?
    private let choices: [Setting.Choice]
    private let accountDefaults: SettingValue
    private let held: Setting.AgentOption?
    private let model: String?

    /// `running` is the account Life says it runs on, for a choice never made.
    public init(choices: [Setting.Choice], value: SettingValue, accountDefaults: SettingValue, running: String?) {
        let selection = AISelection(value)
        (self.choices, self.accountDefaults) = (choices, accountDefaults)
        instanceId = selection?.instanceId ?? running
        model = selection?.model
        held = choices.first { $0.value == value }?.agent
    }

    /// The model's own choices, the account's first model standing for one never named.
    private func options(on id: String?, model: String?) -> [Setting.Choice] {
        let mine = choices.filter { $0.agent?.instanceId == id }
        let chosen = model ?? mine.first?.agent?.modelId
        return mine.filter { $0.agent?.modelId == chosen }
    }

    private static func option(_ effort: String, in options: [Setting.Choice]) -> SettingValue? {
        options.first { $0.agent?.effort?.lowercased() == effort.lowercased() }?.value
    }

    public var depths: [Depth] {
        let options = options(on: instanceId, model: model)
        return Depth.allCases.filter { Self.option($0.effort, in: options) != nil }
    }

    public var depth: Depth? {
        held?.effort.flatMap { effort in Depth.allCases.first { $0.effort == effort.lowercased() } }
    }

    public func value(at depth: Depth) -> SettingValue? {
        Self.option(depth.effort, in: options(on: instanceId, model: model))
    }

    /// Another model of the same account, thinking as hard where it can.
    public func value(model id: String) -> SettingValue? {
        value(among: options(on: instanceId, model: id))
    }

    /// Everything moved to `id`: his own default for it, else its first model, thinking as hard as now.
    public func value(onAccount id: String) -> SettingValue {
        let own = AccountDefaults(accountDefaults).selection(of: id)
        if own != AISelection.account(id) { return own }
        return value(among: options(on: id, model: nil)) ?? AISelection.account(id)
    }

    private func value(among options: [Setting.Choice]) -> SettingValue? {
        held?.effort.flatMap { Self.option($0, in: options) }
            ?? Self.option(Depth.normal.effort, in: options)
            ?? options.first?.value
    }
}
