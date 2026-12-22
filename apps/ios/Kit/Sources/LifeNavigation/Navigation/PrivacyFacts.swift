import LifeWire

/// A page of the Privacy area.
public enum PrivacyPart: Hashable, Sendable {
    case sources, otherSources, aboutYou, connectedApps, receipts, diagnostics
    case memoryAI, agentAI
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
    /// What keeps an on source from being read now.
    public let problem: String?

    /// On, hidden, or holding something from before: on Data sources. The rest are Other sources.
    public var isInUse: Bool { isOn || isHidden || holds != nil }

    /// Under its name; nil when Life reads it as it should.
    public var word: String? { !isOn ? "Off" : problem ?? (isHidden ? "Hidden" : nil) }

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
                isHidden: hidden.contains(id), problem: isOn ? integration.flatMap(problem) : nil)
        }
    }

    private static func problem(_ integration: Integration) -> String? {
        if integration.network != nil, integration.needsSignIn == true { return "Signed out" }
        return switch integration.state {
        case .broken: "Stopped"
        case .waitingOnUser: "Needs you"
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

    public var buildsMemory: Bool { if case .ai(let jobs) = kind { jobs.contains(.memory) } else { false } }
    public var runsAgents: Bool {
        switch kind {
        case .ai(let jobs): jobs.contains(.askLife) || jobs.contains(.agents)
        case .someAgents: true
        case .microsoft, .apple, .developer: false
        }
    }

    public static let speechKeys = ["voice.transcriber", "phone.dictation", "voice.heyLifeTranscriber"]
    public static let reportKeys = ["reporting.diagnostics", "reporting.analytics", "reporting.setup"]

    /// Everyone who receives something, and in words what Life couldn't read, so a gap is never drawn as nobody.
    public static func all(
        in view: SettingsView, overview: AIAccountsOverview?, agents: RegisteredAgents?
    ) -> (recipients: [DataRecipient], unknown: [String]) {
        var recipients = overview.map { ai($0) } ?? []
        var unknown = overview == nil ? ["your AI"] : []
        // One company is one recipient, whichever of his logins it works on.
        for id in otherAgents(view, agents) where !recipients.contains(where: { $0.id == id }) {
            let used = [overview?.askLife.instanceId, overview?.agents.instanceId]
            guard !used.contains(id) else { continue }
            let name = agents?.choices.label(of: id) ?? id
            guard !recipients.contains(where: { $0.name == name && $0.runsAgents }) else { continue }
            recipients.append(DataRecipient(id: id, name: name, kind: .someAgents, gets: "Some agents’ work"))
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
                    gets: speech.count == 1 ? speech[0] : "Some speech"))
        }
        recipients.append(DataRecipient(id: "apple", name: "Apple", kind: .apple, gets: "Alerts, Hey Life"))
        let reports = reportKeys.compactMap { view.setting($0) }.filter { !$0.isUnavailable }
        let on = reports.count { $0.value.isOn }
        if on > 0 {
            recipients.append(
                DataRecipient(
                    id: "developer", name: "Life’s developer", kind: .developer,
                    gets: on == reportKeys.count ? "Usage and diagnostics" : "Some diagnostics"))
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
            return DataRecipient(id: account.id, name: account.name, kind: .ai(account.jobs), gets: gets)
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

/// How long an AI keeps what it gets and how it is paid, only as far as Life knows.
public struct AITerms: Equatable, Sendable {
    public let kept: String
    public let price: String

    private static let plan = AITerms(kept: "Set by your plan", price: "Included in your plan")

    /// The memory's AI, by `engine`'s value: Life sends its text only to hosts that keep none, or on his subscription.
    public static func memory(engine: String?) -> AITerms {
        switch engine {
        case "claude", "codex": plan
        case "openrouter": AITerms(kept: "None", price: "Pay as you go")
        case "allmodels": AITerms(kept: "None", price: "Unknown")
        default: AITerms(kept: "Unknown", price: "Unknown")
        }
    }

    /// An agent account, by T3's driver.
    public static func agent(driver: String?) -> AITerms {
        ["claudeAgent", "codex"].contains(driver) ? plan : AITerms(kept: "Unknown", price: "Unknown")
    }
}
