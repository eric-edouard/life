import LifeWire

/// A page of the Privacy area.
public enum PrivacyPart: Hashable, Sendable {
    case sources, otherSources, aboutYou, connectedApps, receipts, diagnostics
    /// What one recipient of his data gets, by its id.
    case sharedWith(String)
}

/// One app or service Life can read, as Privacy draws it.
public struct DataSource: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    /// What Life has of it, in Life's words.
    public let holds: String?
    public let isOn: Bool
    public let isHidden: Bool
    /// What keeps an on source from being read now, or a messaging app he turned off that is also signed out.
    public let problem: String?

    public var product: KnownProduct? { KnownProduct(id: id) }

    /// On, hidden, or holding something from before: on Data sources. The rest are Other sources.
    public var isInUse: Bool { isOn || isHidden || holds != nil }

    /// Under its name; nil when Life reads it as it should.
    public var word: String? { problem ?? (!isOn ? "Off" : isHidden ? "Hidden" : nil) }

    /// The map's columns, 8 at most, in rows as even as they go: for each, the place of its last icon, where its line
    /// starts. A shorter last row leaves the last columns ending a row above.
    public static func mapColumns(_ count: Int) -> [Int] {
        guard count > 0 else { return [] }
        let rows = (count + 7) / 8
        let across = (count + rows - 1) / rows
        return (0..<across).map { count - 1 - (count - 1 - $0) % across }
    }

    /// Every source Life offers, in its order; nil when Life couldn't say which are on.
    public static func all(in view: SettingsView?, integrations: IntegrationList?) -> [DataSource]? {
        guard let setting = view?.setting("sources"), !setting.isUnavailable, let choices = setting.choices else {
            return nil
        }
        let hidden = HiddenSources.of(view?.setting(HiddenSources.key)?.value)
        return choices.compactMap { choice in
            guard let id = choice.value.text else { return nil }
            let integration = integrations?.all.first { $0.source == id || $0.network == id }
            let isOn = setting.value.items.contains(choice.value)
            return DataSource(
                id: id, name: choice.label, holds: integration?.holds ?? integration?.backfill, isOn: isOn,
                isHidden: hidden.contains(id), problem: integration.flatMap { problem($0, isOn: isOn) })
        }
    }

    private static func problem(_ integration: Integration, isOn: Bool) -> String? {
        if integration.network != nil, integration.needsSignIn == true { return "Signed out" }
        guard isOn else { return nil }
        return switch integration.state {
        case .broken, .waitingOnUser: "Needs attention"
        case .off, .connecting, .working, .unknown: nil
        }
    }
}

