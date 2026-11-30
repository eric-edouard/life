#if DEBUG
    import SwiftUI

    extension CatalogView {
        static var isPendantComparisonLaunch: Bool {
            CommandLine.arguments.drop { $0 != "-catalog" }.dropFirst().first == "pendant"
        }

        /// -catalog pendant [a|b|c] [scene id] [dark|light]
        static func pendantComparison(_ arguments: [String]) -> some View {
            PendantComparison(
                direction: Direction(rawValue: arguments.first ?? "") ?? .a,
                sceneID: arguments.dropFirst().first ?? "recording",
                theme: arguments.dropFirst(2).first == "light" ? .light : .dark)
        }
    }

    private enum Direction: String, CaseIterable {
        case a, b, c

        var label: String {
            switch self {
            case .a: "A · At a glance"
            case .b: "B · In context"
            case .c: "C · Within reach"
            }
        }
    }

    /// The dated design's fictional scenes; no capture, settings, connectivity or upload store.
    private struct PendantScene: Decodable, Identifiable {
        struct Incident: Decodable {
            let title: String
            let detail: String
            let choices: [String]
            let evidence: String?
            let busy: String?
            let error: String?
        }

        struct Fault: Decodable {
            let title: String
            let detail: String
            let recovery: String
        }

        let id: String
        let label: String
        let surface: String
        let title: String?
        let recording: Bool?
        let tone: String?
        let detail: String?
        let fix: String?
        let result: String?
        let success: String?
        let extra: String?
        let recovery: String?
        let primary: String?
        let busy: String?
        let cancel: Bool?
        let locked: Bool?
        let noReplace: Bool?
        let checks: Int?
        let failed: Int?
        let replaceChecks: Int?
        let incident: Incident?
        let extraIncident: Incident?
        let second: Fault?
        let duo: Bool?
        let next: String?
        let returnTo: String?
        let back: String?

        var hasDetails: Bool {
            [detail, fix, result, success, extra].contains { !($0 ?? "").isEmpty }
        }
    }

    private struct PendantSceneGroup: Decodable, Identifiable {
        let name: String
        let scenes: [PendantScene]
        var id: String { name }
    }

    private struct PendantComparison: View {
        @State var direction: Direction
        @State var sceneID: String
        @State var theme: ColorScheme
        @Environment(\.dynamicTypeSize) private var textSize
        @State private var previousIncident: String?
        @State private var door = OutsideThreadDoor()

        private static let groups: [PendantSceneGroup] = {
            guard
                let groups = try? JSONDecoder().decode(
                    [PendantSceneGroup].self, from: Data(PendantComparisonFixtures.json.utf8))
            else { preconditionFailure("The comparison fixtures did not decode") }
            return groups
        }()
        private static let scenes = Dictionary(
            uniqueKeysWithValues: groups.flatMap(\.scenes).map { ($0.id, $0) })

        private var selected: PendantScene {
            guard let scene = Self.scenes[sceneID] ?? Self.scenes["recording"] else {
                preconditionFailure("The comparison is missing its recording fixture")
            }
            return scene
        }
        private var scene: PendantScene {
            if let back = selected.back { return Self.scenes[previousIncident ?? back] ?? selected }
            return selected
        }

        var body: some View {
            VStack(spacing: 0) {
                controls
                if scene.surface == "Thread" {
                    entry(scene)
                } else {
                    page(scene)
                }
            }
            .font(.body15)
            .foregroundStyle(Palette.fg)
            .tint(Palette.fg)
            .background(Palette.sheet.ignoresSafeArea())
            .preferredColorScheme(theme)
            .outsideThreadDoor(door)
            .onChange(of: sceneID, initial: true) { _, _ in
                if selected.surface == "Confirmation" { confirm(selected) }
            }
        }

        private var controls: some View {
            VStack(spacing: Metrics.Spacing.s) {
                HStack(spacing: Metrics.Spacing.m) {
                    Menu {
                        Picker("Direction", selection: $direction) {
                            ForEach(Direction.allCases, id: \.self) { choice in
                                Text(choice.label).tag(choice)
                            }
                        }
                    } label: {
                        Label(direction.label, systemImage: "chevron.down")
                            .font(.heading)
                            .frame(minHeight: Metrics.tapTarget)
                    }
                    Spacer(minLength: 0)
                    Button {
                        theme = theme == .dark ? .light : .dark
                    } label: {
                        Image(systemName: theme == .dark ? "sun.max" : "moon")
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    }
                    .accessibilityLabel(theme == .dark ? "Light theme" : "Dark theme")
                }
                HStack {
                    Menu {
                        ForEach(Self.groups) { group in
                            Section(group.name) {
                                ForEach(group.scenes) { example in
                                    Button(example.label) {
                                        previousIncident = nil
                                        go(example.id)
                                    }
                                }
                            }
                        }
                    } label: {
                        Label(selected.label, systemImage: "chevron.down")
                            .font(.heading)
                            .frame(minHeight: Metrics.tapTarget)
                    }
                    Spacer(minLength: 0)
                    if let next = selected.returnTo {
                        Button("Advance example") { go(next) }
                            .buttonStyle(.pill(.quiet, size: .compact))
                            .fixedSize(horizontal: true, vertical: false)
                    }
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .background(Palette.card)
            // Gallery chrome is separate from the prototype; keep room for its unrestricted Dynamic Type.
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }

        private func page(_ s: PendantScene) -> some View {
            VStack(spacing: Metrics.Spacing.l) {
                if s.locked == true {
                    Text(surfaceLabel(s)).font(.rowTitle)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .frame(minHeight: Metrics.tapTarget)
                } else {
                    SheetHeader(title: surfaceLabel(s), font: .rowTitle) { close(s) }
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        identity(s)
                        if direction == .b, s.hasDetails {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                                details(s)
                                if s.recovery != nil { mainAction(s) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(Metrics.cardPadding)
                            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
                        } else {
                            details(s)
                        }
                        checks(s)
                        if direction != .c, !(direction == .b && s.hasDetails && s.recovery != nil) {
                            mainAction(s)
                        }
                        if let second = s.second {
                            if direction == .c { mainAction(s) }
                            Text(second.title).font(.rowTitle)
                            Text(second.detail).foregroundStyle(Palette.muted)
                            QuestionBlock(answers: [second.recovery], recommended: second.recovery) { recover($0, s) }
                        }
                        if let incident = s.extraIncident { incidentCard(incident, from: s) }
                        if let incident = s.incident { incidentCard(incident, from: s) }
                        // At accessibility sizes the fixed actions can be taller than the viewport.
                        if textSize.isAccessibilitySize {
                            if direction == .c, s.second == nil { mainAction(s) }
                            replaceLink(s)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, Metrics.Spacing.l)
                }
                .id(s.id)
                .scrollBounceBehavior(.basedOnSize)
                if !textSize.isAccessibilitySize {
                    if direction == .c, s.second == nil { mainAction(s) }
                    replaceLink(s)
                }
            }
            .padding(.horizontal, Metrics.gutter)
            .padding(.vertical, Metrics.Spacing.l)
            .readingWidth()
        }

        @ViewBuilder private func replaceLink(_ s: PendantScene) -> some View {
            if s.surface == "Pendant", s.noReplace != true {
                let button = Button("Replace pendant") { go("replace-held") }
                    .buttonStyle(.pill(.quiet, size: textSize.isAccessibilitySize ? .row : .compact))
                if textSize.isAccessibilitySize { button } else { button.fixedSize(horizontal: true, vertical: false) }
            }
        }

        private func surfaceLabel(_ s: PendantScene) -> String {
            switch s.surface {
            case "Pair": "Pair pendant"
            case "Replace": "Replace pendant"
            default: "Pendant"
            }
        }

        @ViewBuilder private func identity(_ s: PendantScene) -> some View {
            let hasLight = s.surface != "Replace" || s.tone != nil
            let heading = Text(s.title ?? "").font(.profileName)
            if direction == .a {
                VStack(spacing: Metrics.Spacing.xl) {
                    if hasLight { light(s, size: Metrics.Tile.light * 0.8) }
                    heading.multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, Metrics.Spacing.xl)
                .padding(.bottom, Metrics.Spacing.m)
            } else {
                HStack(spacing: Metrics.Spacing.l) {
                    if hasLight, direction == .b { light(s, size: Metrics.disc * 0.9) }
                    heading
                    Spacer(minLength: 0)
                    if hasLight, direction == .c { light(s, size: Metrics.disc * 0.9) }
                }
            }
        }

        private func light(_ s: PendantScene, size: CGFloat) -> some View {
            let color: Color = s.tone == "flag" ? Palette.flag : s.tone == "ok" ? Palette.ok : Palette.fg
            let filled = s.recording == true || s.tone == "flag" || s.tone == "ok"
            return ZStack {
                if filled {
                    if size <= Metrics.reactionMark {
                        StateDot(color: color, isLit: s.recording == true && s.tone != "flag")
                            .scaleEffect(size / Metrics.dot)
                    } else {
                        ComparisonLight(color: color, isLit: s.recording == true && s.tone != "flag")
                    }
                } else {
                    Circle().strokeBorder(color, lineWidth: size / 18)
                }
                if s.tone == "flag" || s.tone == "ok" {
                    Image(systemName: s.tone == "ok" ? "checkmark" : "exclamationmark")
                        .resizable().scaledToFit()
                        .frame(width: size * 0.46, height: size * 0.60)
                        .foregroundStyle(Palette.on)
                }
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
        }

        @ViewBuilder private func details(_ s: PendantScene) -> some View {
            if let detail = s.detail { Text(detail).foregroundStyle(Palette.muted) }
            if let fix = s.fix, !fix.isEmpty { Text(fix).font(.bodyStrong) }
            if let result = s.result { Text(result).foregroundStyle(Palette.flag) }
            if let success = s.success { StateMark(glyph: .ok, word: success) }
            if let extra = s.extra { Text(extra).foregroundStyle(Palette.muted) }
        }

        @ViewBuilder private func checks(_ s: PendantScene) -> some View {
            if let passed = s.checks ?? s.replaceChecks {
                let words =
                    s.checks != nil
                    ? ["Found", "Paired with this phone", passed == 3 ? "First sync, 12:51" : "First sync"]
                    : ["Uploading what is left", "Forgetting this pendant"]
                let lines = CheckLine.lines(s.id, words, passed: passed, failedAt: s.failed, isRunning: s.busy != nil)
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ForEach(lines) { line in
                        HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                            Group {
                                switch line.mark {
                                case .passed: StateGlyph.ok
                                case .failed: StateGlyph.flag
                                case .running, .waiting: StillRing(progress: 0).accessibilityHidden(true)
                                }
                            }
                            .frame(width: Metrics.pie)
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                Text(line.text).font(.bodyStrong)
                                Text(outcome(line.mark)).font(.line)
                                    .foregroundStyle(line.mark == .failed ? Palette.flag : Palette.muted)
                            }
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(Metrics.cardPadding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
            }
        }

        private func outcome(_ mark: CheckLine.Mark) -> String {
            switch mark {
            case .passed: "Done"
            case .failed: "Not done"
            case .running: "In progress"
            case .waiting: "Waiting"
            }
        }

        @ViewBuilder private func mainAction(_ s: PendantScene) -> some View {
            if let busy = s.busy {
                StepsLine(verb: busy).frame(maxWidth: .infinity)
                if s.cancel == true {
                    QuestionBlock(answers: ["Cancel"]) { _ in close(s) }
                }
            } else if let primary = s.primary {
                QuestionBlock(answers: s.cancel == true ? ["Cancel", primary] : [primary], recommended: primary) {
                    if $0 == "Cancel" { close(s) } else { go(s.next) }
                }
            } else if let recovery = s.recovery {
                QuestionBlock(answers: [recovery], recommended: recovery) { recover($0, s) }
            } else if let recording = s.recording {
                SettingsBlock {
                    SettingSwitchRow(title: recording ? "Pendant records" : "Pendant records · Off", isOn: recording) {
                        on in
                        go(on ? "resuming" : "pausing")
                    }
                }
            }
        }

        private func incidentCard(_ i: PendantScene.Incident, from s: PendantScene) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                Text(i.title).font(.rowTitle)
                Text(i.detail).foregroundStyle(Palette.muted)
                if let error = i.error { Text(error).foregroundStyle(Palette.flag) }
                if let busy = i.busy { StepsLine(verb: busy) }
                if let evidence = i.evidence { Text(evidence).foregroundStyle(Palette.muted) }
                ForEach(i.choices, id: \.self) { word in
                    QuestionBlock(answers: [word]) { chooseIncident($0, from: s) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(Metrics.cardPadding)
            .background(
                direction == .b ? Palette.card : Palette.tile,
                in: .rect(cornerRadius: direction == .b ? Metrics.Radius.sheet : Metrics.Radius.block))
        }

        private func entry(_ s: PendantScene) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                HStack {
                    if s.duo == true { Spacer() }
                    Text("2").font(.rowTitle)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(Palette.tint, in: .circle)
                        .accessibilityLabel("2 items")
                    if s.duo != true { Spacer() }
                    Button {
                        go(s.next)
                    } label: {
                        light(s, size: Metrics.reactionMark * 0.75)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    }
                    .accessibilityLabel(s.label)
                }
                Text("What's next?").foregroundStyle(Palette.muted)
                Text("Lunch at 1:00").font(.question)
                Text("You have time to walk there.")
                Spacer()
                Text("Ask Life").foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(Metrics.cardPadding).card()
            }
            .padding(Metrics.gutter)
        }

        private func go(_ id: String?) {
            guard let id, Self.scenes[id] != nil else { return }
            sceneID = id
        }

        private func close(_ s: PendantScene) {
            if let back = s.back {
                go(previousIncident ?? back)
                previousIncident = nil
            } else if s.surface == "Pair" {
                go("none")
            } else if s.surface == "Replace" {
                go("recording")
            } else {
                go(
                    s.tone == "flag"
                        ? "entry-needs"
                        : s.recording == true
                            ? "entry-recording"
                            : s.recording == false ? "entry-paused" : "entry-checking")
            }
        }

        private func recover(_ action: String, _ s: PendantScene) {
            if action == "Open Settings" {
                door.open(
                    .confirm(
                        .init(
                            title: "Open Settings", message: "Example only. No device settings are changed.",
                            action: "Done", act: {})))
            } else {
                go(action == "Try again" ? "reconnecting" : "recovering")
            }
        }

        private func confirm(_ s: PendantScene) {
            guard let title = s.title, let primary = s.primary else { return }
            door.open(
                .confirm(.init(title: title, message: s.detail ?? "", action: primary, act: { go(s.next) })),
                closed: { if sceneID == s.id { close(s) } })
        }

        private func chooseIncident(_ choice: String, from s: PendantScene) {
            previousIncident = s.id
            switch choice {
            case "Keep saved copy": go("confirm-saved")
            case "Use new copy": go("confirm-new")
            case "Accept as gaps": go("confirm-gaps")
            default: go("confirm-gap")
            }
        }
    }

    /// Larger face of the recording light; uses the same motion and Reduce Motion policy as StateDot.
    private struct ComparisonLight: View {
        let color: Color
        let isLit: Bool
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        @State private var isDim = false

        var body: some View {
            Circle().fill(color)
                .opacity(isLit && !reduceMotion && isDim ? Metrics.Opacity.dim : 1)
                .animation(isLit && !reduceMotion ? Motion.breath : nil, value: isDim)
                .onAppear { isDim = isLit }
        }
    }

#endif
