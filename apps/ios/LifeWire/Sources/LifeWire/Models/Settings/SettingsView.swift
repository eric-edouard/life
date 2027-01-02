import Foundation
import Wire

/// Life's answer to `read_settings`: the sections in the screen's order, every setting, and the parts beside them
/// (`SettingsParts.swift`), each none when the read is narrowed to a section or key that leaves it out.
public struct SettingsView: Decodable, Sendable, Equatable, ParsedRead, NamesParties, VersionedRead {
    public let version: String?
    public let analyticsSince: Int64?
    public let diagnosticsSince: Int64?
    public let reportingUnanswered: Bool?
    public let aiOverview: AIAccountsOverview?
    public let openRouterModels: [OpenRouterCatalogModel]?
    public let openRouterPauses: [OpenRouterPause]?
    public let automation: Automation?
    public let yesterday: YesterdayNotifications?
    public let myConversationsNeeds: String?
    /// His areas and projects, which AI by project picks from; nil from a computer that sends no names.
    public let agentScopes: [AgentScopeName]?

    public struct Section: Decodable, Hashable, Sendable, Identifiable {
        public let id: String
        public let title: String
    }

    public struct PluginSummary: Decodable, Hashable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let description: String?
        public let appearance: IntegrationAppearance?
        public let capabilities: [String]?
        public let error: String?
        public let isEnabled: Bool
        public let isPendingApproval: Bool
        public let missingSecrets: [String]?
        public let needsApproval: Bool?
        public let reads: [String]?
        public let talksTo: [String]?

