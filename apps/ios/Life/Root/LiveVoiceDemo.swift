#if DEBUG
    import LifeNavigation
    import LifeReadState
    import LifeThreadState
    import LifeTransport
    import LifeUI
    import LifeWire
    import SwiftUI
    import Wire

    /// Debug demo scenes launched via `-liveVoiceDemo <scene>` for visual verification and morph frame capture.
    struct LiveVoiceDemo: View {
        let state: String

        static var selected: String? {
            CommandLine.arguments.drop { $0 != "-liveVoiceDemo" }.dropFirst().first
        }

        private static var demoDynamicType: DynamicTypeSize? {
            let value = CommandLine.arguments.drop { $0 != "-demoDynamicType" }.dropFirst().first
            return switch value {
            case "xLarge": .xLarge
            case "xxLarge": .xxLarge
            case "xxxLarge": .xxxLarge
            case "accessibility1": .accessibility1
            case "accessibility2": .accessibility2
            case "accessibility3": .accessibility3
            case "accessibility4": .accessibility4
            case "accessibility5": .accessibility5
            default: nil
            }
        }

        @Environment(LiveVoiceVoices.self) private var voices
        @Environment(ThreadRequests.self) private var cards
        @State private var text = ""
        @State private var attachments: [AskAttachment] = []
        @FocusState private var focused: Bool
        @State private var session = LiveVoiceSession()
        @State private var door = OutsideThreadDoor()
        @State private var demoThread: LifeThread?
        @State private var isReady = false

        var body: some View {
            Group {
                // The page reads its voices as it appears: the made-up ones are there first.
                if isReady { demoContent } else { Color.clear }
            }
            .background(Palette.bg.ignoresSafeArea())
            .preferredColorScheme(CatalogView.scheme)
            .modifier(OptionalDynamicType(size: Self.demoDynamicType))
            .onAppear {
                voices.demo = state == "settings-voices-chatgpt" ? Self.chatGPTVoices : E2ELiveVoice.demoVoicesLarge
                applyInitialState()
                isReady = true
            }
        }

        @ViewBuilder private var demoContent: some View {
            switch state {
            case "settings-plugin", "settings-pending":
                PluginPage(pluginID: state == "settings-pending" ? "pending-live" : "gemini-live")
                    .environment(Self.demoSettingsStore)
                    .environment(door)
            case "settings-voices":
                PluginVoicePage(pluginID: "gemini-live", settingKey: "plugin.gemini-live.voice")
                    .environment(Self.demoSettingsStore)
                    .environment(door)
            case "settings-voices-chatgpt":
                PluginVoicePage(
                    pluginID: "chatgpt-live",
                    settingKey: "plugin.chatgpt-live.voice",
                    demoInitialFilter: LiveVoiceFilter(gender: .male)
                )
                .environment(Self.chatGPTSettingsStore)
                .environment(door)
            case "settings-voices-fr":
                PluginVoicePage(
                    pluginID: "gemini-live",
                    settingKey: "plugin.gemini-live.voice",
                    demoInitialFilter: LiveVoiceFilter(language: "fr", gender: .female)
                )
                .environment(Self.demoSettingsStore)
                .environment(door)
            case "settings-voices-languages":
                PluginVoicePage(
                    pluginID: "gemini-live",
                    settingKey: "plugin.gemini-live.voice",
                    demoInitialFilter: LiveVoiceFilter(language: "fr"),
                    demoOpenLanguages: true
                )
                .environment(Self.demoSettingsStore)
                .outsideThreadDoor(door)
            case "settings-voices-empty":
                PluginVoicePage(
                    pluginID: "gemini-live",
                    settingKey: "plugin.gemini-live.voice",
                    demoInitialFilter: LiveVoiceFilter(
                        language: "fr", gender: .female, pitch: .high, place: "Geneva")
                )
                .environment(Self.demoSettingsStore)
                .environment(door)
            case "plugin-row":
                pluginRowDemo(isAnswered: false)
            case "plugin-row-answered":
                pluginRowDemo(isAnswered: true)
            case "plugin-card":
                if cards.askOnAMatter("req_demo_plugin") != nil {
                    CardFullScreenView(presentation: .ref("req_demo_plugin"))
                        .environment(door)
                } else {
                    Color.clear
                }
            case "voice-exchange":
                voiceExchangeThreadDemo
            case "long-reel", "long-mine", "long-answer", "open-close-reel":
                longWordsDemo
            default:
                composerDemo
            }
        }

        private func pluginRowDemo(isAnswered: Bool) -> some View {
            let item = isAnswered ? Self.demoPluginAskAnswered : Self.demoPluginAskOpen
            return VStack(spacing: Metrics.Spacing.zero) {
                ScrollView {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        Text("Install the Gemini Live plugin")
                            .font(.ownerMessage)
                            .foregroundStyle(Palette.fg)
                            .padding(.horizontal, Metrics.Spacing.l)
                            .padding(.vertical, Metrics.Spacing.m)
                            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.pill))
                            .frame(maxWidth: .infinity, alignment: .trailing)

                        if let item {
                            ItemRow(ask: item, isSoloOpen: !isAnswered)
                                .environment(\.isInThread, true)
                        }
                    }
                    .padding(.horizontal, Metrics.gutter)
                    .padding(.vertical, Metrics.Spacing.xl)
                    .readingWidth()
                }
                .defaultScrollAnchor(.bottom)
            }
            .environment(door)
        }

        @ViewBuilder private var voiceExchangeThreadDemo: some View {
            VStack(spacing: Metrics.Spacing.zero) {
                if let demoThread {
                    ThreadView(thread: demoThread, isInterviewShown: .constant(false))
                }
                AskField(
                    owner: .thread,
                    text: $text,
                    attachments: $attachments,
                    isWorking: false,
                    isFocused: $focused,
                    send: { _, _ in text = "" },
                    stop: {},
                    liveVoice: ComposerLiveVoice(
                        isAvailable: true,
                        isActive: false,
                        start: {}
                    ),
                    liveVoiceSession: session
                )
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.bottom, Metrics.Spacing.l)
            }
            .environment(door)
        }

        /// A chat passing under the composer and the unread pill while long words come both ways.
        private var longWordsDemo: some View {
            ScrollView {
                Text(verbatim: Array(repeating: Self.longAnswer, count: 3).joined(separator: "\n\n"))
                    .font(.ownerMessage)
                    .foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.gutter)
            }
            .defaultScrollAnchor(.center)
            .safeAreaBar(edge: .bottom) {
                VStack(spacing: Metrics.Spacing.s) {
                    NewMessagesPill(waiting: .unreadAbove(9)) {}
                    AskField(
                        owner: .thread, text: $text, attachments: $attachments, isWorking: false,
                        isFocused: $focused,
                        send: { _, _ in text = "" }, stop: {},
                        liveVoice: ComposerLiveVoice(isAvailable: true, isActive: session.isOpen, start: {}),
                        liveVoiceSession: session
                    )
                }
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.bottom, Metrics.Spacing.l)
            }
            .environment(door)
        }

        private static let longMine = String(
            repeating:
                "I was thinking we leave a little earlier on Friday, stop for lunch by the lake, then take the slow road over the pass. ",
            count: 10)
        private static let longAnswer = String(
            repeating:
                "That works. The pass is open until six and the lake is on the way, so leaving at nine gives you two hours for lunch. ",
            count: 17)

        /// As a voice service sends them: his words whole once he stops, the answer a few words at a time.
        private static func longEvents() -> [LiveVoiceEvent] {
            let pause = Array(repeating: LiveVoiceEvent.alive, count: 25)
            func said(_ text: String, by step: Int) -> [LiveVoiceEvent] {
                let words = text.split(separator: " ")
                return stride(from: step, through: words.count, by: step).map {
                    .said(text: words.prefix($0).joined(separator: " "))
                }
            }
            let ready = [LiveVoiceEvent.ready(conversation: "lv_long", speed: 1.0)] + pause
            let mine = [LiveVoiceEvent.heard(text: "I was thinking")] + pause + [.heard(text: longMine)] + pause
            let grows = [LiveVoiceEvent.heard(text: longMine + "And bring the big umbrella.")] + pause
            let answer = said(longAnswer, by: 1) + pause
            switch selected {
            case "long-mine": return ready + mine
            case "long-answer": return ready + [.said(text: longAnswer)]
            default:
                return ready + mine + grows + answer + [.heard(text: "Perfect, thank you.")] + pause
                    + [.said(text: "Have a lovely drive.")]
            }
        }

        private var composerDemo: some View {
            VStack(spacing: Metrics.Spacing.zero) {
                ScrollView {
                    VStack(alignment: .trailing, spacing: Metrics.Spacing.l) {
                        Text("What’s tomorrow like?")
                            .font(.ownerMessage)
                            .foregroundStyle(Palette.fg)
                            .padding(.horizontal, Metrics.Spacing.l)
                            .padding(.vertical, Metrics.Spacing.m)
                            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.pill))
                            .frame(maxWidth: .infinity, alignment: .trailing)
                        Text("Two things: a call with Priya at 10:30, then lunch with Tom at Cafe Lune.")
                            .font(.ownerMessage)
                            .foregroundStyle(Palette.fg)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, Metrics.gutter)
                    .padding(.bottom, Metrics.Spacing.l)
                }
                .defaultScrollAnchor(.bottom)

                AskField(
                    owner: .thread,
                    text: $text,
                    attachments: $attachments,
                    isWorking: state == "working",
                    isFocused: $focused,
                    send: { _, _ in text = "" },
                    stop: {},
                    liveVoice: ComposerLiveVoice(
                        isAvailable: true,
                        isActive: session.isOpen,
                        start: {
                            session.start(
                                greets: false,
                                network: ScriptedLiveVoiceNetwork(),
                                audio: ScriptedLiveVoiceAudio())
                        }
                    ),
                    liveVoiceSession: session
                )
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.bottom, Metrics.Spacing.l)
            }
            .environment(door)
        }

        private func applyInitialState() {
            voices.life?.liveVoiceInfo = LiveVoiceInfo(id: "gemini-live", name: "Gemini Live")
            if state == "plugin-card" || state == "plugin-row" || state == "plugin-row-answered" {
                if let item = state == "plugin-row-answered" ? Self.demoPluginAskAnswered : Self.demoPluginAskOpen {
                    _ = cards.hold(item, at: .now)
                }
            }
            switch state {
            case "voice-exchange":
                if demoThread == nil {
                    let thread = LifeThread(
                        api: MCPLifeAPI(client: MCPClient(session: LifeStore.sharedSession)))
                    do {
                        let read = try JSONDecoder.wire.decode(
                            ThreadRead.self, from: Data(Self.voiceExchangeJSON.utf8))
                        thread.adoptCachedExchange(entries: read.entries, matchedEntryId: nil)
                    } catch {
                        assertionFailure("Demo thread did not decode: \(error)")
                    }
                    demoThread = thread
                }
            case "typed":
                text = "Did Nora answer about dinner?"
            case "connecting":
                session.start(
                    greets: false, network: ScriptedLiveVoiceNetwork(events: []), audio: ScriptedLiveVoiceAudio())
            case "reconnecting":
                session.start(
                    greets: false,
                    network: ScriptedLiveVoiceNetwork(stepDelay: .milliseconds(50), losesConnection: true),
                    audio: ScriptedLiveVoiceAudio())
            case "listening":
                session.start(
                    greets: false,
                    network: ScriptedLiveVoiceNetwork(stepDelay: .seconds(60)),
                    audio: ScriptedLiveVoiceAudio())
            case "speaking":
                let tone = Data(repeating: 0x35, count: 9600)
                let events: [LiveVoiceEvent] = [
                    .ready(conversation: "lv_demo", speed: 1.0),
                    .said(text: "Yes, she did. She can do Tuesday or Thursday. Which one suits you?"),
                    .sound(pcm: tone),
                ]
                session.start(
                    greets: false,
                    network: ScriptedLiveVoiceNetwork(events: events, stepDelay: .milliseconds(50)),
                    audio: ScriptedLiveVoiceAudio(playbackHold: .seconds(10)))
            case "muted":
                session.start(
                    greets: false,
                    network: ScriptedLiveVoiceNetwork(stepDelay: .seconds(60)),
                    audio: ScriptedLiveVoiceAudio())
                Task { @MainActor in
                    guard await Self.pause(.milliseconds(150)) else { return }
                    session.toggleMute()
                }
            case "morph-reel":
                Task { @MainActor in
                    guard await Self.pause(.milliseconds(1000)) else { return }
                    text = "H"
                    guard await Self.pause(.milliseconds(1000)) else { return }
                    text = ""
                    guard await Self.pause(.milliseconds(1000)) else { return }
                    let tone = Data(repeating: 0x35, count: 9600)
                    let events: [LiveVoiceEvent] = [
                        .ready(conversation: "lv_reel", speed: 1.0),
                        .said(text: "Yes, she did. She can do Tuesday or Thursday."),
                        .sound(pcm: tone),
                    ]
                    session.start(
                        greets: false,
                        network: ScriptedLiveVoiceNetwork(events: events, stepDelay: .milliseconds(80)),
                        audio: ScriptedLiveVoiceAudio(playbackHold: .milliseconds(1400)))
                    guard await Self.pause(.milliseconds(2800)) else { return }
                    session.end()
                }
            case "open-close-reel":
                Task { @MainActor in
                    guard await Self.pause(.milliseconds(900)) else { return }
                    let tone = Data(repeating: 0x35, count: 9600)
                    let events: [LiveVoiceEvent] = [
                        .ready(conversation: "lv_reel", speed: 1.0),
                        .said(text: "Yes, she did. She can do Tuesday or Thursday."),
                        .sound(pcm: tone),
                    ]
                    session.start(
                        greets: false,
                        network: ScriptedLiveVoiceNetwork(events: events, stepDelay: .milliseconds(500)),
                        audio: ScriptedLiveVoiceAudio(playbackHold: .milliseconds(1500)))
                    guard await Self.pause(.milliseconds(2200)) else { return }
                    session.end()
                }
            case "long-reel", "long-mine", "long-answer":
                session.start(
                    greets: false,
                    network: ScriptedLiveVoiceNetwork(events: Self.longEvents(), stepDelay: .milliseconds(60)),
                    audio: ScriptedLiveVoiceAudio())
            case "error":
                session.problem = .ended("Voice service stopped responding.")
            case "mic-denied":
                session.problem = .micDenied
            default:
                break
            }
        }

        private static let voiceExchangeJSON = #"""
            {
              "items": [
                {
                  "kind": "entry",
                  "id": 101,
                  "at": "2026-12-29T18:10:00Z",
                  "words": "What’s tomorrow like?",
                  "answer": "Two things: a call with Priya at 10:30, then lunch with Tom at Cafe Lune.",
                  "answeredAt": "2026-12-29T18:10:04Z",
                  "handed": [],
                  "reactions": [],
                  "refs": []
                },
                {
                  "kind": "entry",
                  "id": 102,
                  "at": "2026-12-29T18:11:00Z",
                  "words": null,
                  "answer": "Anytime. Have a good evening.",
                  "answeredAt": "2026-12-29T18:11:01Z",
                  "handed": [],
                  "reactions": [],
                  "refs": [],
                  "voiceExchange": {
                    "heard": "Thanks, you too!"
                  }
                }
              ]
            }
            """#

        private static let demoPluginCardJSON = #"""
            {
              "ref": "req_demo_plugin",
              "cardVersion": "v1",
              "group": "agent question",
              "title": "Approve Gemini Live",
              "question": "Add Gemini Live?",
              "asker": "owner",
              "context": "Plugin: Gemini Live (gemini-live)\nCapabilities: live_voice\nPermissions: network=[googleapis.com], secrets=[GEMINI_API_KEY]",
              "options": [
                {"id": "allow", "label": "Add plugin"},
                {"id": "deny", "label": "Don’t add", "icon": "no"}
              ],
              "recommended": "allow",
              "clips": [],
              "likelyPeople": [],
              "links": [],
              "plugin": {
                "id": "gemini-live",
                "name": "Gemini Live",
                "description": "Talk with Life out loud.",
                "appearance": {"symbol": "wave", "accent": "#8AB4F8"},
                "asks": "add",
                "facts": [
                  {"icon": "microphone", "title": "Hears you", "detail": "Only while you talk with it"},
                  {"icon": "chat", "title": "Sees your Life chat", "detail": "Recent messages, and names close to one you say"},
                  {"icon": "network", "title": "Sends this to Google", "detail": "With your own key"},
                  {"icon": "computer", "title": "Runs on your computer", "detail": "Add only plugins you trust"}
                ]
              }
            }
            """#

        private static var demoPluginAskOpen: RequestThreadItem? {
            let json = """
                {
                  "ref": "req_demo_plugin",
                  "at": "2026-12-29T10:00:00Z",
                  "state": "needs_you",
                  "isOpen": true,
                  "requestForOwner": \(demoPluginCardJSON)
                }
                """
            return try? JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(json.utf8))
        }

        private static var demoPluginAskAnswered: RequestThreadItem? {
            let trimmed = demoPluginCardJSON.trimmingCharacters(in: .whitespacesAndNewlines)
            let merged =
                String(trimmed.dropLast())
                + #", "answer": {"at": "2026-12-29T10:01:00Z", "options": ["allow"]} }"#
            let json = """
                {
                  "ref": "req_demo_plugin",
                  "at": "2026-12-29T10:00:00Z",
                  "state": "settled",
                  "isOpen": false,
                  "requestForOwner": \(merged)
                }
                """
            return try? JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(json.utf8))
        }

        /// Voices that all speak any language, with genders and no pitch.
        private static let chatGPTVoices: [LiveVoiceVoice] = [
            LiveVoiceVoice(id: "marin", name: "Marin", detail: "Natural and expressive", gender: .female),
            LiveVoiceVoice(id: "cedar", name: "Cedar", detail: "Warm and steady", gender: .male),
            LiveVoiceVoice(id: "alloy", name: "Alloy", detail: "Balanced and even", gender: .neutral),
            LiveVoiceVoice(id: "ash", name: "Ash", detail: "Clear and confident", gender: .male),
            LiveVoiceVoice(id: "echo", name: "Echo", detail: "Smooth and resonant", gender: .male),
        ]

        private static var chatGPTSettingsStore: ReadStore<SettingsView> {
            settingsStore(
                demoSettingsJSON.replacingOccurrences(of: "gemini-live", with: "chatgpt-live")
                    .replacingOccurrences(of: "#8AB4F8", with: "#0285FF")
                    .replacingOccurrences(of: "aoede", with: "cedar"))
        }

        private static var demoSettingsStore: ReadStore<SettingsView> { settingsStore(demoSettingsJSON) }

        private static let demoSettingsJSON = #"""
            {
              "sections": [{"id":"plugins","title":"Plugins"}],
              "plugins": [
                {
                  "id": "gemini-live",
                  "name": "Gemini Live",
                  "description": "Talk with Life out loud.",
                  "appearance": {"symbol": "wave", "accent": "#8AB4F8"},
                  "isEnabled": true,
                  "isPendingApproval": false
                },
                {
                  "id": "pending-live",
                  "name": "New Voice",
                  "description": "Waiting for your approval before it can run.",
                  "appearance": {"symbol": "wave", "accent": "#8AB4F8"},
                  "isEnabled": false,
                  "isPendingApproval": true
                }
              ],
              "settings": [
                {
                  "key": "plugin.gemini-live._enabled",
                  "section": "plugins",
                  "label": "Gemini Live",
                  "control": {"kind": "switch"},
                  "value": true,
                  "default": true,
                  "isChanged": false,
                  "rules": ["typed"]
                },
                {
                  "key": "plugin.gemini-live.voice",
                  "section": "plugins",
                  "label": "Gemini Live: Voice",
                  "control": {"kind": "voice"},
                  "value": "aoede",
                  "default": "aoede",
                  "isChanged": false,
                  "rules": ["typed"]
                },
                {
                  "key": "plugin.gemini-live.language",
                  "section": "plugins",
                  "label": "Gemini Live: Language",
                  "control": {"kind": "text"},
                  "value": "Automatic",
                  "default": "Automatic",
                  "isChanged": false,
                  "rules": ["typed"]
                },
                {
                  "key": "plugin.gemini-live.speed",
                  "section": "plugins",
                  "label": "Gemini Live: Speed",
                  "control": {"kind": "pills"},
                  "choices": [
                    {"label": "Slower", "value": "Slower"},
                    {"label": "Normal", "value": "Normal"},
                    {"label": "Faster", "value": "Faster"},
                    {"label": "Fastest", "value": "Fastest"}
                  ],
                  "value": "Normal",
                  "default": "Normal",
                  "isChanged": false,
                  "rules": ["typed"]
                },
                {
                  "key": "plugin.gemini-live.softTicks",
                  "section": "plugins",
                  "label": "Gemini Live: Soft ticks",
                  "caption": "Play a quiet short tone while Life is working on an answer.",
                  "control": {"kind": "switch"},
                  "value": true,
                  "default": true,
                  "isChanged": false,
                  "rules": ["typed"]
                }
              ]
            }
            """#

        private static func settingsStore(_ json: String) -> ReadStore<SettingsView> {
            let store = ReadStore<SettingsView>(generation: PairingGeneration())
            do {
                let decoded = try JSONDecoder.wire.decode(SettingsView.self, from: Data(json.utf8))
                var state = ReadState<SettingsView>()
                state.apply(.succeeded(decoded, .now))
                store.replace(state)
            } catch {
                // Static demo fixture always decodes.
            }
            return store
        }

        private static func pause(_ duration: Duration) async -> Bool {
            do {
                try await Task.sleep(for: duration)
                return true
            } catch {
                return false
            }
        }
    }

    private struct OptionalDynamicType: ViewModifier {
        let size: DynamicTypeSize?

        @ViewBuilder func body(content: Content) -> some View {
            if let size {
                content.dynamicTypeSize(size)
            } else {
                content
            }
        }
    }

    #Preview("Live voice composer, empty") { LiveVoiceDemo(state: "composer") }
    #Preview("Live voice composer, typed") { LiveVoiceDemo(state: "typed") }
    #Preview("Live voice bar, listening") { LiveVoiceDemo(state: "listening") }
    #Preview("Live voice bar, speaking") { LiveVoiceDemo(state: "speaking") }
    #Preview("Live voice plugin page") { LiveVoiceDemo(state: "settings-plugin") }
    #Preview("Live voice pending approval") { LiveVoiceDemo(state: "settings-pending") }
    #Preview("Voice exchange in thread") { LiveVoiceDemo(state: "voice-exchange") }

    #Preview("Plugin approval row") { LiveVoiceDemo(state: "plugin-row") }
    #Preview("Plugin approval card") { LiveVoiceDemo(state: "plugin-card") }
    #Preview("Plugin voices list") { LiveVoiceDemo(state: "settings-voices") }
#endif