/// Someone outside his computer who receives some of his data now (SECURITY.md, "What leaves the Mac").
public struct DataRecipient: Identifiable, Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        /// An AI account, by what it does for him.
        case ai([AccountShare.Job])
        /// An AI account that runs some agents or projects only.
        case someAgents
        case microsoft, apple, developer
    }

    public let id: String
    public let name: String
    public let kind: Kind
    /// What it gets, in a few words.
    public let gets: String
    /// Nil for a company this app doesn't know.
    public let product: KnownProduct?

    public var buildsMemory: Bool { if case .ai(let jobs) = kind { jobs.contains(.memory) } else { false } }
    public var runsAgents: Bool {
        switch kind {
        case .ai(let jobs): jobs.contains(.askLife) || jobs.contains(.agents)
        case .someAgents: true
        case .microsoft, .apple, .developer: false
        }
    }

    private static let products = ["claude": "Claude", "claudeAgent": "Claude", "codex": "ChatGPT"]
    /// What to call an account Life has no name for: its maker's product, never its id.
    public static func product(ofAccount id: String) -> String { products[id] ?? "Another AI" }

    public static let speechKeys = ["voice.transcriber", "phone.dictation", "voice.heyLifeTranscriber"]
    public static let reportKeys = ["reporting.diagnostics", "reporting.analytics", "reporting.setup"]

    /// Everyone who receives something, and in words what Life couldn't read, so a gap is never drawn as nobody.
    public static func all(
        in view: SettingsView, overview: AIAccountsOverview?, agents: RegisteredAgents?
    ) -> (recipients: [DataRecipient], unknown: [String]) {
        var recipients = overview.map { ai($0) } ?? []
        var unknown = overview == nil ? ["your AI"] : []
        if view.setting("agentService.scopes")?.isUnavailable == true { unknown.append("AI for some projects") }
        // One company is one recipient, whichever of his logins it works on.
        for id in otherAgents(view, agents) where !recipients.contains(where: { $0.id == id }) {
            let used = [overview?.askLife.instanceId, overview?.agents.instanceId]
            guard !used.contains(id) else { continue }
            let label = agents?.choices.label(of: id) ?? id
            let name = label == id ? product(ofAccount: id) : label
            guard !recipients.contains(where: { $0.name == name && $0.runsAgents }) else { continue }
            recipients.append(
                DataRecipient(
                    id: id, name: name, kind: .someAgents, gets: "Some agents’ work",
                    product: overview?.product(ofAccount: id, named: name) ?? KnownProduct(id: id)))
        }
        let speech = speechShared(in: view)
        if speech.isEmpty {
            if speechKeys.contains(where: { view.setting($0)?.isUnavailable != false }) {
                unknown.append("speech to text")
            }
        } else {
            recipients.append(
                DataRecipient(
                    id: "microsoft", name: "Microsoft", kind: .microsoft,
                    gets: speech.count == 1 ? speech[0] : "Some speech", product: .microsoft))
        }
        recipients.append(
            DataRecipient(id: "apple", name: "Apple", kind: .apple, gets: "Alerts, Hey Life", product: .apple))
        let reports = reportKeys.compactMap { view.setting($0) }.filter { !$0.isUnavailable }
        let on = reports.count { $0.value.isOn }
        if on > 0 {
            recipients.append(
                DataRecipient(
                    id: "developer", name: "Life’s developer", kind: .developer,
                    gets: on == reportKeys.count ? "Usage and diagnostics" : "Some diagnostics", product: .life))
        }
        if reports.count < reportKeys.count { unknown.append("usage and diagnostics") }
        return (recipients, unknown)
    }

    /// The speech that goes to Microsoft; none when it all stays on his devices, or Life couldn't say.
    public static func speechShared(in view: SettingsView) -> [String] {
        func value(_ key: String) -> String? {
            view.setting(key).flatMap { $0.isUnavailable ? nil : $0.value.text }
        }
        let recordings: String? =
            switch value("voice.transcriber") {
            case "mai": "All recordings"
            case "hybrid": "Recordings in some languages"
            default: nil
            }
        return [
            recordings, value("phone.dictation") == "remote" ? "Dictation" : nil,
            value("voice.heyLifeTranscriber") == "mai" ? "“Hey Life” questions" : nil,
        ].compactMap(\.self)
    }

    private static func ai(_ overview: AIAccountsOverview) -> [DataRecipient] {
        var merged: [(id: String, name: String, jobs: [AccountShare.Job])] = []
        for share in AccountShare.of(overview, spending: nil) {
            if let same = merged.firstIndex(where: { $0.name == share.name }) {
                merged[same].jobs += share.jobs
            } else {
                merged.append((share.id, share.name, share.jobs))
            }
        }
        return merged.map { account in
            let gets =
                !account.jobs.contains(.memory)
                ? "Questions and tasks"
                : account.jobs == [.memory] ? "New messages, notes, talks" : "Messages, notes, questions"
            return DataRecipient(
                id: account.id, name: account.name, kind: .ai(account.jobs), gets: gets,
                product: overview.product(ofAccount: account.id, named: account.name))
        }
    }

    /// The accounts of agents and projects set apart from his usual one.
    private static func otherAgents(_ view: SettingsView, _ agents: RegisteredAgents?) -> [String] {
        var ids: [String] = []
        if let scopes = view.setting("agentService.scopes"), case .record(let all) = scopes.value {
            for key in all.keys.sorted() {
                guard case .record(let scope)? = all[key], case .record(let selection)? = scope["selection"],
                    let id = selection["instanceId"]?.text
                else { continue }
                ids.append(id)
            }
        }
        ids += (agents?.agents ?? []).filter { !$0.isOver && !$0.isStopped }.map(\.runtime)
        var seen: Set<String> = []
        return ids.filter { !$0.isEmpty && seen.insert($0).inserted }
    }
}

extension AIAccountsOverview {
    /// What an account is, by what runs it, else by its id (a signed-out one may not be listed), and only then by its
    /// name: his own name for it ("Work") says nothing.
    public func product(ofAccount id: String, named name: String) -> KnownProduct? {
        let runs = id == AccountShare.memoryID ? memory.engine : accounts?.first { $0.instanceId == id }?.driver
        return KnownProduct(id: runs) ?? KnownProduct(id: id) ?? KnownProduct(appName: name)
    }
}

extension KnownProduct {
    /// What an agent runs on: by the overview's driver of that account, else by its id, else by the account's name.
    public init?(runtime: String, choices: [AgentChoice], overview: AIAccountsOverview?) {
        let label = choices.label(of: runtime)
        let known = overview?.product(ofAccount: runtime, named: label) ?? Self(id: runtime) ?? Self(appName: label)
        guard let known else { return nil }
        self = known
    }
}
