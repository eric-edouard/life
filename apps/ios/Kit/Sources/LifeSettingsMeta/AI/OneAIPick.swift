import LifeWire

/// The one AI everything runs on, and what a tap on its account or its model sends.
public struct OneAIPick: Sendable {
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
            ?? Self.option("medium", in: options)
            ?? options.first?.value
    }
}
