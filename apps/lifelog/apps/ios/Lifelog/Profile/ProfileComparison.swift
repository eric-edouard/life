#if DEBUG
    import SwiftUI

    // The dated design's resolved fictional presentation data, never a LifeStore read.
    private struct ProfileFixtures: Decodable {
        let profiles: [Profile]
        let states: [Scene]

        struct Scene: Decodable, Identifiable {
            let id: String
            let label: String
            let profile: Int
            let phase: String?
            let matter: String?
            let matterPhase: String?
            let askOpen: [String]?
            let answers: [String: String]?
            let answerError: String?
            let about: String?
        }

        struct Profile: Decodable {
            struct Row: Decodable { let party: Party }
            struct Party: Decodable {
                let name: String
                let line: String?
                let picture: String?
                let isOrganization: Bool?
            }
            struct Ask: Decodable, Identifiable {
                struct Card: Decodable {
                    struct Option: Decodable { let label: String }
                    let title: String
                    let context: String
                    let options: [Option]
                }
                let ref: String
                let state: String
                let line: String
                let card: Card
                var id: String { ref }
                var mark: Glyph.Mark { ["lunch", "time"].contains(ref) ? .calendar : .doc }
            }
            struct Matter: Decodable, Identifiable {
                struct Goal: Decodable { let text: String }
                let id: String
                let name: String
                let needsYou: Bool
                let goal: Goal?
                let situation: [Part]
                let checks: [Ask]
            }
            struct Part: Decodable {
                let heading: String
                let markdown: String
                let inferred: Bool?
            }
            struct Detail: Decodable {
                let kind: String
                let text: String
                var key: String { text.components(separatedBy: " · ").first ?? "" }
                var value: String { text.components(separatedBy: " · ").dropFirst().joined(separator: " · ") }
            }
            struct Reach: Decodable {
                struct Account: Decodable { let handle: String; let title: String? }
                let network: String
                let label: String
                let accounts: [Account]
            }

            let row: Row
            let asks: [Ask]
            let open: [Matter]
            let situation: [Part]
            let details: [Detail]
            let reach: [Reach]

            var allAsks: [Ask] { asks + open.flatMap(\.checks) }
        }

        static func load() -> Self? {
            guard let url = Bundle.main.url(forResource: "profile-comparison", withExtension: "json"),
                let data = try? Data(contentsOf: url)
            else { return nil }
            return try? JSONDecoder().decode(Self.self, from: data)
        }
    }

    extension CatalogView {
        static func profileComparison(scrolled: CGFloat) -> some View {
            ProfileComparisonGallery(scrolled: scrolled)
        }
    }

    private struct ProfileComparisonGallery: View {
        private enum Direction: String, CaseIterable {
            case a, b, c
            var label: String {
                switch self {
                case .a: "A · Personal"
                case .b: "B · Brief"
                case .c: "C · Reading"
                }
            }
        }

        private let fixtures = ProfileFixtures.load()
        private let scrolled: CGFloat
        @State private var direction: Direction
        @State private var sceneID: String
        @State private var isLight: Bool
        private let hidesControls = CommandLine.arguments.contains("-profileScreenshot")

        init(scrolled: CGFloat) {
            self.scrolled = scrolled
            func argument(_ key: String) -> String? {
                CommandLine.arguments.drop { $0 != key }.dropFirst().first
            }
            _direction = State(initialValue: Direction(rawValue: argument("-profileDirection") ?? "") ?? .a)
            _sceneID = State(initialValue: argument("-profileScene") ?? "full")
            _isLight = State(initialValue: argument("-profileTheme") == "light")
        }

        var body: some View {
            VStack(spacing: 0) {
                if let fixtures, let scene = fixtures.states.first(where: { $0.id == sceneID }),
                    fixtures.profiles.indices.contains(scene.profile)
                {
                    if !hidesControls {
                        VStack(spacing: Metrics.Spacing.s) {
                            Picker("Direction", selection: $direction) {
                                ForEach(Direction.allCases, id: \.self) { Text($0.label).tag($0) }
                            }.pickerStyle(.segmented)
                            HStack {
                                Picker("Scene", selection: $sceneID) {
                                    ForEach(fixtures.states) { Text($0.label).tag($0.id) }
                                }
                                Spacer()
                                Button(isLight ? "Dark" : "Light") { isLight.toggle() }
                                    .buttonStyle(.pill(.quiet, size: .compact))
                                    .accessibilityLabel(isLight ? "Switch to dark theme" : "Switch to light theme")
                            }
                        }.padding(Metrics.Spacing.s)
                    }
                    Specimen(
                        profile: fixtures.profiles[scene.profile], scene: scene, direction: direction,
                        scrolled: scrolled
                    )
                    .id(sceneID)
                } else {
                    NoticeBlock(title: "Comparison fixture unavailable.")
                }
            }
            .foregroundStyle(Palette.fg).font(.body15)
            .background(Palette.bg.ignoresSafeArea())
            .overlay {
                let phase = fixtures?.states.first(where: { $0.id == sceneID })?.phase
                EdgeView(
                    state: phase == "loading"
                        ? .working
                        : ["unreachable", "staleOffline", "notPaired"].contains(phase ?? "") ? .still : .rest)
            }
            .preferredColorScheme(isLight ? .light : .dark)
        }

        private struct Specimen: View {
            typealias Profile = ProfileFixtures.Profile
            let profile: Profile
            let scene: ProfileFixtures.Scene
            let direction: Direction
            @Environment(\.dynamicTypeSize) private var typeSize
            @State private var opened: Set<String>
            @State private var answers: [String: String]
            @State private var matter: String?
            @State private var matterPhase: String
            @State private var answerError: String?
            @State private var about: String?
            @State private var words = ""
            @State private var feedback = ""
            @State private var position: ScrollPosition

            init(profile: Profile, scene: ProfileFixtures.Scene, direction: Direction, scrolled: CGFloat) {
                self.profile = profile
                self.scene = scene
                self.direction = direction
                _opened = State(initialValue: Set(scene.askOpen ?? []))
                _answers = State(initialValue: scene.answers ?? [:])
                _matter = State(initialValue: scene.matter)
                _matterPhase = State(initialValue: scene.matterPhase ?? "loaded")
                _answerError = State(initialValue: scene.answerError)
                _about = State(initialValue: scene.about)
                _position = State(initialValue: ScrollPosition(y: scrolled))
            }

            private var party: Profile.Party { profile.row.party }
            private var phase: String { scene.phase ?? "loaded" }
            private var count: Int { profile.allAsks.filter { $0.state == "needs_you" && answers[$0.id] == nil }.count }

            var body: some View {
                VStack(spacing: Metrics.Spacing.m) {
                    HStack {
                        Text("\(count)").font(.rowTitle)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).background(
                                Palette.tint, in: .circle
                            )
                            .accessibilityLabel("\(count) open asks")
                        Spacer()
                        Circle().fill(Palette.fg).frame(width: Metrics.dot, height: Metrics.dot)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).background(
                                Palette.tint, in: .circle
                            )
                            .accessibilityLabel("Pendant")
                    }
                    ScrollView {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                            Text(party.name).font(.line).foregroundStyle(Palette.muted)
                            content
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.scrollPosition($position)
                    if !feedback.isEmpty { Text(feedback).font(.line).foregroundStyle(Palette.muted) }
                    field
                }
                .padding(.horizontal, Metrics.gutter)
                .frame(maxWidth: Metrics.phoneWidth).frame(maxWidth: .infinity)
            }

            @ViewBuilder private var content: some View {
                if phase == "loading" {
                    StepsLine(verb: "Opening", what: "\(party.name)’s profile").padding(.top, Metrics.Spacing.xxl)
                } else if ["failed", "unreachable", "notPaired"].contains(phase) {
                    notice(phase)
                } else {
                    if phase != "loaded" { notice(phase) }
                    identity
                    if !profile.asks.isEmpty {
                        section(profile.asks.contains { $0.state == "needs_you" } ? "Needs you" : "Asks") {
                            askRows(profile.asks)
                        }
                    }
                    if !profile.open.isEmpty { section("Open matters") { matters } }
                    if direction == .b {
                        contacts; details; reading(profile.situation)
                    } else if direction == .c {
                        reading(profile.situation); contacts; details
                    } else {
                        reading(profile.situation); details; contacts
                    }
                }
            }

            private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(title).font(.heading).foregroundStyle(Palette.muted).accessibilityAddTraits(.isHeader)
                    content()
                }.frame(maxWidth: .infinity, alignment: .leading)
            }

            private func portrait(_ size: CGFloat) -> some View {
                Group {
                    if let picture = party.picture {
                        Image(picture == "studio.svg" ? "ComparisonStudio" : "ComparisonPortrait")
                            .resizable().scaledToFill()
                    } else {
                        let initials =
                            party.isOrganization == true
                            ? party.name.split(separator: " ").filter { $0 != "&" }.prefix(2).compactMap(\.first).map(
                                String.init
                            ).joined()
                            : String(party.name.prefix(1))
                        Text(initials).font(.profileName).foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, maxHeight: .infinity).background(Palette.tint)
                    }
                }.frame(width: size, height: size).clipShape(.circle).accessibilityHidden(true)
            }

            private var identity: some View {
                let head = VStack(alignment: direction == .a ? .center : .leading, spacing: Metrics.Spacing.xs) {
                    Text(party.name).font(.profileName).accessibilityAddTraits(.isHeader)
                    if let line = party.line { Text(line).foregroundStyle(Palette.muted) }
                }.multilineTextAlignment(direction == .a ? .center : .leading)
                return Group {
                    if direction == .a {
                        VStack(spacing: Metrics.Spacing.s) {
                            portrait(Metrics.profileFace); head
                        }
                        .frame(maxWidth: .infinity)
                    } else {
                        HStack(spacing: Metrics.Spacing.l) {
                            if direction == .b {
                                portrait(Metrics.profileFace * 2 / 3); head; Spacer(minLength: 0)
                            } else {
                                head; Spacer(minLength: 0); portrait(Metrics.profileFace * 5 / 6)
                            }
                        }
                    }
                }
            }

            @ViewBuilder private func reading(_ parts: [Profile.Part]) -> some View {
                if !parts.isEmpty {
                    if direction == .a {
                        ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                            section(part.heading) { paragraph(part) }
                        }
                    } else {
                        section("Life’s reading") {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                                ForEach(Array(parts.enumerated()), id: \.offset) { index, part in
                                    if direction == .b {
                                        section(part.heading) { paragraph(part) }
                                    } else if index == 0 {
                                        paragraph(part).font(.header)
                                    } else {
                                        Text(
                                            "\(Text(part.heading + ". ").font(TypeStep.bodyBold.font(at: typeSize)))\(Text(part.markdown))"
                                        )
                                        .foregroundStyle(part.inferred == true ? Palette.ai : Palette.fg)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            private func paragraph(_ part: Profile.Part) -> some View {
                Text(part.markdown).foregroundStyle(part.inferred == true ? Palette.ai : Palette.fg)
            }

            @ViewBuilder private var details: some View {
                if !profile.details.isEmpty {
                    section("Details") {
                        if direction == .b {
                            LazyVGrid(
                                columns: [
                                    GridItem(
                                        .adaptive(minimum: Metrics.profileFace + Metrics.disc), alignment: .leading)
                                ], alignment: .leading
                            ) {
                                ForEach(Array(profile.details.enumerated()), id: \.offset) { _, detail in
                                    VStack(alignment: .leading) {
                                        Text(detail.key).font(.line).foregroundStyle(Palette.muted)
                                        Text(detail.value)
                                    }
                                }
                            }
                        } else {
                            ForEach(Array(profile.details.enumerated()), id: \.offset) { _, detail in
                                if direction == .a {
                                    Text(detail.text).foregroundStyle(Palette.muted)
                                } else {
                                    HStack(alignment: .firstTextBaseline) {
                                        Text(detail.key).foregroundStyle(Palette.muted)
                                        Spacer()
                                        Text(detail.value).multilineTextAlignment(.trailing)
                                    }
                                }
                            }
                        }
                    }
                }
            }

            @ViewBuilder private var contacts: some View {
                let accounts = profile.reach.flatMap { reach in reach.accounts.map { (reach, $0) } }
                if !accounts.isEmpty {
                    section(direction == .a ? "Reach them" : "Contact") {
                        HStack(spacing: Metrics.Spacing.s) {
                            ForEach(Array(accounts.enumerated()), id: \.offset) { _, entry in
                                let name = "\(entry.0.label), \(entry.1.title ?? entry.1.handle)"
                                Button {
                                    feedback = "Preview only · opens \(name)"
                                } label: {
                                    NetworkMark(network: entry.0.network, size: Metrics.Spacing.xl)
                                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                                        .background(Palette.tint, in: .circle)
                                }.buttonStyle(.plain).accessibilityLabel(name)
                            }
                        }.frame(maxWidth: .infinity, alignment: direction == .a ? .center : .leading)
                    }
                }
            }

            private func askRows(_ items: [Profile.Ask]) -> some View {
                ForEach(items) { ask in
                    let outcome = answers[ask.id]
                    let isOpen = opened.contains(ask.id) && outcome == nil
                    let canFold = outcome == nil && ["needs_you", "queued", "under_way"].contains(ask.state)
                    ThreadItemRow(
                        title: ask.card.title, state: itemState(ask), icon: ask.mark,
                        line: itemLine(ask), isOpen: isOpen && canFold,
                        pill: outcome == "Later"
                            ? RowPill(title: "Undo", id: nil) {
                                answers[ask.id] = nil; opened.insert(ask.id)
                            } : nil,
                        canFold: canFold, isAlone: items.count == 1 && ask.state == "needs_you",
                        toggle: {
                            guard canFold else { return }
                            if !opened.insert(ask.id).inserted {
                                opened.remove(ask.id); if about == ask.id { about = nil }
                            }
                        }
                    ) {
                        askBody(ask)
                    }
                }
            }

            private func itemState(_ ask: Profile.Ask) -> ItemState {
                if let answer = answers[ask.id] { return answer == "Later" ? .later : .settled }
                switch ask.state {
                case "queued": return .queued
                case "under_way": return .underWay(progress: 0.4, estimate: nil)
                case "waiting_on_someone": return .waitingOnSomeone
                case "settled": return .settled
                case "outdated": return .outdated
                default: return .needsYou
                }
            }

            private func itemLine(_ ask: Profile.Ask) -> String {
                if let answer = answers[ask.id] { return answer == "Later" ? "Later · parked" : answer }
                switch ask.state {
                case "queued": return "Goes when you’re back"
                case "waiting_on_someone": return "Waiting for a reply"
                case "settled": return "Done"
                case "outdated": return "Replaced by a newer request"
                default: return ask.line
                }
            }

            @ViewBuilder private func askBody(_ ask: Profile.Ask) -> some View {
                let tell = AnswerPills.Tell(phase: about == ask.id ? .armed : .idle) {
                    about = about == ask.id ? nil : ask.id
                }
                Text(ask.card.context)
                if ask.state == "needs_you" {
                    let options = ask.card.options.map(\.label)
                    AnswerPills(
                        answers: options, recommended: options.first,
                        say: { label in
                            answers[ask.id] =
                                label == "Later" ? label : ask.id == "lunch" ? "Confirmed" : label + " chosen"
                            if about == ask.id { about = nil }
                            if answerError == ask.id { answerError = nil }
                        }, tell: tell)
                    if answerError == ask.id {
                        Text("Not confirmed · Life didn’t receive the answer. Try again.").font(.line).foregroundStyle(
                            Palette.flag)
                    }
                } else if ask.state == "under_way" {
                    Button("Tell Life", action: tell.tap).buttonStyle(.pill(about == ask.id ? .filled : .quiet))
                }
            }

            private var matters: some View {
                ForEach(profile.open.prefix(3)) { item in
                    Button {
                        matter = matter == item.id ? nil : item.id
                        matterPhase = "loaded"
                        if item.checks.count == 1 { opened.insert(item.checks[0].id) }
                    } label: {
                        HStack(spacing: Metrics.Spacing.m) {
                            if direction == .b { ItemDisc(face: nil, icon: .doc) }
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                Text(item.name).font(.rowTitle)
                                if direction != .c && item.needsYou { needsYou }
                            }
                            Spacer()
                            if direction == .c && item.needsYou { needsYou }
                            Glyph(.fold, size: Metrics.Spacing.l).rotationEffect(.degrees(matter == item.id ? 0 : 180))
                                .foregroundStyle(Palette.muted)
                        }.frame(minHeight: Metrics.tapTarget).padding(
                            .vertical, direction == .b ? Metrics.Spacing.s : 0
                        ).contentShape(.rect)
                    }.buttonStyle(.plain).accessibilityHint(matter == item.id ? "Folds" : "Unfolds")
                    if matter == item.id
                        && (matterPhase != "loaded" || !item.checks.isEmpty || !item.situation.isEmpty
                            || item.goal != nil)
                    {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                            if matterPhase == "loading" {
                                StepsLine(verb: "Opening", what: item.name)
                            } else if ["failed", "unreachable", "notPaired"].contains(matterPhase) {
                                notice(matterPhase, isMatter: true)
                            } else {
                                if matterPhase == "stale" { notice("staleOffline", isMatter: true) }
                                askRows(item.checks)
                                if !item.situation.isEmpty {
                                    reading(item.situation)
                                } else if let goal = item.goal {
                                    Text(goal.text)
                                }
                            }
                        }.padding(Metrics.Spacing.l).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Palette.wash, in: .rect(cornerRadius: Metrics.Radius.block))
                    }
                }
            }

            private var needsYou: some View { Text("Needs you").font(.line).foregroundStyle(Palette.flag) }

            private func notice(_ state: String, isMatter: Bool = false) -> some View {
                let subject = isMatter ? "matter" : "profile"
                let title: String
                let message: String
                switch state {
                case "failed": (title, message) = ("Life didn’t open it.", "The \(subject) could not be read.")
                case "unreachable":
                    (title, message) = ("Your Mac isn’t answering.", "This \(subject) needs the memory on your Mac.")
                case "notPaired":
                    (title, message) = (
                        "Not paired with Life.", "Pair this iPhone with your Mac to read the \(subject)."
                    )
                case "stale":
                    (title, message) = ("Last reading · Tuesday, 9:10", "Life couldn’t refresh this \(subject).")
                case "refreshing": (title, message) = ("Last reading · Tuesday, 9:10", "Looking for anything new…")
                default:
                    (title, message) = (
                        "Last reading · Tuesday, 9:10", "Your Mac isn’t answering. These facts may have changed."
                    )
                }
                return NoticeBlock(title: title, message: message)
            }

            private var field: some View {
                let active = profile.allAsks.first { $0.id == about }
                return VStack(spacing: 0) {
                    if let active {
                        HStack(spacing: Metrics.Spacing.m) {
                            ItemDisc(face: nil, icon: active.mark)
                            VStack(alignment: .leading) {
                                Text("Telling Life about").font(.line).foregroundStyle(Palette.muted)
                                Text(active.card.title).font(.rowTitle)
                            }
                            Spacer()
                            Button {
                                about = nil; words = ""
                            } label: {
                                Glyph(.close).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            }.buttonStyle(.plain).accessibilityLabel("Cancel Tell Life")
                        }.padding(Metrics.Spacing.s)
                    }
                    HStack(spacing: Metrics.Spacing.s) {
                        if let active {
                            TextField("Tell Life about \(active.card.title)…", text: $words)
                                .accessibilityLabel("Tell Life about \(active.card.title)")
                            Button {
                                feedback = "Your next turn: About \(active.card.title): \(words)"
                                about = nil; words = ""
                            } label: {
                                Glyph(.send).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            }
                            .buttonStyle(.plain).accessibilityLabel("Send words to Life")
                            .disabled(words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        } else {
                            Text("Ask Life").foregroundStyle(Palette.muted)
                            Spacer()
                        }
                        Glyph(.mic).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .background(Palette.glass, in: .circle)
                            .foregroundStyle(Palette.fg).accessibilityLabel("Microphone preview")
                    }.padding(.leading, Metrics.Spacing.l).padding(.trailing, Metrics.Spacing.s)
                        .frame(minHeight: Metrics.askDisc).background(
                            Palette.tint, in: .rect(cornerRadius: Metrics.Radius.sheet))
                }.background(active == nil ? .clear : Palette.glass, in: .rect(cornerRadius: Metrics.Radius.sheet))
            }
        }
    }
#endif
