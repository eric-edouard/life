#if DEBUG
    import LifeTransport
    import LifeUI
    import LifeWire
    import SwiftUI
    import Wire

    /// Made-up reads for Privacy's previews, decoded as Life's own are.
    enum PrivacySample {
        case normal, long, empty
        /// How many sources are on; twenty also has a recipient for every line.
        case one, twenty
        /// Nothing was read yet.
        case unknown

        static let networks: [ListedReach] =
            decoded(
                """
                [{"source":"whatsapp","label":"WhatsApp","unread":0,"state":"ready","reads":true,
                  "signals":{"readReceipts":true,"typing":false},"takes":{"readReceipts":true,"typing":true}},
                 {"source":"imessage","label":"iMessage","unread":0,"state":"ready","reads":true,
                  "signals":{"readReceipts":false,"typing":false},"takes":{"readReceipts":false,"typing":false}}]
                """) ?? []

        var settings: SettingsView? {
            switch self {
            case .unknown: nil
            case .empty:
                Self.decoded(
                    #"{"sections":[],"settings":[\#(Self.sources([]))],"profile":{"goals":[],"languages":[]}}"#)
            case .normal: Self.decoded(Self.full(isLong: false))
            case .long: Self.decoded(Self.full(isLong: true, on: 11))
            case .one: Self.decoded(Self.full(isLong: false, on: 1))
            case .twenty: Self.decoded(Self.full(isLong: false, on: 20, hasEveryRecipient: true))
            }
        }

        var integrations: IntegrationList? {
            guard self == .normal || self == .long else { return nil }
            return Self.decoded(
                """
                [{"id":"notes","source":"notes","name":"Apple Notes","group":"sources","icon":"notes","privacy":"",
                  "requirements":[],"state":"working","holds":"214 notes since 2021"},
                 {"id":"network:telegram","source":"telegram","name":"Telegram","group":"messaging","icon":"telegram",
                  "privacy":"","requirements":[],"state":"waiting_on_user","needsSignIn":true,
                  "canReconnectFromPhone":true,"why":"Telegram signed Life out."}]
                """)
        }

        /// Two connected Lives and what one of them asked.
        var lives: ConnectedLives? {
            let (maya, leo) = (Self.maya, String(repeating: "b", count: 64))
            return switch self {
            case .unknown: nil
            case .empty, .one: Self.decoded(#"{"peers":[],"exchanges":[]}"#)
            case .normal, .long, .twenty:
                Self.decoded(
                    """
                    {"peers":[
                      {"endpointId":"\(maya)","name":"Maya","trust":"direct","paused":false,
                       "rule":"Never say who I am with.","pairedAt":"2026-12-01T10:00:00.000Z",
                       "lastSeenAt":"2026-12-24T09:32:00.000Z"},
                      {"endpointId":"\(leo)","name":"Leo","trust":"ask_first","paused":\(self == .long),
                       "pairedAt":"2026-12-02T10:00:00.000Z"}],
                     "exchanges":[
                      {"kind":"ask","direction":"inbound","exchangeId":"1","peerId":"\(maya)","at":"2026-12-23T08:15:00.000Z",
                       "text":"What time does the party start on Saturday?"},
                      {"kind":"reply","direction":"outbound","exchangeId":"1","peerId":"\(maya)",
                       "at":"2026-12-23T08:15:20.000Z","text":"At 19:00, and there is parking behind the house."},
                      {"kind":"ask","direction":"outbound","exchangeId":"2","peerId":"\(maya)","at":"2026-12-24T09:52:00.000Z",
                       "text":"When do you land on Sunday?"}]}
                    """)
            }
        }
        static let maya = String(repeating: "a", count: 64)

        private static func decoded<Value: Decodable>(_ json: String) -> Value? {
            madeUp { try JSONDecoder.wire.decode(Value.self, from: Data(json.utf8)) }
        }

        private static let names = [
            ("whatsapp", "WhatsApp"), ("imessage", "iMessage"), ("mail", "Apple Mail"), ("notes", "Apple Notes"),
            ("photos", "Apple Photos"), ("telegram", "Telegram"), ("voice", "Pendant"), ("phone", "Phone & FaceTime"),
            ("gmail", "Gmail"), ("screen", "Screen Time"), ("apple-health", "Apple Health"), ("git", "Git"),
            ("line", "LINE"), ("instagram", "Instagram"), ("messenger", "Messenger"), ("linkedin", "LinkedIn"),
            ("github", "GitHub"), ("claude", "Claude chats"), ("chatgpt", "ChatGPT chats"), ("told-life", "Told Life"),
            ("agent", "Agent reports"),
        ]

        private static func sources(_ on: [String]) -> String {
            let choices = names.map { #"{"value":"\#($0.0)","label":"\#($0.1)"}"# }.joined(separator: ",")
            let value = on.map { #""\#($0)""# }.joined(separator: ",")
            return row("sources", "[\(value)]", #","choices":[\#(choices)]"#)
        }

        private static func row(_ key: String, _ value: String, _ more: String = "") -> String {
            let control = more.contains("control") ? "" : #","control":{"kind":"switch"}"#
            return
                #"{"key":"\#(key)","label":"\#(key)","section":"x","value":\#(value),"default":null,"isChanged":false\#(control)\#(more)}"#
        }

        private static func full(isLong: Bool, on: Int = 7, hasEveryRecipient: Bool = false) -> String {
            let settings = [
                sources(names.prefix(on).map(\.0)), row("memory.hiddenSources", #"["telegram"]"#),
                row(
                    "agentService.scopes",
                    hasEveryRecipient ? #"{"garden":{"selection":{"instanceId":"codex"}}}"# : "{}"),
                row("reporting.diagnostics", "true"), row("reporting.analytics", "true"),
                row("reporting.setup", isLong ? "true" : "false"),
                row("voice.transcriber", isLong || hasEveryRecipient ? #""mai""# : "null"),
                row("voice.heyLifeTranscriber", #""local""#), row("phone.siri", "true"),
                row("personal.aboutMe", isLong ? "true" : "false"), row("personal.personas", "true"),
                row("personal.relationships", isLong ? "true" : "false"),
                row("personal.histories", #"{"from":"2026-01"}"#, #","control":{"kind":"page"}"#),
                row("memoryLanguage", #""English""#, #","control":{"kind":"text"}"#),
                row(
                    "backfillFrom", isLong ? "null" : #""2026-09-22""#,
                    #","rules":["confirm"],"control":{"kind":"date"}"#),
                row(
                    "engine", #""openrouter""#,
                    #","choices":[{"value":"openrouter","label":"OpenRouter"},{"value":"claude","label":"Claude"},{"value":"codex","label":"ChatGPT"}]"#
                ),
                row(
                    "agentService.defaultSelection", #"{"instanceId":"a","model":"one"}"#,
                    #","choices":[{"value":{"instanceId":"a","model":"one"},"label":"One","agent":{"account":"Claude","instanceId":"a","model":"One","modelId":"one"}},{"value":{"instanceId":"b","model":"two"},"label":"Two","agent":{"account":"\#(isLong ? "ChatGPT for the allotment society" : "ChatGPT")","instanceId":"b","model":"Two","modelId":"two"}}]"#
                ),
            ]
            let about =
                isLong ? "Architect, two children, cooks on Sundays and keeps bees behind the old mill" : "Architect"
            let apps = (0..<(isLong ? 6 : 2)).map { index in
                let name = index < 2 ? "Life for iPhone" : "Travel planner \(index)"
                return
                    #"{"client":"c\#(index)","name":"\#(name)","isPhone":\#(index < 2),"lastUsedAt":"2026-11-14T09:00:00Z"}"#
            }
            let goals = (1...(isLong ? 7 : 2)).map {
                #"{"number":\#($0),"text":"\#($0 == 2 ? "Run 10 km" : "Finish the kitchen by March")","projects":[]}"#
            }.joined(separator: ",")
            return """
                {"sections":[],"settings":[\(settings.joined(separator: ","))],
                 "pairedApps":[\(apps.joined(separator: ","))],
                 "profile":{"called":"Robin","about":"\(about)","goals":[\(goals)],"languages":["en","cy"]},
                 "aiOverview":{"at":"2026-12-21T22:30:00Z","memory":{"provider":"OpenRouter","engine":"openrouter"},
                  "askLife":{"effective":"Claude · One","configured":"","source":"custom","instanceId":"a"},
                  "agents":{"effective":"Claude · One","configured":"","instanceId":"a"},
                  "accounts":[{"instanceId":"a","driver":"claudeAgent","label":"Claude","checkedAt":"2026-12-21T22:20:00Z","windows":[]}]}}
                """
        }
    }

    /// Signed in nowhere.
    nonisolated private struct NoTokens: TokenStore {
        func load() -> LifeCredentials? { nil }
        func save(_ credentials: LifeCredentials) -> Bool { false }
        func clear() { /* made up */  }
    }

    /// One of Privacy's pages over a store that holds only `sample`: signed in nowhere, so it reads and sends nothing.
    struct PrivacyPreview<Content: View>: View {
        @ViewBuilder let content: Content
        @State private var life: LifeStore
        @State private var door = OutsideThreadDoor()

        init(_ sample: PrivacySample = .normal, @ViewBuilder content: () -> Content) {
            self.content = content()
            let store = LifeStore(tokens: NoTokens(), path: NetworkPath())
            if let settings = sample.settings { store.settings.apply(.succeeded(settings, .now)) }
            if let integrations = sample.integrations { store.integrations.apply(.succeeded(integrations, .now)) }
            if let lives = sample.lives {
                store.connectedLivesStore.apply(.succeeded(lives, .now))
                store.connectedLivesStore.apply(.succeeded(lives, .now), key: PrivacySample.maya)
            }
            _life = State(initialValue: store)
        }

        var body: some View {
            content.inPreviewStack().stores(in: life).environment(life).environment(door)
        }
    }
#endif
