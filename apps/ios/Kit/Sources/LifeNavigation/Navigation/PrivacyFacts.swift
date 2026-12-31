import LifeWire

/// A page of the Privacy area.
public enum PrivacyPart: Hashable, Sendable {
    case sources, googleAccounts, otherSources, aboutYou, connectedApps, receipts, diagnostics, hidden
    /// One Google account Life uses, as the list showed it.
    case googleAccount(GoogleAccount)
    /// What one recipient of his data gets, by its id.
    case sharedWith(String)
    /// Whose Life can ask his; one of them, and what the two asked each other, by its id.
    case connectedLives
    case connectedLife(String)
    case connectedLifeHistory(String)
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
    /// Optional server-sent appearance for external plugin sources.
    public let appearance: IntegrationAppearance?

    public var product: KnownProduct? { KnownProduct(id: id) }

    /// On, hidden, or holding something from before: on Data sources. The rest are Other sources.
    public var isInUse: Bool { isOn || isHidden || holds != nil }

    /// Under its name; nil when Life reads it as it should.
    public var word: String? { problem ?? (!isOn ? "Off" : isHidden ? "Hidden" : nil) }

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
                isHidden: hidden.contains(id), problem: integration.flatMap { problem($0, isOn: isOn) },
                appearance: integration?.appearance)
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
        /// The memory's AI, which some agents or projects run on too.
        case memoryAndSomeAgents
        case microsoft, apple, developer
    }

    public let id: String
    public let name: String
    public let kind: Kind
    /// What it gets, in a few words.
    public let gets: String
    /// Nil for a company this app doesn't know.
    public let product: KnownProduct?
    /// It reads his older history and what he imports.
    public let readsHistory: Bool
    /// It draws the portraits on people's pages.
    public let drawsPortraits: Bool

    public init(
        id: String, name: String, kind: Kind, gets: String, product: KnownProduct?,
        readsHistory: Bool = false, drawsPortraits: Bool = false
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.gets = gets
        self.product = product
        self.readsHistory = readsHistory
        self.drawsPortraits = drawsPortraits
    }

    public var buildsMemory: Bool {
        switch kind {
        case .ai(let jobs): jobs.contains(.memory)
        case .memoryAndSomeAgents: true
        case .someAgents, .microsoft, .apple, .developer: false
        }
    }
    public var runsAgents: Bool {
        switch kind {
        case .ai(let jobs): jobs.contains(.askLife) || jobs.contains(.agents)
        case .someAgents, .memoryAndSomeAgents: true
        case .microsoft, .apple, .developer: false
        }
    }

    private static let names: [KnownProduct: String] = [
        .claude: "Claude", .chatgpt: "ChatGPT", .openRouter: "OpenRouter", .antigravity: "Antigravity",
        .cursor: "Cursor", .openCode: "OpenCode", .pi: "Pi", .kiro: "Kiro", .grok: "Grok", .gemini: "Gemini",
    ]
    /// What to call an account Life has no name for: its maker's product, never its id.
    public static func product(ofAccount id: String) -> String {
        KnownProduct(id: id).flatMap { names[$0] } ?? "Another AI"
    }

    /// Who really receives what an account is sent, by what runs it and never by its name: he may call a Codex account
    /// "Claude". Nil when this app can't tell, and for OpenCode and Pi, which pass it on to any company he set: such an
    /// account is a recipient of its own.
    private static func company(ofAccount id: String, in overview: AIAccountsOverview?) -> KnownProduct? {
        let runner = overview?.runner(ofAccount: id) ?? KnownProduct(id: id)
        return runner == .openCode || runner == .pi ? nil : runner
    }

    public static let speechKeys = ["voice.transcriber", "voice.heyLifeTranscriber"]
    public static let reportKeys = ["reporting.diagnostics", "reporting.analytics", "reporting.setup"]
    /// Who reads his older history and imports where he picked one; not picked, the memory's own AI.
    public static let historyKey = "backfillEngine"
    /// Who draws the portraits where he picked one: only Claude does. Not picked, only a memory on Claude draws them.
    public static let portraitsKey = "portraitEngine"

    /// Everyone who receives something, and in words what Life couldn't read, so a gap is never drawn as nobody.
    public static func all(
        in view: SettingsView, overview: AIAccountsOverview?, agents: RegisteredAgents?
    ) -> (recipients: [DataRecipient], unknown: [String]) {
        var recipients = overview.map { ai($0) } ?? []
        var unknown = overview == nil ? ["your AI"] : []
        if view.setting("agentService.scopes")?.isUnavailable == true { unknown.append("AI for some projects") }
        // One company is one recipient, whichever of his logins it works on and whatever he calls them.
        for id in otherAgents(view, agents) where !recipients.contains(where: { $0.id == id }) {
            let used = [overview?.askLife.instanceId, overview?.agents.instanceId]
            guard !used.contains(id) else { continue }
            let label = agents?.choices.label(of: id) ?? id
            let company = company(ofAccount: id, in: overview)
            if let company,
                let same = recipients.firstIndex(where: { self.company(ofAccount: $0.id, in: overview) == company })
            {
                let known = recipients[same]
                if !known.runsAgents {
                    recipients[same] = DataRecipient(
                        id: known.id, name: known.name, kind: .memoryAndSomeAgents,
                        gets: "Messages, notes, some agents’ work", product: known.product)
                }
                continue
            }
            let name = company.flatMap { names[$0] } ?? (label == id ? product(ofAccount: id) : label)
            recipients.append(
                DataRecipient(
                    id: id, name: name, kind: .someAgents, gets: "Some agents’ work",
                    product: overview?.product(ofAccount: id, named: name) ?? KnownProduct(id: id)))
        }
        if let historySetting = view.setting(historyKey), historySetting.isUnavailable {
            unknown.append("AI for older history")
        } else if let engine = view.setting(historyKey)?.value.text ?? overview?.memory.engine {
            addHistory(engine, to: &recipients, in: view, overview: overview)
        }
        if let portraitSetting = view.setting(portraitsKey), portraitSetting.isUnavailable {
            unknown.append("AI for portraits")
        }
        // With no Histories none is drawn; unread, they count as on.
        let historiesOn = view.setting("personal.histories")?.value != .null
        let portraitEngine = view.setting(portraitsKey).flatMap { $0.isUnavailable ? nil : $0.value.text }
        if historiesOn, portraitEngine == "claude" || overview?.memory.engine == "claude" {
            if let claude = recipients.firstIndex(where: { company(ofAccount: $0.id, in: overview) == .claude }) {
                let existing = recipients[claude]
                recipients[claude] = DataRecipient(
                    id: existing.id, name: existing.name, kind: existing.kind, gets: existing.gets,
                    product: existing.product, readsHistory: existing.readsHistory, drawsPortraits: true)
            } else {
                recipients.append(
                    DataRecipient(
                        id: "claude", name: "Claude", kind: .ai([]), gets: "People, for their portraits",
                        product: .claude, drawsPortraits: true))
            }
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

    /// What an AI never gets. Speech on its way to Microsoft passes through OpenRouter, so recordings are named only
    /// where every choice of speech was read and keeps them home. Nil for one that runs agents: they can read anything.
    public static func notShared(with recipient: DataRecipient, in view: SettingsView) -> String? {
        if recipient.runsAgents { return nil }
        let mayCarrySpeech =
            recipient.product == .openRouter
            && (!speechShared(in: view).isEmpty || speechKeys.contains { view.setting($0)?.isUnavailable != false })
        return mayCarrySpeech
            ? "The pictures in your photo library" : "Recordings, and the pictures in your photo library"
    }

    /// `engine` reads his older history: one more thing its company receives, or a recipient of its own.
    private static func addHistory(
        _ engine: String, to recipients: inout [DataRecipient], in view: SettingsView, overview: AIAccountsOverview?
    ) {
        let product = KnownProduct(id: engine)
        let same = recipients.firstIndex {
            $0.buildsMemory
                ? overview?.memory.engine == engine
                : product != nil && company(ofAccount: $0.id, in: overview) == product
        }
        if let same {
            let existing = recipients[same]
            let lowered = existing.gets.prefix(1).lowercased() + existing.gets.dropFirst()
            let gets = existing.buildsMemory ? existing.gets : "Older messages, \(lowered)"
            recipients[same] = DataRecipient(
                id: existing.id, name: existing.name, kind: existing.kind, gets: gets,
                product: existing.product, readsHistory: true, drawsPortraits: existing.drawsPortraits)
        } else {
            let name =
                product.flatMap { names[$0] }
                ?? view.setting(historyKey)?.choices?.first { $0.value.text == engine }?.label
                ?? "Another AI"
            recipients.append(
                DataRecipient(
                    id: engine, name: name, kind: .ai([]), gets: "Older messages and imports",
                    product: product, readsHistory: true))
        }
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
            recordings, value("voice.heyLifeTranscriber") == "mai" ? "“Hey Life” questions" : nil,
        ].compactMap(\.self)
    }

    /// What Microsoft gets, then what it never does. A cloud choice for transcripts takes chat voice notes too.
    public static func microsoftShared(in view: SettingsView) -> (received: [String], notShared: String) {
        let transcriber = view.setting("voice.transcriber").flatMap { $0.isUnavailable ? nil : $0.value.text }
        let hearsChats = transcriber == "mai" || transcriber == "hybrid"
        let received =
            speechShared(in: view)
            + (hearsChats ? ["Voice messages in your chats"] : [])
            + ["Your custom words, so names are spelled right"]
        return (received, hearsChats ? "Your written messages and notes" : "Your messages and notes")
    }

    /// What the memory's AI gets of the phone's health and photos, for the sources that are on: never an image.
    public static func memoryFromPhone(in view: SettingsView) -> String? {
        guard let setting = view.setting("sources"), !setting.isUnavailable else { return nil }
        let on = Set(setting.value.items.compactMap(\.text))
        switch (on.contains("apple-health"), on.contains("photos")) {
        case (true, true): return "Sleep and workouts, and your photos’ places, dates, words and names"
        case (true, false): return "Sleep and workouts"
        case (false, true): return "Your photos’ places, dates, words and names"
        case (false, false): return nil
        }
    }

    private static func ai(_ overview: AIAccountsOverview) -> [DataRecipient] {
        var merged: [(id: String, name: String, jobs: [AccountShare.Job])] = []
        for share in AccountShare.of(overview, spending: nil) {
            let company = company(ofAccount: share.id, in: overview)
            if let company,
                let same = merged.firstIndex(where: { self.company(ofAccount: $0.id, in: overview) == company })
            {
                merged[same].jobs += share.jobs
            } else {
                merged.append((share.id, company.flatMap { names[$0] } ?? share.name, share.jobs))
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
    /// What runs an account, by its driver, else by its id: a signed-out one may not be listed.
    func runner(ofAccount id: String) -> KnownProduct? {
        let runs = id == AccountShare.memoryID ? memory.engine : accounts?.first { $0.instanceId == id }?.driver
        return KnownProduct(id: runs) ?? KnownProduct(id: id)
    }

    /// What an account is, by what runs it, and only then by its name: his own name for it ("Work") says nothing.
    public func product(ofAccount id: String, named name: String) -> KnownProduct? {
        runner(ofAccount: id) ?? KnownProduct(appName: name)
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