        public init(
            id: String, name: String, description: String? = nil, appearance: IntegrationAppearance? = nil,
            capabilities: [String]? = nil, error: String? = nil,
            isEnabled: Bool, isPendingApproval: Bool = false,
            missingSecrets: [String]? = nil, needsApproval: Bool? = nil,
            reads: [String]? = nil, talksTo: [String]? = nil
        ) {
            self.id = id
            self.name = name
            self.description = description
            self.appearance = appearance
            self.capabilities = capabilities
            self.error = error
            self.isEnabled = isEnabled
            self.isPendingApproval = isPendingApproval
            self.missingSecrets = missingSecrets
            self.needsApproval = needsApproval
            self.reads = reads
            self.talksTo = talksTo
        }
    }

    public let sections: [Section]
    public let settings: [Setting]
    public let plugins: [PluginSummary]
    /// The voices he can talk with live; empty from a read of other settings.
    public let liveVoice: [LiveVoiceProvider]
    public let macSteps: [MacStep]
    public let macStepWords: MacStepWords?
    /// Nil from a narrowed read.
    public let setupSteps: [ListedSetupStep]?
    public let pairedApps: [PairedApp]
    /// Where an assistant (Claude, ChatGPT, any MCP client) adds Life: the connector's `/mcp` on its web address. Nil
    /// while only his computer reaches it, or outside Devices and pairing.
    public let connectorAddress: URL?
    /// When the pairing code still waiting to be typed runs out; nil when there is none.
    public let openPairingExpiresAt: Date?
    /// The same of a code that too many wrong tries ended early.
    public let lockedPairingExpiresAt: Date?
    /// The same of the code last used, however long ago.
    public let usedPairingExpiresAt: Date?
    public let profile: ProfileSummary?
    /// What this computer looks like on the phone (`host/platform/computer-mac.ts`); nil outside Your Mac.
    public struct StorageEncryption: Decodable, Equatable, Sendable {
        public let state: String
        public let reason: String?
        public let mac: Bool?
        public let canEncrypt: Bool?
        /// Encrypted, but the Mac shows a password window after each restart until the phone approves once.
        public let asksAtRestart: Bool?
        /// Why this computer can never encrypt, in the words to show.
        public let cannotEncrypt: String?
        public let swappedAt: Int64?
        public let originalBytes: Int64?
        public let missingBytes: Int64?
        public let failed: Bool?
    }
    public let storageEncryption: StorageEncryption?
    public let hostComputer: HostComputer?

    /// `read_settings`' `hostComputer`.
    public struct HostComputer: Codable, Sendable, Equatable {
        public enum Shape: String, Codable, UnknownTolerant, Sendable { case laptop, mini, unknown }

        public let shape: Shape
        /// Nil when unknown; false on a Mac mini with no screen attached.
        public let hasScreen: Bool?

        public init(shape: Shape, hasScreen: Bool? = nil) {
            (self.shape, self.hasScreen) = (shape, hasScreen)
        }
    }

    /// What never sleep is doing on his computer now (Your Mac's live line); nil outside that section.
    public let hostPower: HostPower?

    /// `read_settings`' `hostPower` (`readHostPower`, `host/platform/never-sleep.ts`).
    public struct HostPower: Decodable, Sendable, Equatable {
        /// `on`, `off`, `battery`, `heat`, `pluggedIn`, `unplugged` or `stillHeld`.
        public let state: String
        public let isHeld: Bool
        public let isOnBattery: Bool?
        public let battery: Int?
        public let isPluggedInOnly: Bool?
        public let hasBattery: Bool?

        public var offersClosedLid: Bool { isPluggedInOnly == true && hasBattery == true }
    }

    /// Screen lock and still capability on his computer (macOS and Windows); nil outside Your Mac/computer.
    public let hostScreen: HostScreen?

    /// `read_settings`' `hostScreen` (`readDefaultHost`, `host/setup/settings-view.ts`).
    public struct HostScreen: Decodable, Sendable, Equatable {
        /// Nil: the computer couldn't read it. Only an explicit false is open.
        public let isLocked: Bool?
        /// Whether this host can take screen stills (`life-screen still`).
        public let givesStills: Bool

        public init(isLocked: Bool? = nil, givesStills: Bool = false) {
            (self.isLocked, self.givesStills) = (isLocked, givesStills)
        }
    }

    /// What unlock from iPhone holds on his Mac now; nil outside Your Mac or on Windows.
    public let hostUnlock: HostUnlock?

    /// `read_settings`' `hostUnlock` (`readUnlock`, `host/platform/unlock-mac.ts`).
    public struct HostUnlock: Decodable, Sendable, Equatable {
        /// Nil: the computer couldn't read it. Only an explicit false is open.
        public let isLocked: Bool?
    }

    /// Mac local speech model consent & download status; nil on Windows or when not applicable.
    public let speechModels: SpeechModelsState?

    /// `read_settings`' `speechModels` (`readVoiceRecognition`, `host/processes/voice-recognition.ts`).
    public struct SpeechModelsState: Decodable, Sendable, Equatable {
        public let state: String
        public let mode: String?
        public let downloadBytes: Int?
        public let requiredFreeGb: Int?
        public let line: String?
        public let percent: Int?
        public let reason: String?

        public init(
            state: String, mode: String? = nil, downloadBytes: Int? = nil, requiredFreeGb: Int? = nil,
            line: String? = nil, percent: Int? = nil, reason: String? = nil
        ) {
            self.state = state
            self.mode = mode
            self.downloadBytes = downloadBytes
            self.requiredFreeGb = requiredFreeGb
            self.line = line
            self.percent = percent
            self.reason = reason
        }
    }

    /// What Computer alerts draws; nil from a read without it.
    public let nightlyReport: NightlyReport?

    /// Reversible Hide in Life summary (`Settings → Privacy → Hidden`, V10); nil from older hosts or narrowed reads.
    public let hiddenInLife: HiddenInLife?

    /// Who and what has a notification sound of its own (Settings > Sounds); nil from a narrowed read.
    public let ownSounds: OwnSounds?

    /// The people, chats and messaging apps with their own sound: a sound's id, or `default`.
    public struct OwnSounds: Decodable, Sendable, Equatable {
        public struct Person: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { ref }
            public let ref: String
            public let name: String
            public let partyKind: Party.Kind?
            public let picture: Party.Picture?
            public let sound: String
        }

        public struct Chat: Decodable, Sendable, Equatable, Identifiable {
            public var id: ChatRef { ref }
            public let ref: ChatRef
            public let name: String
            public let source: String
            public let isGroup: Bool
            public let partyKind: Party.Kind?
            public let picture: Party.Picture?
            public let sound: String
        }

        public let people: [Person]
        public let chats: [Chat]
        /// By messaging app (`whatsapp`).
        public let sources: [String: String]
    }

    /// People, chats and matters currently hidden in Life (never shown on the parent Settings or Privacy page).
    public struct HiddenInLife: Decodable, Sendable, Equatable {
        public struct Picture: Decodable, Sendable, Equatable {
            public let id: String
            public init(id: String) { self.id = id }
        }

        public struct Person: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { ref }
            public let ref: String
            public let name: String
            public let partyKind: Party.Kind?
            public let picture: Picture?
            public let waitingCount: Int

            public init(
                ref: String, name: String, partyKind: Party.Kind? = nil, picture: Picture? = nil, waitingCount: Int = 0
            ) {
                (self.ref, self.name, self.partyKind, self.picture, self.waitingCount) =
                    (ref, name, partyKind, picture, waitingCount)
            }
        }

        public struct Chat: Decodable, Sendable, Equatable, Identifiable {
            public var id: String { ref }
            public let ref: String
            public let name: String
            public let source: String
            public let isGroup: Bool
            public let partyKind: Party.Kind?
            public let picture: Picture?
            public let waitingCount: Int

            public init(
                ref: String, name: String, source: String, isGroup: Bool = false, partyKind: Party.Kind? = nil,
                picture: Picture? = nil, waitingCount: Int = 0
            ) {
                (self.ref, self.name, self.source, self.isGroup, self.partyKind, self.picture, self.waitingCount) =
                    (ref, name, source, isGroup, partyKind, picture, waitingCount)
            }
        }

        public struct Matter: Decodable, Sendable, Equatable, Identifiable {
            public let id: String
            public let name: String
            public let waitingCount: Int

            public init(id: String, name: String, waitingCount: Int = 0) {
                (self.id, self.name, self.waitingCount) = (id, name, waitingCount)
            }
        }

        public let people: [Person]
        public let chats: [Chat]
        public let matters: [Matter]
        /// Matter IDs implicitly hidden because they are linked to a hidden person (separate from explicit `matters`).
        public let affectedMatters: [String]

        private enum CodingKeys: String, CodingKey {
            case people, chats, matters, affectedMatters
        }

        public init(
            people: [Person] = [], chats: [Chat] = [], matters: [Matter] = [], affectedMatters: [String] = []
        ) {
            (self.people, self.chats, self.matters, self.affectedMatters) = (people, chats, matters, affectedMatters)
        }

        public init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            people = try c.decodeIfPresent([Person].self, forKey: .people) ?? []
            chats = try c.decodeIfPresent([Chat].self, forKey: .chats) ?? []
            matters = try c.decodeIfPresent([Matter].self, forKey: .matters) ?? []
            affectedMatters = try c.decodeIfPresent([String].self, forKey: .affectedMatters) ?? []
        }

        public var isEmpty: Bool { people.isEmpty && chats.isEmpty && matters.isEmpty && affectedMatters.isEmpty }
        public var personRefs: Set<String> { Set(people.map(\.ref)) }
        public var chatRefs: Set<String> { Set(chats.map(\.ref)) }
        /// Explicitly hidden matter IDs (shown in Settings → Privacy → Hidden and on a matter's own Hide/Show control).
        public var matterIDs: Set<String> { Set(matters.map(\.id)) }
        /// Explicit hidden matters plus matters linked to hidden people (`affectedMatters`).
        public var allHiddenMatterIDs: Set<String> { Set(matters.map(\.id)).union(affectedMatters) }
        /// Cached picture IDs of hidden people and chats, for cache eviction.
        public var pictureIDs: Set<String> {
            Set(people.compactMap(\.picture?.id) + chats.compactMap(\.picture?.id))
        }

        /// Returns a copy guaranteed to include `target` (used as fallback during hide if a settings refresh fails).
        public func including(_ target: HiddenInLifeTarget) -> Self {
            switch target {
            case .person(let ref, let name):
                guard !personRefs.contains(ref) else { return self }
                return Self(
                    people: people + [Person(ref: ref, name: name)],
                    chats: chats, matters: matters, affectedMatters: affectedMatters)
            case .chat(let ref, let name):
                guard !chatRefs.contains(ref.description) else { return self }
                return Self(
                    people: people,
                    chats: chats + [Chat(ref: ref.description, name: name, source: ref.source)],
                    matters: matters, affectedMatters: affectedMatters)
            case .matter(let id, let name):
                guard !matterIDs.contains(id) else { return self }
                return Self(
                    people: people, chats: chats,
                    matters: matters + [Matter(id: id, name: name)],
                    affectedMatters: affectedMatters)
            }
        }

        /// Whether a ref (`person:...`, `chat:...`, `matter_...`) is hidden directly or via `affectedMatters`.
        public func hides(ref: String) -> Bool {
            guard !isEmpty else { return false }
            return personRefs.contains(ref) || allHiddenMatterIDs.contains(ref) || chatRefs.contains(ref)
        }

        /// Whether a matter ID is hidden explicitly or linked to a hidden person (`affectedMatters`).
        public func hides(matterID: String) -> Bool {
            allHiddenMatterIDs.contains(matterID)
        }

        /// Whether a card belongs to any hidden person, chat, or matter (including `affectedMatters`).
        public func hides(card: RequestForOwner) -> Bool {
            guard !isEmpty else { return false }
            let hiddenPeople = personRefs
            let hiddenChats = chatRefs
            let hiddenMatters = allHiddenMatterIDs
            if let matterID = card.matter?.id, hiddenMatters.contains(matterID) { return true }
            if let partyRef = card.matter?.onlyParty?.ref, hiddenPeople.contains(partyRef) { return true }
            if (card.onMatters ?? []).contains(where: { hiddenMatters.contains($0.id) }) { return true }
            if (card.ridesOn?.matterIds ?? []).contains(where: { hiddenMatters.contains($0) }) { return true }
            if let partyRef = card.networkIdentity?.party?.ref, hiddenPeople.contains(partyRef) { return true }
            if let mailRef = card.mailParty?.ref, hiddenPeople.contains(mailRef) { return true }
            if let chatRef = card.chatPage?.chatRef?.description, hiddenChats.contains(chatRef) { return true }
            if let personRef = card.chatPage?.person, hiddenPeople.contains(personRef) { return true }
            if let subject = card.subject, hides(ref: subject) { return true }
            if card.likelyPeople.contains(where: { hiddenPeople.contains($0.ref) }) { return true }
            if (card.suggestedPeople ?? []).contains(where: { hiddenPeople.contains($0.ref) }) { return true }
            if (card.voiceGuesses ?? []).contains(where: { hiddenPeople.contains($0.person.ref) }) { return true }
            return false
        }

        /// Whether a single chat is hidden: canonical `read_settings` wins once loaded, falling back to `loadedMark`
        /// only before settings load.
        public static func isChatHidden(_ canonical: Self?, ref: ChatRef, loadedMark: Bool) -> Bool {
            canonical.map { $0.chatRefs.contains(ref.description) } ?? loadedMark
        }

        /// Whether a person is hidden: canonical `read_settings` wins once loaded, falling back to `loadedMark` only
        /// before settings load.
        public static func isPersonHidden(_ canonical: Self?, ref: String, loadedMark: Bool) -> Bool {
            canonical.map { $0.personRefs.contains(ref) } ?? loadedMark
        }

        /// Whether a chat target is hidden (directly or via its 1:1 person): canonical `read_settings` overrides stale
        /// loaded flags after unhide while still using loaded chat metadata to identify the chat's person.
        public static func isChatTargetHidden(
            _ canonical: Self?,
            target: ChatPageTarget,
            loadedChat: ChatPageChat? = nil,
            heldRowPerson: String? = nil
        ) -> Bool {
            if let canonical {
                let hiddenPeople = canonical.personRefs
                let hiddenChats = canonical.chatRefs
                if let person = loadedChat?.person, hiddenPeople.contains(person) { return true }
                if let notify = loadedChat?.personNotify, hiddenPeople.contains(notify.person) { return true }
                if loadedChat?.merged?.contains(where: { hiddenChats.contains($0.ref.description) }) == true {
                    return true
                }
                switch target {
                case .chat(let ref):
                    if hiddenChats.contains(ref.description) { return true }
                    if let heldRowPerson, hiddenPeople.contains(heldRowPerson) { return true }
                    return false
                case .person(let ref):
                    return hiddenPeople.contains(ref)
                }
            }
            return loadedChat?.marks.hiddenInLife == true || loadedChat?.personNotify?.hiddenInLife == true
        }

        /// Whether a running or finished worker turn belongs to a hidden or person-linked matter.
        public func hides(work: AgentWork) -> Bool {
            work.matter.map(allHiddenMatterIDs.contains) == true
        }

        /// Running agent work visible on badges/widgets (never includes hidden or person-linked matters).
        public func visibleRunningWork(in work: AgentWorkNow) -> [AgentWork] {
            work.running.filter { !hides(work: $0) }
        }

        /// Whether a thread entry references a hidden matter (explicit or person-linked) or hidden subject ref.
        public func hides(entryMatter: String?, handedMatters: [String] = [], refs: [String] = []) -> Bool {
            guard !isEmpty else { return false }
            let hiddenMatters = allHiddenMatterIDs
            if let entryMatter, hiddenMatters.contains(entryMatter) { return true }
            if handedMatters.contains(where: { hiddenMatters.contains($0) }) { return true }
            if refs.contains(where: { hides(ref: $0) }) { return true }
            return false
        }

        /// Immutable metadata of a thread entry used to evaluate delivered/incoming notifications off-actor.
        public struct EntryLink: Sendable, Equatable {
            public let matter: String?
            public let handedMatters: [String]
            public let refs: [String]

            public init(matter: String? = nil, handedMatters: [String] = [], refs: [String] = []) {
                (self.matter, self.handedMatters, self.refs) = (matter, handedMatters, refs)
            }
        }

        /// Whether a notification belongs to any hidden subject (never relaxed by temporary reveal).
        public func hidesNotification(
            route: NotificationRoute?,
            userInfo: [AnyHashable: Any],
            cardsByRef: [String: RequestForOwner] = [:],
            cardsByPushId: [String: RequestForOwner] = [:],
            entriesById: [Int: EntryLink] = [:]
        ) -> Bool {
            guard !isEmpty else { return false }
            if let card = OwnerRequestNotification.card(in: userInfo), hides(card: card) {
                return true
            }
            if let chat = userInfo["chat"] as? String, chatRefs.contains(chat) { return true }
            if let chat = userInfo[ChatMessageNotification.chatRefKey] as? String, chatRefs.contains(chat) {
                return true
            }
            if let person = userInfo["person"] as? String, personRefs.contains(person) { return true }
            if let matter = userInfo["matter"] as? String, allHiddenMatterIDs.contains(matter) { return true }
            if case .chatMessage(_, let chatRef, _, _)? = route, let chatRef, chatRefs.contains(chatRef) {
                return true
            }
            if let payload = ChatMessageNotification.payload(in: userInfo) {
                if chatRefs.contains(payload.chatRef) { return true }
                if let person = payload.person, personRefs.contains(person) { return true }
            }
            if case .requestForOwner(let pushId, _, _, _, _)? = route {
                let ref = OwnerRequestNotification.shownRef(in: userInfo)
                if let existing = ref.flatMap({ cardsByRef[$0] }) ?? cardsByPushId[pushId], hides(card: existing) {
                    return true
                }
            }
            if case .thread(_, let entryId, _, _)? = route {
                let ids = [entryId, userInfo[ThreadNotification.holderKey] as? Int].compactMap(\.self)
                if ids.contains(where: { id in
                    entriesById[id].map {
                        hides(entryMatter: $0.matter, handedMatters: $0.handedMatters, refs: $0.refs)
                    }
                        == true
                }) {
                    return true
                }
            }
            return false
        }
    }

    private enum CodingKeys: String, CodingKey {
        case analyticsSince, diagnosticsSince
        case version, reportingUnanswered, aiOverview, openRouterModels, openRouterPauses, sections, settings, macSteps,
            macStepWords,
            pairedApps, connectorAddress, profile, storageEncryption, hostComputer, hostPower, hostScreen, hostUnlock,
            speechModels,
            automation, yesterday, setupSteps, agentScopes, myConversationsNeeds, openPairingExpiresAt,
            lockedPairingExpiresAt, usedPairingExpiresAt, hiddenInLife, ownSounds, nightlyReport, plugins, liveVoice
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(String.self, forKey: .version)
        analyticsSince = try c.decodeIfPresent(Int64.self, forKey: .analyticsSince)
        diagnosticsSince = try c.decodeIfPresent(Int64.self, forKey: .diagnosticsSince)
        reportingUnanswered = try c.decodeIfPresent(Bool.self, forKey: .reportingUnanswered)
        aiOverview = try c.decodeIfPresent(AIAccountsOverview.self, forKey: .aiOverview)
        openRouterModels = try c.decodeIfPresent([OpenRouterCatalogModel].self, forKey: .openRouterModels)
        openRouterPauses = try c.decodeIfPresent([OpenRouterPause].self, forKey: .openRouterPauses)
        automation = try c.decodeIfPresent(Automation.self, forKey: .automation)
        yesterday = try c.decodeIfPresent(YesterdayNotifications.self, forKey: .yesterday)
        myConversationsNeeds = try c.decodeIfPresent(String.self, forKey: .myConversationsNeeds)
        agentScopes = try c.decodeIfPresent([AgentScopeName].self, forKey: .agentScopes)
        hiddenInLife = try c.decodeIfPresent(HiddenInLife.self, forKey: .hiddenInLife)
        ownSounds = try c.decodeIfPresent(OwnSounds.self, forKey: .ownSounds)
        nightlyReport = try c.decodeIfPresent(NightlyReport.self, forKey: .nightlyReport)
        sections = try c.decode([Section].self, forKey: .sections)
        plugins = try c.decodeIfPresent([PluginSummary].self, forKey: .plugins) ?? []
        liveVoice = try c.decodeIfPresent([LiveVoiceProvider].self, forKey: .liveVoice) ?? []
        macSteps = try c.decodeIfPresent([MacStep].self, forKey: .macSteps) ?? []
        setupSteps = try c.decodeIfPresent([ListedSetupStep].self, forKey: .setupSteps)
        macStepWords = try c.decodeIfPresent(MacStepWords.self, forKey: .macStepWords)
        pairedApps = try c.decodeIfPresent([PairedApp].self, forKey: .pairedApps) ?? []
        connectorAddress = try c.decodeIfPresent(String.self, forKey: .connectorAddress).flatMap(URL.init(string:))
        openPairingExpiresAt = try c.decodeIfPresent(Date.self, forKey: .openPairingExpiresAt)
        lockedPairingExpiresAt = try c.decodeIfPresent(Date.self, forKey: .lockedPairingExpiresAt)
        usedPairingExpiresAt = try c.decodeIfPresent(Date.self, forKey: .usedPairingExpiresAt)
        profile = try c.decodeIfPresent(ProfileSummary.self, forKey: .profile)
        storageEncryption = try c.decodeIfPresent(StorageEncryption.self, forKey: .storageEncryption)
        hostComputer = try c.decodeIfPresent(HostComputer.self, forKey: .hostComputer)
        hostPower = try c.decodeIfPresent(HostPower.self, forKey: .hostPower)
        hostScreen = try c.decodeIfPresent(HostScreen.self, forKey: .hostScreen)
        hostUnlock = try c.decodeIfPresent(HostUnlock.self, forKey: .hostUnlock)
        speechModels = try c.decodeIfPresent(SpeechModelsState.self, forKey: .speechModels)
        // Android's own pendant sync never shows on the iPhone.
        settings = try c.decode([Setting].self, forKey: .settings).filter {
            $0.key != PhoneSettingValues.Key.androidSyncOn
        }
    }

    public var parties: [Party] { [] }

    public func settings(in section: String) -> [Setting] { settings.filter { $0.section == section } }
    public func setting(_ key: String) -> Setting? { settings.first { $0.key == key } }
    public func pluginSettings(for pluginID: String) -> [Setting] {
        let prefix = "plugin.\(pluginID)."
        return settings.filter { $0.key.hasPrefix(prefix) }
    }

    /// A step on the computer, by its id.
    public func macStep(_ id: String) -> MacStep? { macSteps.first { $0.id == id } }

    /// Accessibility at the computer, while it says that step is still to do: what his hands on its screen need.
    public var accessibilityStepToDo: MacStep? {
        macStep("permission:accessibility").flatMap { $0.status.needsHim || $0.status == .waiting ? $0 : nil }
    }

    /// Desktop setup has its own, temporary permission. A missing row is not a choice.
    public func reportingChoice(_ key: String) -> Bool? {
        guard let row = setting(key), !row.isUnavailable, case .bool(let value) = row.value else { return nil }
        return value
    }

    public var reportingChoices: [String: Bool]? {
        var choices: [String: Bool] = [:]
        for key in ["reporting.analytics", "reporting.diagnostics"] {
            guard let value = reportingChoice(key) else { return nil }
            choices[key] = value
        }
        return choices
    }

    public var canInviteReporting: Bool {
        reportingUnanswered == true && reportingChoices?.values.allSatisfy { !$0 } == true
    }

    /// A section's values line on the root (rows Life defines elsewhere `leading`, his defaults): its first changed
    /// settings, at most two, short: a choice's label, On or
    /// Off, a number with its unit, a list's count with its unit ("11 sources"); never typed words, a date or a page.
    public func summary(of section: String, leading: [Setting] = []) -> String {
        (leading + settings(in: section).filter { $0.isVisible(hasPendant: true) }).filter(\.isChanged).compactMap(
            \.short
        ).prefix(2).joined(separator: " · ")
    }
}
