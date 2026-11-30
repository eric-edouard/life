#if DEBUG
    import SwiftUI

    /// The selection board for 1 December, not a replacement for the shipped field.
    /// No microphone, network, store, or permission is used by this gallery.
    struct AskFieldComparison: View {
        private enum Direction: String, CaseIterable {
            case a, b, c
            var title: String {
                switch self {
                case .a: "A · Compact"
                case .b: "B · Writing space"
                case .c: "C · Voice first"
                }
            }
        }

        private struct Scene: Identifiable {
            let id: String
            let title: String
            var text = ""
            var keyboard = false
            var phase: String?
            var heard = ""
            var speaking = false
            var insert = false
            var held = false
            var armed = false
            var sending = false
            var problem: String?
            var fix: String?
            var refused = false
            var turn: String?
            var telling: String?

            var working: Bool { ["working", "slow", "followup"].contains(turn ?? "") }
        }

        // Same scene IDs and words as docs/design/2026-12-01-ask-field/states.js.
        private static let scenes: [Scene] = [
            .init(id: "empty", title: "Empty"),
            .init(id: "focus", title: "Keyboard · empty", keyboard: true),
            .init(id: "typed", title: "Keyboard · words", text: "When does the library close?", keyboard: true),
            .init(
                id: "long", title: "Multiline",
                text:
                    "When does the library close on Saturday? I want to return the books before meeting my friend for lunch. Is there a drop box if I arrive too late?",
                keyboard: true),
            .init(id: "edited", title: "Draft after keyboard dismissal", text: "When does the library close?"),
            .init(id: "starting", title: "Opening microphone", phase: "starting"),
            .init(id: "listen", title: "Listening · silence", phase: "listening"),
            .init(
                id: "speech", title: "Listening · words inking in", phase: "listening",
                heard: "When does the library close", speaking: true),
            .init(
                id: "insert", title: "Dictating at the caret", text: "When does the library close?", phase: "listening",
                heard: "on Saturday", speaking: true, insert: true),
            .init(
                id: "held", title: "Holding to talk", phase: "listening", heard: "When does the library close",
                speaking: true, held: true),
            .init(
                id: "armed", title: "Slide up · armed to send", phase: "listening",
                heard: "When does the library close?", speaking: true, armed: true),
            .init(
                id: "landing", title: "Paused · final words arriving", phase: "writing",
                heard: "When does the library close?"),
            .init(
                id: "send-landing", title: "Send · final words arriving", phase: "writing",
                heard: "When does the library close?", sending: true),
            .init(id: "landed", title: "Dictation landed", text: "When does the library close?"),
            .init(id: "cancel", title: "Dictation cancelled", text: "When does the library"),
            .init(id: "nothing", title: "Nothing heard"),
            .init(id: "mac", title: "Mac did not answer", problem: "Your Mac did not answer.", fix: "Try again"),
            .init(
                id: "not-written", title: "Words not written", text: "When does the library",
                problem: "Not written. Please say it again.", fix: "Speak again"),
            .init(
                id: "refused", title: "Microphone permission refused", problem: "Life cannot use the microphone.",
                fix: "Open Settings", refused: true),
            .init(
                id: "busy-mic", title: "Microphone busy", problem: "The microphone is busy. Try again after your call."),
            .init(
                id: "start-fail", title: "Microphone could not start", problem: "Dictation could not start. Try again."),
            .init(id: "working", title: "Working · empty field", turn: "working"),
            .init(
                id: "working-typed", title: "Working · another draft", text: "Can I return books after closing?",
                keyboard: true, turn: "working"),
            .init(id: "slow", title: "Working · slow read", turn: "slow"),
            .init(id: "stopped", title: "Stopped", turn: "stopped"),
            .init(id: "offline", title: "Offline · queued ask", turn: "offline"),
            .init(id: "failed", title: "Ask failed", turn: "failed"),
            .init(id: "answer", title: "Answer · useful follow-ups", turn: "answer"),
            .init(id: "suggestion", title: "Follow-up sent", turn: "followup"),
            .init(
                id: "word-choice", title: "Own words · question", text: "Around 4 pm", keyboard: true, turn: "own-words"
            ),
            .init(id: "voice-name", title: "Name a voice", keyboard: true, turn: "name-voice"),
            .init(
                id: "voice-name-typed", title: "Name a voice · match", text: "Morgan", keyboard: true,
                turn: "name-voice"),
            .init(id: "voice-named", title: "Voice named", turn: "named"),
            .init(id: "item", title: "Opened item", turn: "item"),
            .init(
                id: "tell-empty", title: "Armed · joined capsule", turn: "item", telling: "Bike service, Tuesday 1 Dec"),
            .init(
                id: "tell-typed", title: "Armed · typing", text: "I moved it to Thursday at 10.", keyboard: true,
                turn: "item", telling: "Bike service, Tuesday 1 Dec"),
            .init(
                id: "tell-voice", title: "Armed · dictating", phase: "listening",
                heard: "I moved it to Thursday at 10.", speaking: true, turn: "item",
                telling: "Bike service, Tuesday 1 Dec"),
            .init(id: "tell-cancel", title: "Context cancelled", text: "I moved it to Thursday at 10.", turn: "item"),
            .init(id: "tell-working", title: "Sent · stays on item", turn: "telling"),
            .init(id: "tell-answer", title: "Tell Life · answer", turn: "told"),
        ]

        private static let question = "When does the library close?"
        private static let item = "Bike service, Tuesday 1 Dec"
        private static let followup = "Can I return books after closing?"

        private static func argument(_ name: String) -> String? {
            CommandLine.arguments.drop { $0 != name }.dropFirst().first
        }

        static var isOn: Bool { argument("-catalog") == "ask-field" }

        private static let initialScene = scenes.first { $0.id == argument("-askScene") } ?? scenes[0]
        @State private var direction = Direction(rawValue: AskFieldComparison.argument("-askVariant") ?? "") ?? .a
        @State private var scene = AskFieldComparison.initialScene
        @State private var words = AskFieldComparison.initialScene.text
        @State private var question = ""
        @State private var light = AskFieldComparison.argument("-askTheme") == "light"
        @State private var glow = true
        @FocusState private var focused: Bool

        var body: some View {
            ZStack {
                Palette.bg.ignoresSafeArea()
                VStack(spacing: Metrics.Spacing.s) {
                    HStack {
                        Text("2").font(.bodyBold).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .background(Palette.tint, in: .circle).accessibilityLabel("Two items waiting")
                        Spacer(minLength: 0)
                        controls
                        Spacer(minLength: 0)
                        Circle().fill(Palette.fg).frame(width: Metrics.Spacing.m, height: Metrics.Spacing.m)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .background(Palette.tint, in: .circle).accessibilityLabel("Pendant recording")
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.l) { turn }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, Metrics.Spacing.l)
                    }
                    .defaultScrollAnchor(scene.keyboard && scene.telling != nil ? .bottom : .top)
                    field
                }
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.bottom, Metrics.Spacing.s)
                if glow {
                    EdgeView(
                        state: scene.speaking
                            ? .speaking : scene.working ? .working : scene.turn == "offline" ? .still : .rest)
                }
            }
            .font(.body15).foregroundStyle(Palette.fg)
            .preferredColorScheme(light ? .light : .dark)
            .task { focused = scene.keyboard }
        }

        private var controls: some View {
            Menu {
                Menu("Direction") {
                    ForEach(Direction.allCases, id: \.self) { variant in
                        Button(variant.title) { direction = variant }
                    }
                }
                Menu("Scene") {
                    ForEach(Self.scenes) { sample in Button(sample.title) { show(sample.id) } }
                }
                Button(light ? "Switch to dark" : "Switch to light") { light.toggle() }
                Button(glow ? "Hide glow" : "Show glow") { glow.toggle() }
            } label: {
                VStack(spacing: 0) {
                    Text(direction.title).font(.bodyStrong)
                    Text(scene.title).font(.meta).lineLimit(1)
                }
                .frame(minHeight: Metrics.tapTarget)
            }
            .foregroundStyle(Palette.muted)
            .buttonStyle(.plain)
            .accessibilityLabel("Gallery: \(direction.title), \(scene.title)")
        }

        private func show(
            _ id: String, keeping text: String? = nil, question: String = "", retainingContext: Bool = false
        ) {
            guard var sample = Self.scenes.first(where: { $0.id == id }) else { return }
            if retainingContext {
                sample.turn = scene.turn
                sample.telling = scene.telling
                sample.keyboard = false
            }
            scene = sample
            words = text ?? sample.text
            if !retainingContext { self.question = question }
            focused = sample.keyboard
        }

        private var hasWords: Bool { !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        private var ask: String { question.isEmpty ? Self.question : question }

        @ViewBuilder private var turn: some View {
            switch scene.turn {
            case "item", "telling":
                if !(scene.keyboard && scene.telling != nil) {
                    caption("Anything to do this week?")
                    headline("One thing to check.")
                }
                AskCard(
                    question: Self.item, why: "Still yours to do?\n\nI haven't seen it marked done.", icon: .calendar,
                    answers: ["Mark as done", "Hand over", "Drop"], recommended: "Mark as done",
                    tell: .init(phase: scene.turn == "telling" ? .telling : scene.telling != nil ? .armed : .idle) {
                        show("tell-empty", keeping: words)
                    })
            case "own-words":
                caption("When should I remind you?")
                headline("What time works?")
                QuestionBlock(answers: ["Tomorrow", "This evening"]) {
                    words = $0; focused = true
                }
                caption("Or use your own words below.")
            case "name-voice":
                headline("Who is speaking?")
                voiceCard(
                    title: "Unrecognised voice", face: .mark(.person), body: "Who is it? Type or say their name below."
                ) {
                    if hasWords {
                        QuestionBlock(answers: [words]) { _ in show("voice-named", question: words) }
                    }
                    QuestionBlock(answers: ["Back", "Leave unnamed"]) { _ in show("empty") }
                }
            case "named":
                headline("Voice named.")
                let name = question.isEmpty ? "Morgan" : question
                voiceCard(title: name, face: .initial(String(name.prefix(1))), body: "Name saved.") { EmptyView() }
            case "told":
                caption("About \(Self.item): I moved it to Thursday at 10.")
                headline("Moved to Thursday at 10.")
                Text("Your bike service is now marked for Thursday, 3 Dec.")
            case "answer":
                caption(ask)
                headline("It closes at 6 pm.")
                Text("The library is open from 10 am to 6 pm on Saturdays.")
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Button(Self.followup) { show("suggestion", question: Self.followup) }
                        .buttonStyle(.pill(.quiet, size: .compact))
                        .fixedSize(horizontal: true, vertical: false)
                    Button("How do I get there?") { show("suggestion", question: "How do I get there?") }
                        .buttonStyle(.pill(.quiet, size: .compact))
                        .fixedSize(horizontal: true, vertical: false)
                }
            case "working", "slow", "followup":
                Text(scene.turn == "followup" && question.isEmpty ? Self.followup : ask)
                    .font(.question).multilineTextAlignment(.center).frame(maxWidth: .infinity)
                StepsLine(
                    verb: scene.turn == "slow" ? "Still looking up" : "Checking",
                    what: scene.turn == "followup" ? "book returns" : "library hours")
            case "offline":
                headline(ask)
                caption("Waiting to reach your Mac. Your ask will go when it reconnects.")
            case "failed":
                headline(ask)
                Text("I couldn't find the library hours. The source did not respond.")
                QuestionBlock(answers: ["Try again"]) { _ in show("working", question: ask) }
            case "stopped":
                headline(ask)
                caption("Stopped")
            default:
                Text("Hi, Sam").font(.greeting).padding(.top, Metrics.Spacing.xl)
            }
        }

        private func voiceCard<Actions: View>(
            title: String, face: ItemFace, body: String,
            @ViewBuilder actions: () -> Actions
        ) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                HStack(spacing: Metrics.Spacing.s) {
                    ItemDisc(face: face)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(title).font(.header)
                        caption("Yesterday, 3:18 pm")
                    }
                }
                Text(body)
                actions()
            }
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        private func caption(_ text: String) -> some View { Text(text).font(.line).foregroundStyle(Palette.muted) }
        private func headline(_ text: String) -> some View { Text(text).font(.profileName) }

        private var field: some View {
            VStack(spacing: Metrics.Spacing.s) {
                if let telling = scene.telling {
                    HStack(spacing: Metrics.Spacing.s) {
                        ItemDisc(face: .initial(String(telling.prefix(1))))
                        VStack(alignment: .leading) {
                            caption("Telling Life about")
                            Text(telling).font(.bodyBold)
                        }
                        Spacer()
                        key(.close, "Cancel context") { show("tell-cancel", keeping: words) }
                    }
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    if let problem = scene.problem {
                        Text(problem).foregroundStyle(Palette.flag)
                        if let fix = scene.fix {
                            Button(fix) {
                                if fix != "Open Settings" {
                                    show(
                                        fix == "Try again" ? "landing" : "speech", keeping: words,
                                        retainingContext: true)
                                }
                            }
                            .buttonStyle(.pill(.quiet, size: .compact))
                            .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                    if scene.phase != nil { liveField } else { idleField }
                }
                .padding(scene.telling == nil ? 0 : Metrics.Spacing.xs)
                .background(scene.telling == nil ? .clear : Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            }
            .padding(Metrics.Spacing.s)
            .background(
                scene.problem == nil ? Palette.glass : Palette.card, in: .rect(cornerRadius: Metrics.Radius.sheet))
        }

        private var input: some View {
            let placeholder = scene.telling.map { "Tell Life about \($0)…" } ?? "Ask Life or hold to talk"
            // The real DictationField captures audio. This fixture's native text input only edits local words.
            return TextField(
                placeholder, text: $words, prompt: Text(placeholder).foregroundStyle(Palette.fg.opacity(0.8)),
                axis: .vertical
            )
            .font(.body15).lineLimit(1...5).focused($focused).tint(Palette.fg)
            .frame(minHeight: Metrics.tapTarget)
            .padding(.horizontal, Metrics.Spacing.xs)
            .accessibilityLabel(placeholder)
        }

        @ViewBuilder private var idleField: some View {
            let stop = scene.working && !hasWords
            if direction == .b {
                VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
                    input
                    HStack(spacing: Metrics.Spacing.xs) {
                        if stop { stopKey } else { mic; sendKey }
                    }
                }
            } else {
                HStack(alignment: .bottom, spacing: Metrics.Spacing.xs) {
                    if direction == .c && !stop { mic }
                    input
                    if stop {
                        stopKey
                    } else {
                        if direction == .a { mic }
                        sendKey
                    }
                }
            }
        }

        private var mic: some View {
            disc(
                "Dictate", fill: direction == .c ? Palette.glass : Palette.tint,
                ink: scene.refused ? Palette.muted : Palette.fg
            ) {
                if scene.refused { Image(systemName: "mic.slash") } else { Glyph(.mic, size: Metrics.Spacing.xl) }
            } action: {
                if !scene.refused {
                    let context = scene.telling
                    show(context == nil ? "speech" : "tell-voice", keeping: words, retainingContext: true)
                }
            }
        }

        private var stopKey: some View {
            key(.stop, "Stop", solid: true) { show("stopped", question: ask) }
        }

        private var sendKey: some View {
            key(.send, "Send", solid: hasWords, disabled: !hasWords, busy: false) { send() }
        }

        private func send() {
            let spoken = landedWords
            guard !spoken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                show("nothing", retainingContext: true)
                return
            }
            if scene.turn == "name-voice" {
                show("voice-named", question: spoken)
            } else if let telling = scene.telling {
                show("tell-working", question: "About \(telling): \(spoken)")
            } else {
                show("working", question: spoken)
            }
        }

        private var landedWords: String {
            scene.insert
                ? "When does the library close \(scene.heard)?"
                : [words, scene.heard].filter { !$0.isEmpty }.joined(separator: " ")
        }

        private var liveField: some View {
            let writing = scene.phase == "writing"
            let liveText = landedWords
            return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if !liveText.isEmpty || direction == .b {
                    Text(liveText).lineLimit(5)
                        .frame(
                            maxWidth: .infinity, minHeight: direction == .b ? Metrics.tapTarget : nil,
                            alignment: .leading
                        )
                        .padding(Metrics.Spacing.s)
                        .padding(.bottom, scene.held && direction == .c ? Metrics.Spacing.l : 0)
                }
                HStack(spacing: Metrics.Spacing.xs) {
                    if direction == .c { liveMic }
                    if direction != .c { cancelVoice }
                    meter
                    if direction != .c { liveMic }
                    if direction == .c { cancelVoice }
                    key(
                        .send, "Send", solid: !scene.armed && (!writing || scene.sending),
                        disabled: writing || scene.armed, busy: scene.sending
                    ) { send() }
                }
            }
            .padding(direction == .a ? 0 : Metrics.Spacing.xs)
            .background(direction == .c ? Palette.wash : .clear, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        private var liveMic: some View {
            let writing = scene.phase == "writing"
            return key(
                scene.armed ? .send : .stop, scene.armed ? "Release to send" : "Pause dictation",
                solid: !writing, disabled: writing, busy: writing && !scene.sending
            ) {
                if scene.armed {
                    send()
                } else {
                    show(scene.telling == nil ? "landed" : "tell-typed", keeping: landedWords, retainingContext: true)
                }
            }
            .overlay(alignment: .top) {
                if scene.held { Glyph(.fold).offset(y: -Metrics.Spacing.xl).foregroundStyle(Palette.muted) }
            }
        }

        private var cancelVoice: some View {
            disc("Cancel dictation", fill: .clear, ink: Palette.muted) {
                Glyph(.close, size: Metrics.Spacing.xl)
            } action: {
                show(scene.telling == nil ? "cancel" : "tell-empty", keeping: words, retainingContext: true)
            }
        }

        private var meter: some View {
            HStack(spacing: 0) {
                if scene.speaking {
                    ForEach(
                        Array(
                            [
                                3, 5, 8, 17, 11, 6, 21, 25, 12, 9, 25, 30, 18, 7, 13, 21, 10, 16, 24, 11, 4, 8, 17, 26,
                                12, 5, 9,
                            ].enumerated()), id: \.offset
                    ) { _, height in
                        Capsule().fill(Palette.fg).frame(width: 2, height: CGFloat(height))
                            .frame(maxWidth: .infinity)
                    }
                }
            }
            .frame(maxWidth: .infinity, minHeight: Metrics.cancelDisc)
            .accessibilityLabel(scene.speaking ? "Speech level" : "No speech")
        }

        private func key(
            _ mark: Glyph.Mark, _ label: String, solid: Bool = false, disabled: Bool = false,
            busy: Bool = false, action: @escaping () -> Void
        ) -> some View {
            disc(
                label, fill: solid ? Palette.fg : disabled ? Palette.wash : Palette.tint,
                ink: solid ? Palette.on : disabled ? Palette.muted : Palette.fg
            ) {
                if busy { Spinner() } else { Glyph(mark, size: Metrics.Spacing.xl) }
            } action: {
                action()
            }
            .disabled(disabled)
        }

        private func disc<Content: View>(
            _ label: String, fill: Color, ink: Color = Palette.fg,
            @ViewBuilder content: () -> Content, action: @escaping () -> Void
        ) -> some View {
            Button(action: action) {
                content().foregroundStyle(ink)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .background(fill, in: .circle)
            }
            .buttonStyle(.plain).accessibilityLabel(label)
        }
    }
#endif
