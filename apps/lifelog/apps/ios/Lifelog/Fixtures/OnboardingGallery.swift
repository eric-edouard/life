#if DEBUG
    import Incidents
    import LifeConnector
    import SwiftUI

    // The proposed onboarding scenes, not the live onboarding store.
    struct OnboardingGallery: View {
        private enum Variant: String, CaseIterable {
            case a = "A · One quiet list"
            case b = "B · Open conversation"
            case c = "C · Spacious tiles"
        }

        private static let scenes: [(id: String, title: String)] = [
            ("pair-start", "Before scanning"),
            ("pair-invalid", "Invalid pasted link"),
            ("pair-confirm", "Confirm the Mac"),
            ("pair-working", "Checking the connection"),
            ("pair-done", "Paired"),
            ("pair-fail", "Mac not reached"),
            ("pair-partial", "Mac paired, voice connection failed"),
            ("setup-loading", "Reading setup on first launch"),
            ("welcome", "First greeting"),
            ("mixed", "Permissions: partly configured"),
            ("all", "Permissions: all asked"),
            ("why-0", "Notifications: Why?"),
            ("permission-0-asking", "Notifications: asking"),
            ("permission-0-off", "Notifications: off"),
            ("permission-0-limited", "Notifications: limited"),
            ("permission-0-allowed", "Notifications: allowed"),
            ("why-1", "Your pendant: Why?"),
            ("permission-1-off", "Your pendant: off"),
            ("permission-1-allowed", "Your pendant: allowed"),
            ("permission-1-skipped", "Your pendant: skipped"),
            ("why-2", "Location, always: Why?"),
            ("permission-2-asking", "Location, always: asking"),
            ("permission-2-off", "Location, always: off"),
            ("permission-2-limited", "Location, always: limited"),
            ("permission-2-approximate", "Location, always: approximate"),
            ("permission-2-half", "Location, always: half"),
            ("permission-2-allowed", "Location, always: allowed"),
            ("why-3", "Microphone: Why?"),
            ("permission-3-asking", "Microphone: asking"),
            ("permission-3-off", "Microphone: off"),
            ("permission-3-allowed", "Microphone: allowed"),
            ("why-4", "Apple Health: Why?"),
            ("permission-4-asking", "Apple Health: asking"),
            ("permission-4-off", "Apple Health: off"),
            ("permission-4-asked", "Apple Health: asked"),
            ("ios-notifications", "iOS: Allow notifications"),
            ("ios-focus", "iOS: Share Focus status"),
            ("ios-bluetooth", "iOS: Allow Bluetooth"),
            ("ios-location-first", "iOS: First location prompt"),
            ("ios-location-second", "iOS: Second location prompt"),
            ("ios-microphone", "iOS: Allow microphone"),
            ("ios-health", "iOS: Health access"),
            ("ios-settings", "iOS: Return from iOS Settings"),
            ("ios-local-network", "iOS: Allow local network"),
            ("pendant-looking", "Looking for pendant"),
            ("pendant-pairing", "Found it, pairing"),
            ("pendant-timeout", "Pendant did not answer"),
            ("pendant-busy", "Pendant held by another app"),
            ("pendant-paired", "Pendant paired"),
            ("apps-empty", "Pick messaging apps"),
            ("apps-selected", "Two apps selected"),
            ("apps-busy", "Signing in one at a time"),
            ("apps-partial", "One connected, one not yet"),
            ("apps-failed", "None connected"),
            ("apps-done", "Both connected"),
            ("apps-left", "Messaging left for later"),
            ("apps-known", "Already connected: step skipped"),
            ("signin-starting", "Sign-in starting"),
            ("signin-form", "Sign-in form, empty"),
            ("signin-form-ready", "Sign-in form, ready"),
            ("signin-code", "Waiting for a code"),
            ("signin-qr", "Waiting for a QR scan"),
            ("signin-emoji", "Waiting for confirmation"),
            ("signin-web", "Network’s own sign-in page"),
            ("signin-sending", "Submitting sign-in"),
            ("signin-failed", "Sign-in failed"),
            ("signin-done", "Sign-in finished"),
            ("signin-cancel", "Sign-in closed"),
            ("interview-ask", "Tell Life what’s going on"),
            ("interview-typing", "First words in the field"),
            ("interview-speaking", "Dictating the first words"),
            ("interview-heard", "First words sent"),
            ("interview-working", "Life is working"),
            ("interview-reply", "First useful answer"),
            ("interview-failure", "First answer failed"),
            ("interview-left", "Interview left for later"),
            ("interview-resume", "Resume unfinished setup"),
            ("interview-complete", "Setup complete"),
        ]
        static var isRequested: Bool { CommandLine.arguments.contains("-onboardingGallery") }

        private static func argument(_ name: String) -> String? {
            CommandLine.arguments.drop { $0 != name }.dropFirst().first
        }

        @State private var scene = argument("-onboardingScene") ?? "welcome"
        @State private var variant =
            Variant.allCases.first { String($0.rawValue.prefix(1)) == argument("-onboardingVariant") } ?? .a
        @State private var isLight = argument("-onboardingTheme") == "light"
        @State private var opened: Int?
        @State private var chosen: [Int: Int] = [:]
        @State private var picks: Set<Int>?
        @State private var healthPicks: Set<String> = []
        private let capture = CommandLine.arguments.contains("-onboardingCapture")

        private let accesses = PhoneAccess.allCases
        private let words = "I’m moving next month. Remind me to call the movers on Thursday."
        private var state: String { String(scene.split(separator: "-", maxSplits: 1).last ?? "") }
        private var isPair: Bool { scene.hasPrefix("pair-") }
        private var isNative: Bool { scene.hasPrefix("ios-") }
        private var isTyping: Bool { scene == "interview-typing" || scene == "interview-speaking" }
        private var count: Int { scene == "interview-resume" ? 2 : scene.hasSuffix("-left") ? 1 : 0 }

        var body: some View {
            VStack(spacing: Metrics.Spacing.s) {
                if !capture {
                    HStack {
                        Picker("Variant", selection: $variant) {
                            ForEach(Variant.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                        }
                        Spacer()
                        Button(isLight ? "Dark" : "Light") { isLight.toggle() }
                            .buttonStyle(.plain).frame(minHeight: Metrics.tapTarget)
                    }
                    Picker("Screen and state", selection: $scene) {
                        ForEach(Self.scenes, id: \.id) { Text($0.title).tag($0.id) }
                    }
                    .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                }
                specimen
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: Metrics.phoneWidth)
            .frame(maxWidth: .infinity)
            .background(Palette.bg.ignoresSafeArea())
            .tint(Palette.fg)
            .foregroundStyle(Palette.fg).font(.body15)
            .preferredColorScheme(isLight ? .light : .dark)
            .onChange(of: scene) { old, new in
                opened = nil
                chosen = [:]
                if !(old.hasPrefix("apps-") && new == "apps-busy") { picks = nil }
                healthPicks = []
            }
        }

        private var specimen: some View {
            VStack(spacing: Metrics.Spacing.s) {
                if !isPair {
                    HStack {
                        Text("\(count)").font(.bodyStrong).frame(width: Metrics.disc, height: Metrics.disc)
                            .background(Palette.tint, in: .circle).accessibilityLabel("\(count) waiting")
                        Spacer()
                        ItemDisc(face: .symbol("circle.circle")).accessibilityHidden(false).accessibilityLabel(
                            "Pendant")
                    }
                }
                if scene == "interview-complete" {
                    screen.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                } else {
                    ScrollViewReader { proxy in
                        ScrollView {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                                screen
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, Metrics.Spacing.s)
                        }
                        .id(scene)
                        .task(id: scene) {
                            if let focus { proxy.scrollTo(focus, anchor: .top) }
                        }
                    }
                }
                if !isPair { field }
            }
            .overlay { if isNative { nativePrompt } }
        }

        private var focus: Int? {
            if scene.hasPrefix("why-") { return Int(state) }
            if scene.hasPrefix("pendant-") { return 1 }
            if scene.hasPrefix("permission-") {
                let parts = scene.split(separator: "-")
                if parts.count == 3, ["asking", "off", "limited", "approximate"].contains(parts[2]) {
                    return Int(parts[1])
                }
            }
            return nil
        }

        private var field: some View {
            HStack {
                Text(isTyping ? "I’m moving next month…" : "Ask Life")
                    .foregroundStyle(isTyping ? Palette.fg : Palette.muted)
                Spacer()
                Button {
                    scene = isTyping ? "interview-heard" : "interview-typing"
                } label: {
                    ItemDisc(face: .symbol(scene == "interview-typing" ? "arrow.up" : "mic"))
                }
                .buttonStyle(.plain).accessibilityLabel(isTyping ? "Send words" : "Microphone")
            }
            .padding(Metrics.Spacing.s).padding(.leading, Metrics.Spacing.s)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.sheet))
        }

        @ViewBuilder private var screen: some View {
            if isPair {
                pair(state)
            } else if scene.hasPrefix("apps-") {
                apps
            } else if scene.hasPrefix("signin-") {
                signIn
            } else if scene.hasPrefix("interview-") {
                interview(state)
            } else if scene == "setup-loading" {
                Text("Hi Niko").font(.profileName)
                StepsLine(verb: "Reading", what: "what your phone already allows")
            } else if scene == "ios-local-network" {
                pair("working")
            } else {
                if scene == "welcome" { Text("Hi Niko").font(.greeting) }
                if !isNative {
                    Text(
                        scene == "welcome"
                            ? "I’m on your Mac now, reading your notes and calendar. Five things so I can help; leave any of them."
                            : "Five things so I can help; leave any of them.")
                }
                permissions
                if statuses.allSatisfy({ !PhoneAccess.isWaiting($0) }) {
                    Text("That’s all I need on your phone.")
                }
            }
        }

        private var statuses: [PhoneAccess.Status] {
            if scene == "all" { return [.allowed, .allowed, .allowed, .allowed, .asked] }
            if scene == "mixed" || scene == "ios-settings" {
                return [.allowed, .allowed, .limited(.whileOpen), .notAsked, .off]
            }
            var result = Array(repeating: PhoneAccess.Status.notAsked, count: accesses.count)
            if scene == "pendant-paired" { result[1] = .allowed }
            let parts = scene.split(separator: "-")
            if parts.count == 3, parts[0] == "permission", let i = Int(parts[1]), result.indices.contains(i) {
                result[i] =
                    switch parts[2] {
                    case "allowed": .allowed
                    case "off": .off
                    case "limited": .limited(i == 0 ? .quiet : .whileOpen)
                    case "approximate": .limited(.approximate)
                    case "asked": .asked
                    case "skipped": .skipped
                    case "half": .half
                    default: .notAsked
                    }
            }
            return result
        }

        private var permissions: some View {
            let done = statuses.filter { !PhoneAccess.isWaiting($0) }.count
            return VStack(
                alignment: .leading, spacing: variant == .b ? Metrics.Spacing.xl : variant == .a ? 0 : Metrics.Spacing.s
            ) {
                HStack {
                    if variant == .a { ItemDisc(face: .symbol("checkmark")) }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text("Set up your phone").font(variant == .a ? .header : .rowTitle)
                        quiet("\(done) of 5 done")
                    }
                }
                ForEach(accesses.indices, id: \.self) { i in
                    permission(i).padding(.vertical, variant == .a ? -Metrics.Spacing.xs : 0).id(i)
                }
            }
            .padding(variant == .a ? Metrics.Spacing.m : 0)
            .background(variant == .a ? Palette.card : Color.clear, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        private func permission(_ i: Int) -> some View {
            let access = accesses[i]
            let status = statuses[i]
            let line = access.line(status, paired: "battery 82%")
            let defaultOpen = scene == "why-\(i)" || (focus == i && PhoneAccess.needsSettings(status))
            let isOpen = opened.map { $0 == i } ?? defaultOpen
            return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if variant == .a {
                    SetupRow(
                        access: access, line: line,
                        // This proposal marks limited access in coral, just like off.
                        status: PhoneAccess.needsSettings(status) ? .off : status, isOpen: isOpen,
                        toggle: {
                            opened = isOpen ? -1 : i
                        }
                    ) {
                        control(i, wide: false)
                    } detail: {
                        detail(i)
                    }
                } else {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                            ItemDisc(face: .symbol(access.symbol))
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                Text(access.title).font(.rowTitle)
                                Text(line).font(.line).foregroundStyle(
                                    PhoneAccess.needsSettings(status)
                                        ? Palette.flag : status == .allowed ? Palette.ok : Palette.muted)
                            }
                            Spacer(minLength: 0)
                        }
                        HStack {
                            Spacer(minLength: 0)
                            Button(isOpen ? "Why? ⌃" : "Why? ⌄") { opened = isOpen ? -1 : i }
                                .font(.heading).foregroundStyle(Palette.muted).buttonStyle(.plain)
                                .frame(minHeight: Metrics.tapTarget).accessibilityLabel("Why \(access.title)?")
                            control(i, wide: variant == .c)
                        }
                    }
                    .padding(variant == .c ? Metrics.Spacing.m : 0)
                    .background(
                        variant == .c ? Palette.tile : Color.clear, in: .rect(cornerRadius: Metrics.Radius.block))
                    if isOpen { detail(i).padding(.leading, Metrics.Spacing.l) }
                }
                if i == 1, scene.hasPrefix("pendant-") {
                    PendantPairingBox(name: "Omi", pairing: pairing, battery: state == "paired" ? 82 : nil)
                }
            }
        }

        private var pairing: PendantPairing {
            switch state {
            case "pairing": .pairing
            case "paired": .paired
            case "timeout": .failed("The pendant did not answer. Try again.")
            case "busy": .failed("Another app is using the pendant.")
            default: .looking
            }
        }

        @ViewBuilder private func control(_ i: Int, wide: Bool) -> some View {
            let status = statuses[i]
            let access = accesses[i]
            if scene == "permission-\(i)-asking" {
                quiet("Asking…")
            } else if i == 1 && ["pendant-looking", "pendant-pairing"].contains(scene) {
                quiet("Pairing…")
            } else if status == .notAsked || PhoneAccess.needsSettings(status) {
                let settings = PhoneAccess.needsSettings(status)
                let title = settings ? "Settings" : access.allow
                let target =
                    settings
                    ? "ios-settings"
                    : i == 1 && ["pendant-timeout", "pendant-busy"].contains(scene)
                        ? "pendant-looking"
                        : ["ios-notifications", "ios-bluetooth", "ios-location-first", "ios-microphone", "ios-health"][
                            i]
                if wide {
                    action(title, target, primary: !settings)
                } else {
                    SetupPill(title: title, isFilled: !settings) { scene = target }
                }
            }
        }

        @ViewBuilder private func detail(_ i: Int) -> some View {
            let access = accesses[i]
            let status = statuses[i]
            Text(access.why)
            SetupExample(access: access).allowsHitTesting(false)
            if access == .location && PhoneAccess.isWaiting(status) {
                Text("The iPhone asks twice").font(.rowTitle)
                NumberedSteps(steps: PhoneAccess.twice)
            }
            if let choices = access.choices, status == .notAsked || status == .skipped {
                Text(choices.heading).font(.rowTitle)
                ChoiceCards(options: choices.options, chosen: chosen[i] ?? (status == .skipped ? 2 : 0)) {
                    chosen[i] = $0
                    if access == .pendant && $0 == PhoneAccess.noPendantIndex { scene = "permission-1-skipped" }
                }
            }
            if PhoneAccess.needsSettings(status) {
                Text("To change it").font(.rowTitle)
                NumberedSteps(steps: access.fix(status))
            }
            if status == .notAsked, let note = access.note { quiet(note) }
        }

        private func quiet(_ words: String) -> some View {
            Text(words).font(.line).foregroundStyle(Palette.muted)
        }

        private func action(_ title: String, _ target: String, primary: Bool = true) -> some View {
            QuestionBlock(answers: [title], recommended: primary ? title : nil) { _ in scene = target }
        }

        private func tile<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m, content: content)
                .frame(maxWidth: .infinity, alignment: .leading).padding(Metrics.Spacing.m)
                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        private func turn<Content: View, Actions: View>(
            _ heading: String, _ copy: String,
            @ViewBuilder content: () -> Content, @ViewBuilder actions: () -> Actions
        ) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if variant == .a {
                    HStack(alignment: .top) {
                        ItemDisc(face: .symbol("bubble.left"))
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            Text(heading).font(.header)
                            quiet(copy)
                        }
                    }
                } else {
                    Text(heading).font(variant == .b ? .profileName : .question)
                    if variant == .b { Text(copy) } else { quiet(copy) }
                }
                if variant == .c { tile(content) } else { content() }
                actions()
            }
            .padding(variant == .a ? Metrics.Spacing.l : 0)
            .background(variant == .a ? Palette.card : Color.clear, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        @ViewBuilder private func checks(_ rows: [(String, String)]) -> some View {
            ForEach(rows.indices, id: \.self) { i in
                HStack {
                    if rows[i].0 == "ok" {
                        Image(systemName: "checkmark").foregroundStyle(Palette.ok)
                    } else if rows[i].0 == "bad" {
                        Image(systemName: "exclamationmark").foregroundStyle(Palette.flag)
                    } else {
                        StillRing(progress: rows[i].0 == "busy" ? 0.5 : 0)
                    }
                    Text(rows[i].1)
                }
            }
        }

        private func pair(_ id: String) -> some View {
            let first = ["start", "invalid"].contains(id)
            let heading =
                first || id == "confirm"
                ? "Pair with your Mac" : id == "working" ? "Pairing" : id == "done" ? "Paired" : "Not paired"
            return turn(heading, first ? "Once, takes a minute." : "studio-mac.example") {
                if first {
                    NumberedSteps(steps: ["Open Life on your Mac.", "Scan the code on its last step with the Camera."])
                    action("Paste link", "pair-confirm", primary: false)
                    if id == "invalid" { Text("That link isn’t a pairing link. Scan the code on your Mac again.") }
                } else if id == "confirm" {
                    tile {
                        quiet("This phone will connect to"); Text("Your Mac").font(.rowTitle)
                    }
                } else if id == "working" || id == "done" {
                    checks([
                        ("ok", "The link is valid"), (id == "done" ? "ok" : "busy", "The Mac accepts this phone"),
                        (id == "done" ? "ok" : "wait", "Your thread reads"),
                    ])
                } else if id == "partial" {
                    checks([("ok", "Your thread reads"), ("bad", "The voice connection did not answer")])
                    Text("Life is paired. The voice connection is not.")
                } else {
                    checks([("ok", "The link is valid"), ("bad", "The Mac did not accept this phone")])
                    Text("Your Mac could not be reached. Check that it is awake and online.")
                }
            } actions: {
                if id == "confirm" {
                    action("Pair this phone", "pair-working"); action("Cancel", "pair-start", primary: false)
                } else if id == "working" {
                    StepsLine(verb: "Checking", what: "your Mac")
                } else if id == "done" {
                    action("Done", "welcome")
                } else if !first {
                    action("Try again", "pair-working"); action("Cancel", "pair-start", primary: false)
                }
            }
        }

        @ViewBuilder private var apps: some View {
            if state == "known" {
                interview("ask")
            } else if state == "left" {
                Text("Whenever you’re ready").font(.profileName)
                Text("Sure. It waits with the rest, never a reminder.")
                later("Connect your messaging apps", "apps-empty")
            } else {
                let picking = ["empty", "selected"].contains(state)
                let selected = picks ?? (state == "empty" ? [] : [0, 1])
                turn(
                    "Connect your messaging apps",
                    "So I can read your chats and draft your replies: which of these do you use?"
                ) {
                    ForEach(Array(["Telegram", "Messenger", "Instagram"].enumerated()), id: \.offset) { i, name in
                        if picking || selected.contains(i) {
                            let connected = state == "done" || state == "partial" && i == 0
                            let result =
                                connected
                                ? "Connected"
                                : state == "busy" && i == 0
                                    ? "Signing in…" : ["partial", "failed"].contains(state) ? "Not yet" : ""
                            let row = Button {
                                var updated = selected
                                if !updated.insert(i).inserted { updated.remove(i) }
                                picks = updated
                            } label: {
                                HStack {
                                    ItemDisc(face: .symbol(selected.contains(i) ? "checkmark" : "circle"))
                                    VStack(alignment: .leading) {
                                        Text(name).font(.rowTitle)
                                        if !result.isEmpty {
                                            Text(result).font(.line).foregroundStyle(
                                                connected ? Palette.ok : Palette.muted)
                                        }
                                    }
                                    Spacer()
                                    if connected { Image(systemName: "checkmark").foregroundStyle(Palette.ok) }
                                }
                            }
                            .buttonStyle(.plain).disabled(!picking)
                            .accessibilityAddTraits(selected.contains(i) ? .isSelected : [])
                            if variant == .c { tile { row } } else { row }
                        }
                    }
                    quiet("Nothing is sent in your name unless you say Send.")
                } actions: {
                    if picking {
                        action(selected.isEmpty ? "Later" : "Connect", selected.isEmpty ? "apps-left" : "apps-busy")
                    } else if state == "busy" {
                        StepsLine(verb: "Signing in", what: "to Telegram")
                    } else {
                        Text(
                            state == "failed"
                                ? "Sure. It waits with the rest, never a reminder."
                                : "Done. Your connected chats arrive over the next hour.")
                    }
                }
            }
        }

        private var signIn: some View {
            turn(
                state == "web" ? "Sign in to LinkedIn" : "Sign in to Telegram",
                state == "web" ? "Network’s own page · illustrative only" : "Connect Telegram to Life."
            ) {
                switch state {
                case "starting": StepsLine(verb: "Opening", what: "Sign in")
                case "form", "form-ready":
                    tile {
                        Text("Phone number")
                        Button {
                            scene = "signin-form-ready"
                        } label: {
                            Text(state == "form-ready" ? "+1 202 555 0147" : "Example number")
                                .foregroundStyle(state == "form-ready" ? Palette.fg : Palette.muted)
                                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                                .padding(.horizontal, Metrics.Spacing.m)
                                .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
                        }.buttonStyle(.plain)
                    }
                case "code":
                    tile {
                        Text("Enter the code in Telegram").font(.rowTitle)
                        Text("274 896").font(.profileName)
                        action("Copy", "signin-code", primary: false)
                        quiet("Example code · waiting for Telegram to confirm")
                    }
                case "qr":
                    tile {
                        Text("Scan the code in your messaging app").font(.rowTitle)
                        Canvas { context, size in
                            let unit = size.width / 21
                            for i in 0..<441 where (i * 17 + i / 21 * 13) % 11 < 5 {
                                context.fill(
                                    Path(
                                        CGRect(
                                            x: CGFloat(i % 21) * unit, y: CGFloat(i / 21) * unit, width: unit,
                                            height: unit)), with: .color(Palette.on))
                            }
                        }
                        .frame(
                            width: Metrics.profileFace + Metrics.Spacing.xxl,
                            height: Metrics.profileFace + Metrics.Spacing.xxl
                        )
                        .padding(Metrics.Spacing.s).background(Palette.fg)
                        .frame(maxWidth: .infinity).accessibilityLabel("Illustrative code, not scannable")
                        quiet("Example only · not scannable")
                    }
                case "emoji":
                    tile {
                        Text("Confirm the matching symbols").font(.rowTitle)
                        Text("● ◆ ▲").font(.profileName).frame(maxWidth: .infinity)
                        quiet("Example only")
                    }
                case "web": tile { Text("Sign in using the app’s own sign-in page.") }
                case "sending": StepsLine(verb: "Checking", what: "your sign-in")
                case "failed": Text("Telegram did not accept the sign-in. Check the information and try again.")
                case "done": Label("Telegram connected.", systemImage: "checkmark").foregroundStyle(Palette.ok)
                default: Text("Telegram was not connected. Your other connections are unchanged.")
                }
            } actions: {
                switch state {
                case "form", "form-ready": action("Continue", "signin-sending").disabled(state == "form")
                case "code": StepsLine(verb: "Waiting", what: "for Telegram")
                case "qr": StepsLine(verb: "Waiting", what: "for the scan")
                case "emoji": StepsLine(verb: "Waiting", what: "for confirmation")
                case "web": action("Close", "signin-cancel", primary: false)
                case "failed": action("Try again", "signin-form")
                case "done": action("Done", "apps-partial")
                case "cancel": action("Done", "apps-failed")
                default: EmptyView()
                }
            }
        }

        private func later(_ title: String, _ target: String) -> some View {
            ThreadItemRow(
                title: title, state: .later, icon: .bubble, line: "From setup · Later", toggle: { scene = target }
            ) {
                EmptyView()
            }
        }

        @ViewBuilder private func interview(_ id: String) -> some View {
            switch id {
            case "complete":
                Text("Hi Niko").font(.greeting)
            case "left", "resume":
                Text("Hi Niko").font(.profileName)
                Text("Sure. It waits with the rest, never a reminder.")
                later("Tell Life what’s going on", "interview-ask")
                if id == "resume" { later("Connect your messaging apps", "apps-empty") }
            case "ask", "typing", "speaking":
                turn("What should I know about you?", OnboardingStep.setupInterview.why) {
                    Text("Just talk.")
                } actions: {
                    action("Later", "interview-left", primary: false)
                }
            case "heard", "working":
                Text(words).font(.question)
                StepsLine(verb: id == "heard" ? "Heard" : "Finding", what: id == "heard" ? "" : "what needs to happen")
            case "reply":
                quiet(words)
                turn("Call the movers on Thursday", "Added to your list.") {
                    Text("I’ll keep this on your list so it doesn’t get lost.")
                } actions: {
                    EmptyView()
                }
            default:
                turn("I couldn’t add that yet", words) {
                    Text("Your words are here. Try again when Life is reachable.")
                } actions: {
                    action("Try again", "interview-working")
                }
            }
        }

        private var nativeCopy: (String, String, [(String, String)]) {
            switch state {
            case "notifications":
                (
                    "Allow notifications?", "Life can notify you when something needs you.",
                    [("Don’t Allow", "permission-0-off"), ("Allow", "ios-focus")]
                )
            case "focus":
                (
                    "Share Focus Status?", "Life can stay quiet when you are in a Focus.",
                    [("Don’t Allow", "permission-0-allowed"), ("Allow", "permission-0-allowed")]
                )
            case "bluetooth":
                (
                    "Allow Bluetooth?", "Life uses Bluetooth to reach your pendant.",
                    [("Don’t Allow", "permission-1-off"), ("Allow", "pendant-looking")]
                )
            case "location-first":
                (
                    "Allow Life to use your location?", "Each conversation gets the place it happened.",
                    [
                        ("Don’t Allow", "permission-2-off"), ("Allow Once", "permission-2-limited"),
                        ("Allow While Using App", "permission-2-half"),
                    ]
                )
            case "location-second":
                (
                    "Allow Life to use your location in the background?",
                    "Keep adding places even with the app closed.",
                    [
                        ("Keep Only While Using", "permission-2-limited"),
                        ("Change to Always Allow", "permission-2-allowed"),
                    ]
                )
            case "microphone":
                (
                    "Allow microphone access?", "Hold the mic and talk to Life.",
                    [("Don’t Allow", "permission-3-off"), ("Allow", "permission-3-allowed")]
                )
            case "health":
                (
                    "Health Access", "Choose what Life may read.",
                    [("Don’t Allow", "permission-4-asked"), ("Allow", "permission-4-asked")]
                )
            case "settings": ("iOS Settings", "Return to Life after changing access.", [("Back to Life", "mixed")])
            default:
                (
                    "Allow local network access?", "Reach your Mac on this Wi-Fi.",
                    [("Don’t Allow", "welcome"), ("Allow", "welcome")]
                )
            }
        }

        private var nativePrompt: some View {
            let (title, copy, actions) = nativeCopy
            return ZStack {
                Palette.bg.opacity(Metrics.Opacity.dim)
                VStack(spacing: Metrics.Spacing.m) {
                    Text(title).font(.header)
                    Text(copy).multilineTextAlignment(.center)
                    if state == "health" {
                        ForEach(["Sleep", "Workouts"], id: \.self) { label in
                            Toggle(
                                label,
                                isOn: Binding(
                                    get: { healthPicks.contains(label) },
                                    set: { on in
                                        if on { healthPicks.insert(label) } else { healthPicks.remove(label) }
                                    }))
                        }
                    }
                    if state == "settings" {
                        tile {
                            Text("Life").font(.rowTitle); Text("Location · While Using");
                            quiet("Choose Always in Location settings.")
                        }
                    }
                    ForEach(actions.indices, id: \.self) { i in
                        action(actions[i].0, actions[i].1, primary: i == actions.count - 1)
                    }
                    quiet("Illustrative system prompt")
                }
                .padding(Metrics.Spacing.xl).background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.sheet))
                .padding(Metrics.Spacing.xl)
            }
        }
    }
#endif
