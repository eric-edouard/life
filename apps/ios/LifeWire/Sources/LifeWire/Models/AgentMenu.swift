/// A draft only. A setting write always uses one whole value from T3's current catalog.
public struct AgentMenu {
    private let choices: [Setting.Choice]
    public private(set) var account: String?
    public private(set) var model: String?
    public private(set) var selected: SettingValue?

    public init(choices: [Setting.Choice], value: SettingValue) {
        self.choices = choices
        if let current = choices.first(where: { $0.value == value }) {
            account = current.agent?.instanceId
            model = current.agent?.modelId
            selected = current.value
        }
    }

    public var accounts: [Setting.Choice] {
        var seen = Set<String>()
        return choices.filter { choice in
            guard let agent = choice.agent else { return choice.value == .null }
            return seen.insert(agent.instanceId).inserted
        }
    }

    public var models: [Setting.AgentOption] {
        var seen = Set<String>()
        return choices.compactMap(\.agent).filter { $0.instanceId == account && seen.insert($0.modelId).inserted }
    }

    public var efforts: [Setting.Choice] {
        guard let account, let model else { return [] }
        return choices.filter { $0.agent?.instanceId == account && $0.agent?.modelId == model }
    }

    public mutating func chooseAccount(_ id: String?) {
        account = id
        model = nil
        selected = id == nil && choices.contains(where: { $0.value == .null }) ? .null : nil
        if models.count == 1, let first = models.first { chooseModel(first.modelId) }
    }

    /// The account's own default model, even when it has one model alone.
    public mutating func chooseDefaultModel(of account: String) {
        (self.account, model, selected) = (account, nil, nil)
    }

    public mutating func chooseModel(_ id: String) {
        model = id
        selected = efforts.count == 1 ? efforts.first?.value : nil
    }

    public mutating func chooseEffort(_ value: SettingValue) {
        selected = efforts.first(where: { $0.value == value })?.value
    }
}
