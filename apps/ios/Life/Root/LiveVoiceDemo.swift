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

        @Environment(LiveVoiceVoices.self) private var voices
        @State private var text = ""
        @State private var attachments: [AskAttachment] = []
        @FocusState private var focused: Bool
        @State private var session = LiveVoiceSession()
        @State private var door = OutsideThreadDoor()
        @State private var demoThread: LifeThread?

        var body: some View {
            Group {
                if state == "settings-plugin" || state == "settings-pending" {
                    PluginPage(pluginID: state == "settings-pending" ? "pending-live" : "gemini-live")
                        .environment(Self.demoSettingsStore)
                        .environment(door)
                } else if state == "settings-voices" {
                    PluginVoicePage(pluginID: "gemini-live", settingKey: "plugin.gemini-live.voice")
                        .environment(Self.demoSettingsStore)
                        .environment(door)
                } else if state == "voice-exchange" {
                    voiceExchangeThreadDemo
                } else {
                    composerDemo
                }
            }
            .background(Palette.bg.ignoresSafeArea())
            .preferredColorScheme(CatalogView.scheme)
            .onAppear {
                voices.demo = E2ELiveVoice.demoVoices
                applyInitialState()
            }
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

        private static var demoSettingsStore: ReadStore<SettingsView> {
            let json = #"""
                {
                  "sections": [{"id":"plugins","title":"Plugins"}],
                  "plugins": [
                    {
                      "id": "gemini-live",
                      "name": "Gemini Live",
                      "description": "Talk with Life out loud using Google Gemini.",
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

    #Preview("Live voice composer, empty") { LiveVoiceDemo(state: "composer") }
    #Preview("Live voice composer, typed") { LiveVoiceDemo(state: "typed") }
    #Preview("Live voice bar, listening") { LiveVoiceDemo(state: "listening") }
    #Preview("Live voice bar, speaking") { LiveVoiceDemo(state: "speaking") }
    #Preview("Live voice plugin page") { LiveVoiceDemo(state: "settings-plugin") }
    #Preview("Live voice pending approval") { LiveVoiceDemo(state: "settings-pending") }
    #Preview("Voice exchange in thread") { LiveVoiceDemo(state: "voice-exchange") }
#endif
