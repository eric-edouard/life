#if DEBUG
    import LifeConnector
    import SwiftUI

    extension CatalogView {
        static func answerBlocksGallery() -> some View { AnswerBlocksGallery() }

        static var isAnswerBlocksGallery: Bool {
            guard let at = CommandLine.arguments.firstIndex(of: "-catalog") else { return false }
            return CommandLine.arguments.dropFirst(at + 1).first == "answer-blocks"
        }
    }

    private enum AnswerDirection: String, CaseIterable {
        case direct = "Direct"
        case together = "Together"
        case room = "Room to read"

        var heading: TypeStep {
            switch self {
            case .direct: .profileName
            case .together: .header
            case .room: .question
            }
        }

        var gap: CGFloat { self == .room ? Metrics.Spacing.xl : Metrics.Spacing.l }
    }

    /// One fixture-only gallery, selected via the existing catalog launch argument.
    private struct AnswerBlocksGallery: View {
        private static func argument(_ key: String) -> String? {
            CommandLine.arguments.drop { $0 != key }.dropFirst().first
        }

        @State private var direction = AnswerDirection(rawValue: argument("-answerDirection") ?? "") ?? .direct
        @State private var selected = argument("-answerScene") ?? "mixed"
        @State private var light = argument("-answerTheme") == "light"
        @State private var pictures = PictureCache(directory: FileManager.default.temporaryDirectory)
        @Environment(\.dynamicTypeSize) private var textSize

        var body: some View {
            let scene = AnswerBlockFixture.all.first { $0.id == selected } ?? AnswerBlockFixture.all[0]
            VStack(spacing: Metrics.Spacing.s) {
                if textSize.isAccessibilitySize {
                    comparisonMenu
                } else {
                    ViewThatFits {
                        HStack {
                            sceneMenu; themeButton
                        }
                        VStack {
                            sceneMenu; themeButton
                        }
                    }
                    ViewThatFits {
                        HStack { directions }
                        VStack { directions }
                    }
                }
                AnswerBlockSpecimen(scene: scene, direction: direction)
                    .id(scene.id + direction.rawValue)
                    .environment(pictures)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: Metrics.phoneWidth)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg.ignoresSafeArea())
            .foregroundStyle(Palette.fg)
            .font(.body15)
            .preferredColorScheme(light ? .light : .dark)
        }

        // At accessibility sizes the comparison controls occupy one row, leaving the answer room to scroll.
        private var comparisonMenu: some View {
            Menu {
                Menu("Scene") {
                    ForEach(AnswerBlockFixture.all) { scene in
                        Button(scene.label) { selected = scene.id }
                    }
                }
                Menu("Direction") {
                    ForEach(AnswerDirection.allCases, id: \.self) { value in
                        Button(value.rawValue) { direction = value }
                    }
                }
                Button(light ? "Use dark theme" : "Use light theme") { light.toggle() }
            } label: {
                HStack {
                    Text("Compare")
                    Spacer()
                    Image(systemName: "chevron.down").accessibilityHidden(true)
                }
                .font(.bodyStrong)
                .frame(minHeight: Metrics.tapTarget)
            }
            .accessibilityValue("\(direction.rawValue), \(light ? "Light" : "Dark")")
        }

        private var sceneMenu: some View {
            Menu {
                ForEach(AnswerBlockFixture.all) { scene in
                    Button(scene.label) { selected = scene.id }
                }
            } label: {
                HStack {
                    Text(AnswerBlockFixture.all.first { $0.id == selected }?.label ?? "Scene")
                    Image(systemName: "chevron.down").accessibilityHidden(true)
                }
                .font(.lineStrong)
                .frame(minHeight: Metrics.tapTarget)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .accessibilityLabel("Answer scene")
        }

        private var themeButton: some View {
            Button(light ? "Light" : "Dark") { light.toggle() }
                .buttonStyle(.pill(.quiet, size: .compact))
                .fixedSize(horizontal: true, vertical: false)
                .accessibilityLabel("Theme: \(light ? "Light" : "Dark")")
        }

        private var directions: some View {
            ForEach(AnswerDirection.allCases, id: \.self) { value in
                Button(value.rawValue) { direction = value }
                    .buttonStyle(.pill(direction == value ? .filled : .quiet, size: .row))
                    .accessibilityAddTraits(direction == value ? .isSelected : [])
            }
        }
    }

    private struct AnswerBlockSpecimen: View {
        let scene: AnswerBlockFixture
        let direction: AnswerDirection
        @State private var chosen: String?
        @State private var opened: Set<String> = []
        @State private var itemStates: [String: ItemState] = [:]
        @State private var photo: Int?
        @State private var shown = false
        @State private var retry = false
        @State private var stopped = false
        @State private var notice: String?
        @State private var settings: [String: String] = [:]
        @Environment(\.dynamicTypeSize) private var textSize
        @Environment(\.colorScheme) private var scheme

        private var working: Bool { !stopped && (scene.kind == "working" || retry) }
        private var selection: String? { chosen ?? scene.chosen }

        var body: some View {
            VStack(spacing: Metrics.Spacing.m) {
                if !shown { chrome }
                ScrollView {
                    VStack(alignment: .leading, spacing: direction.gap) {
                        if shown, case .phrase(let phrase) = scene.blocks.first {
                            Button {
                                shown = false
                            } label: {
                                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                                    Text(phrase.text).font(
                                        direction == .room ? .idea : direction == .together ? .profileName : .question)
                                    Text("Tap to return").font(.line).foregroundStyle(Palette.muted)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .containerRelativeFrame(.vertical, alignment: .center)
                            }
                            .buttonStyle(.plain)
                        } else if working {
                            VStack(spacing: Metrics.Spacing.l) {
                                Text(scene.ask).font(.question).multilineTextAlignment(.center)
                                StepsLine(verb: scene.slow ? "Still reading" : "Reading", what: "your receipts")
                            }
                            .frame(maxWidth: .infinity)
                            .containerRelativeFrame(.vertical, alignment: .center)
                        } else {
                            Button {
                                retry = true; stopped = false
                            } label: {
                                Text(scene.ask).font(.line).foregroundStyle(Palette.muted)
                                    .frame(minHeight: Metrics.tapTarget, alignment: .leading)
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Ask again in this demo")
                            if stopped {
                                Text(scene.ask).font(direction.heading)
                                Text("Stopped").foregroundStyle(Palette.muted)
                            } else {
                                answer
                            }
                            if let notice { Text(notice).foregroundStyle(Palette.muted) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !shown { field }
            }
            .background {
                if !shown {
                    EdgeView(state: working ? .working : scene.id == "offline" ? .still : .rest)
                        .padding(.horizontal, -Metrics.Spacing.l)
                        .padding(.top, -Metrics.Spacing.m)
                }
            }
            .onAppear {
                opened = Set(scene.open)
                shown = scene.show
                photo = scene.photo
            }
        }

        private var chrome: some View {
            HStack {
                Button {
                    notice = "The count opens its own list in Life."
                } label: {
                    Text("\(openCount)").font(.rowTitle)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(Palette.tint, in: .circle)
                }
                .buttonStyle(.plain).accessibilityLabel("\(openCount) waiting on you")
                Spacer()
                Button {
                    notice = "Pendant stays unchanged in this comparison."
                } label: {
                    Image(systemName: "capsule.portrait").font(.header)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(Palette.tint, in: .circle)
                }
                .buttonStyle(.plain).accessibilityLabel("Pendant")
            }
        }

        private var openCount: Int {
            scene.blocks.reduce(0) { count, block in
                guard case .items(let refs) = block else { return count }
                return count
                    + refs.enumerated().filter { index, ref in itemState(ref, index: index) == .needsYou }.count
            }
        }

        private var field: some View {
            HStack {
                Text(textSize.isAccessibilitySize ? "Ask Life" : "Ask Life or hold to talk").foregroundStyle(
                    Palette.muted)
                Spacer(minLength: 0)
                Button {
                    if working {
                        stopped = true; retry = false
                    } else {
                        notice = "Microphone is not connected in this demo."
                    }
                } label: {
                    Image(systemName: working ? "stop.fill" : "mic").font(.header)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(Palette.glass, in: .circle)
                }
                .buttonStyle(.plain).accessibilityLabel(working ? "Stop" : "Microphone")
            }
            .padding(.leading, Metrics.Spacing.l)
            .padding(Metrics.Spacing.xs)
            .background(Palette.tint, in: .capsule)
        }

        private var groupable: Bool { !["mixed", "items"].contains(scene.kind) }
        private var contextFirst: Bool {
            direction != .direct || ["question", "which_person", "settings", "failure"].contains(scene.kind)
        }

        private var answer: some View {
            VStack(alignment: .leading, spacing: direction == .together ? Metrics.Spacing.s : direction.gap) {
                Text(scene.headline).font(direction.heading).accessibilityAddTraits(.isHeader)
                if contextFirst { context }
                ForEach(Array(scene.blocks.enumerated()), id: \.offset) { _, block in
                    if direction == .together && scene.kind == "mixed", case .items = block {
                        render(block)
                    } else if direction == .together && scene.kind == "mixed" {
                        render(block).padding(Metrics.Spacing.l)
                            .background(Palette.wash, in: .rect(cornerRadius: Metrics.Radius.block))
                    } else {
                        render(block)
                    }
                }
                if !contextFirst { context }
            }
            .padding(direction == .together && groupable ? Metrics.Spacing.l : 0)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                direction == .together && groupable ? Palette.wash : .clear,
                in: .rect(cornerRadius: Metrics.Radius.block))
        }

        private var context: some View {
            Text(scene.context).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }

        @ViewBuilder private func render(_ block: LifeBlock) -> some View {
            switch block {
            case .document(let doc):
                if direction == .together {
                    // The board's Together direction shows the original paper, cream in dark as well as light.
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        HStack(alignment: .top) {
                            Text(doc.title).font(.lineStrong)
                            Spacer(minLength: Metrics.Spacing.s)
                            Text(doc.kind.capitalized).font(.metaStrong)
                        }
                        ForEach(Array(doc.lines.enumerated()), id: \.offset) { _, line in
                            Text(line).font(.codeBlock)
                        }
                        if let total = doc.total { Text(total).font(.lineStrong) }
                    }
                    .foregroundStyle(scheme == .dark ? Palette.on : Palette.fg)
                    .padding(Metrics.Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        scheme == .dark ? Palette.fg : Palette.paper, in: .rect(cornerRadius: Metrics.Radius.block))
                } else {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            Text(doc.kind.capitalized).font(.heading).foregroundStyle(Palette.muted)
                            Text(doc.title).font(direction == .room ? .profileName : .header)
                        }
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            ForEach(Array(doc.lines.enumerated()), id: \.offset) { _, line in
                                Text(line).font(direction == .room ? .titleLight : .body15)
                            }
                        }
                        if let total = doc.total {
                            Text(total).font(direction == .room ? .question : .header).monospacedDigit()
                        }
                    }
                    .padding(direction == .direct ? Metrics.Spacing.l : 0)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        direction == .direct ? Palette.wash : .clear, in: .rect(cornerRadius: Metrics.Radius.block))
                }
            case .table(let table):
                AnswerGalleryTable(table: table, direction: direction)
            case .phrase(let phrase):
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Button {
                        shown = true
                    } label: {
                        PhraseBlock(text: phrase.text, mine: phrase.mine)
                    }
                    .buttonStyle(.plain).accessibilityHint("Show enlarged phrase")
                    HStack {
                        Button {
                            notice = "Pronunciation would play on request."
                        } label: {
                            Image(systemName: "speaker.wave.2")
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                                .background(Palette.tint, in: .circle)
                        }
                        .buttonStyle(.plain).accessibilityLabel("Say it")
                        Button {
                            shown = true
                        } label: {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                                .background(Palette.tint, in: .circle)
                        }
                        .buttonStyle(.plain).accessibilityLabel("Show phrase")
                    }
                }
            case .place(let place):
                Button {
                    notice = "Maps would open this address."
                } label: {
                    PlaceBlock(name: place.name, address: place.address)
                }
                .buttonStyle(.plain).accessibilityHint("Simulated Maps handoff")
            case .question(let question):
                if let selection {
                    Label(selection, systemImage: "checkmark").font(.bodyStrong)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                        .foregroundStyle(Palette.on).background(Palette.fg, in: .capsule)
                } else if (scene.values || question.answers.count == 3) && !textSize.isAccessibilitySize {
                    HStack(spacing: Metrics.Spacing.s) {
                        ForEach(question.answers, id: \.self) { value in
                            Button(value) { chosen = value }.buttonStyle(.pill(.quiet, size: .row))
                        }
                    }
                } else {
                    QuestionBlock(answers: question.answers, recommended: question.recommended) { chosen = $0 }
                    if scene.failed {
                        Text("Your answer didn’t go through. Tap again when ready.").foregroundStyle(Palette.flag)
                    }
                }
            case .whichPerson(let people):
                if scene.kind == "parties" {
                    HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                        ForEach(people, id: \.ref) { party in
                            Button {
                                notice = "Life would answer about \(party.name) in this thread."
                            } label: {
                                VStack(spacing: Metrics.Spacing.xs) {
                                    Face(party: party, size: Metrics.tapTarget)
                                    Text(party.name).font(.line).foregroundStyle(Palette.muted)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                } else {
                    personChoices(people)
                }
            case .items(let refs):
                VStack(spacing: direction == .room ? Metrics.Spacing.xl : Metrics.Spacing.s) {
                    ForEach(Array(refs.enumerated()), id: \.element) { index, ref in
                        item(ref, index: index, alone: refs.count == 1)
                    }
                }
            case .pictures(let refs):
                photos(refs.indices.filter { !scene.missing.contains($0) })
            case .settings(let keys, let offer):
                settingRows(keys, offer: offer)
            case .profile:
                EmptyView()
            }
        }

        private func personChoices(_ people: [Party]) -> some View {
            let columns = textSize.isAccessibilitySize ? 1 : 2
            return LazyVGrid(
                columns: Array(repeating: GridItem(.flexible(), spacing: Metrics.Spacing.s), count: columns),
                spacing: Metrics.Spacing.s
            ) {
                ForEach(people, id: \.ref) { person in
                    if selection == nil {
                        Button {
                            chosen = person.name
                        } label: {
                            personTile(person)
                        }
                        .buttonStyle(.plain)
                    } else {
                        personTile(person)
                            .opacity(selection == person.name ? 1 : Metrics.Opacity.earlier)
                            .accessibilityAddTraits(selection == person.name ? .isSelected : [])
                    }
                }
            }
        }

        private func personTile(_ person: Party) -> some View {
            let initials = person.name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined()
            return VStack(spacing: Metrics.Spacing.xs) {
                ItemDisc(face: .initial(initials))
                Text(person.name).font(.rowTitle)
                Text(person.line ?? "").font(.line).foregroundStyle(Palette.muted)
                if selection == person.name { Text("Chosen").font(.lineStrong) }
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(Metrics.Spacing.m)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        private func itemState(_ ref: String, index: Int) -> ItemState {
            let id = String(ref.split(separator: ":").last ?? "")
            if let state = itemStates[id] { return state }
            guard scene.states.indices.contains(index) else { return .needsYou }
            switch scene.states[index] {
            case "settled": return .settled
            case "later": return .later
            case "under_way": return .underWay(progress: 0.55, estimate: nil)
            case "waiting_on_someone": return .waitingOnSomeone
            case "outdated": return .outdated
            case "queued": return .queued
            default: return .needsYou
            }
        }

        private func item(_ ref: String, index: Int, alone: Bool) -> some View {
            let id = String(ref.split(separator: ":").last ?? "")
            let cards = [
                "bike": [
                    "Confirm the bike repair", "Juniper Workshop",
                    "They can finish the repair on Friday. Can they go ahead?", "Confirm",
                ],
                "library": [
                    "Return the library books", "Northbridge Library", "Two books are due tomorrow.", "Returned",
                ],
                "parcel": ["Collect the parcel", "Parcel desk", "The parcel is ready until Saturday.", "Collected"],
                "room": ["Room booking", "Willow Inn", "", "Done"],
                "repair": ["Old repair estimate", "Juniper Workshop", "", "Done"],
                "keys": ["Collect spare keys", "Key desk", "", "Done"],
            ]
            let card = cards[id] ?? ["Unavailable item", "", "", "Done"]
            let state = itemState(ref, index: index)
            let line: String =
                switch state {
                case .settled: "Done"
                case .later: "Later · tomorrow"
                case .waitingOnSomeone: "Waiting on " + card[1]
                case .outdated: "Replaced by the current estimate"
                case .queued: "Goes when you’re back"
                default: card[1]
                }
            return ThreadItemRow(
                title: card[0], state: state, face: .initial(String(card[1].prefix(1))), line: line,
                isOpen: opened.contains(id) && state == .needsYou,
                pill: state == .later ? RowPill(title: "Undo", id: nil, tap: { itemStates[id] = .needsYou }) : nil,
                canFold: state == .needsYou, isAlone: alone,
                toggle: { if state == .needsYou { if !opened.insert(id).inserted { opened.remove(id) } } }
            ) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(card[2])
                    Button(card[3]) {
                        itemStates[id] = .settled; opened.remove(id)
                    }
                    .buttonStyle(.pill(.filled, size: .row))
                    HStack {
                        Button("Later") {
                            itemStates[id] = .later; opened.remove(id)
                        }
                        .buttonStyle(.pill(.quiet, size: .row))
                        Button("Not yet") { opened.remove(id) }
                            .buttonStyle(.pill(.quiet, size: .row))
                    }
                }
            }
        }

        @ViewBuilder private func photos(_ indices: [Int]) -> some View {
            if let photo {
                photoTile(photo, large: true)
                Button("Back to photos") { self.photo = nil }.buttonStyle(.pill(.quiet, size: .row))
            } else if direction == .room {
                ForEach(indices, id: \.self) { photoTile($0, large: true) }
            } else if direction == .together && indices.count > 1 {
                photoGrid(indices)
            } else if let first = indices.first {
                photoTile(first, large: true)
                photoGrid(Array(indices.dropFirst()))
            }
        }

        private func photoGrid(_ indices: [Int]) -> some View {
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: Metrics.Spacing.s) {
                ForEach(indices, id: \.self) { photoTile($0, large: false) }
            }
        }

        private func photoTile(_ index: Int, large: Bool) -> some View {
            let bike = scene.id == "pictures-one"
            let name = bike ? "Bike at the workshop" : ["Garden path", "Flower bed", "Garden shed"][index]
            return Button {
                photo = photo == index ? nil : index
            } label: {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    if let image = AnswerBlockFixture.photo(index, bike: bike) {
                        Color.clear.aspectRatio(large ? 4.0 / 3.0 : 1, contentMode: .fit)
                            .overlay { Image(uiImage: image).resizable().scaledToFill() }
                            .clipShape(.rect(cornerRadius: Metrics.Radius.block))
                            .accessibilityHidden(true)
                    }
                    Text(name).font(.line).foregroundStyle(Palette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(name).accessibilityHint("Show photo")
        }

        @ViewBuilder private func settingRows(_ keys: [String]?, offer: LifeBlock.Offer?) -> some View {
            let all = ["faceid", "appear", "layout", "dictation", "pendant", "allows", "help"]
            if scene.needs {
                Button("Open settings") { notice = "Settings would open in the same thread." }
                    .buttonStyle(.pill(.filled, size: .row))
            }
            ForEach(all.filter { keys?.contains($0) ?? true }, id: \.self) { key in
                SettingsBlock {
                    switch key {
                    case "faceid":
                        SettingSwitchRow(title: "Face ID before Send", isOn: settings[key] != "off") {
                            settings[key] = $0 ? "on" : "off"
                        }
                    case "appear": valueRow(key, "Appearance", ["Auto", "Dark", "Light"])
                    case "layout": valueRow(key, "Thread layout", ["Pager", "Thread", "Mix"])
                    case "dictation": valueRow(key, "Dictation", ["Live", "Private"])
                    default:
                        let title = key == "pendant" ? "Pendant" : key == "allows" ? "Phone access" : "Help"
                        let detail =
                            key == "pendant"
                            ? "Recording"
                            : key == "allows"
                                ? "Notifications, microphone, location" : "Connection, diagnostics, backup"
                        Row(title: title, icon: key == "pendant" ? "capsule.portrait" : "gearshape", detail: detail) {
                            RowButton(title: "Open") { notice = "\(title) would open in Life." }
                        }
                    }
                }
            }
            if let offer {
                SettingsBlock {
                    SettingSwitchRow(title: offer.label, isOn: selection != nil) { _ in chosen = "Asked" }
                    Text(selection == nil ? "Off" : "Asked Life").font(.line).foregroundStyle(Palette.muted)
                }
            }
        }

        private func valueRow(_ key: String, _ title: String, _ choices: [String]) -> some View {
            SettingValueRow(title: title, choices: choices, selection: settings[key] ?? choices[0]) {
                settings[key] = $0
            }
        }
    }

    /// The proposed spacing-only table treatment; keeps the same wire cells, including one-column totals.
    private struct AnswerGalleryTable: View {
        let table: LifeBlock.Table
        let direction: AnswerDirection

        var body: some View {
            VStack(
                alignment: .leading,
                spacing: direction == .room
                    ? Metrics.Spacing.xl : direction == .together ? Metrics.Spacing.s : Metrics.Spacing.m
            ) {
                row(table.columns, heading: true)
                ForEach(Array(table.rows.enumerated()), id: \.offset) { _, cells in
                    row(cells, heading: false)
                }
                if let total = table.total {
                    if table.columns.count == 1 {
                        Text("Total \(total)").font(.bodyStrong)
                    } else {
                        HStack {
                            Text("Total").font(.bodyStrong)
                            Spacer()
                            Text(total).font(.bodyStrong).monospacedDigit()
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }

        private func row(_ cells: [String], heading: Bool) -> some View {
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                    Text(cell)
                        .font(heading ? .heading : direction == .room ? .titleLight : .body15)
                        .foregroundStyle(heading ? Palette.muted : Palette.fg)
                        .monospacedDigit()
                        .frame(maxWidth: .infinity, alignment: index == 0 ? .leading : .trailing)
                }
            }
        }
    }
#endif
