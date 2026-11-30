#if DEBUG
    import SwiftUI

    /// A local comparison, not a connection to Life. Every control plays only the fictional snapshots.
    enum ConnectionGallery {
        static var isRequested: Bool {
            argument("-catalog") == "connection"
        }

        static func argument(_ name: String) -> String? {
            CommandLine.arguments.drop { $0 != name }.dropFirst().first
        }

        static func view() -> some View { Gallery() }
    }

    private enum Direction: String, CaseIterable, Identifiable {
        case a, b, c
        var id: Self { self }
        var title: String {
            switch self {
            case .a: "A — What to do"
            case .b: "B — What happened"
            case .c: "C — Both at a glance"
            }
        }
    }

    private struct Reading: Decodable, Equatable {
        enum Outcome: String, Decodable { case works, checking, unreachable, notPaired, unreadable }
        let kind: String
        var address: String?
        var outcome: Outcome
        var checked: String?
        var show: Bool?
        var reason: String?
        var waiting: [[String]]?
        var uploadError: String?
        var refused: [[String]]?
        var connection: Connection { kind == "life" ? .life : .server }
        var isIssue: Bool { outcome != .works && outcome != .checking }
        var urgency: Int {
            isIssue ? 3 : uploadError != nil || !(refused ?? []).isEmpty ? 2 : !(waiting ?? []).isEmpty ? 1 : 0
        }
        var word: String {
            switch outcome {
            case .works: "Connected"
            case .checking: "Checking"
            case .unreachable: "No answer"
            case .notPaired: "Not paired"
            case .unreadable: "Thread unreadable"
            }
        }
        var glyph: StateGlyph { isIssue ? .flag : outcome == .checking ? .busy : .ok }
        var checkOutcome: CheckOutcome? {
            switch outcome {
            case .works: .works
            case .checking: nil
            case .unreachable: .unreachable
            case .notPaired: .notPaired
            case .unreadable: .unreadable(reason ?? "The Mac answered, but your thread could not be read.")
            }
        }
        func explanation(offline: Bool) -> String? {
            if address == nil {
                return connection == .life
                    ? "Inbox and Matters need Life on your Mac." : "Recording goes on; nothing is sent."
            }
            if outcome == .checking { return "Waiting for a fresh reading." }
            if outcome == .unreachable && offline {
                return connection == .life ? "This phone has no network connection." : "Audio waits on this phone."
            }
            return checkOutcome.flatMap { ConnectionCheck.reason(connection, $0) }
        }
    }

    private struct Scene: Decodable, Identifiable, Equatable {
        let id: String
        let label: String
        let kind: String
        var links: [Reading]?
        var offline: Bool?
        var phase: String?
        var targets: [String]?
        var first: Bool?
        var invalid: Bool?
        var passed: [Int]?
        var errors: [String?]?
        var kept: [Bool]?
        var title: String?
        var line: String?
        var settled: Bool?
        var isFirst: Bool { first == true }
        var isOffline: Bool { offline == true }
        var connections: [Connection] { (targets ?? []).map { $0 == "life" ? .life : .server } }
        static let all: [Self] = {
            guard let scenes = try? JSONDecoder().decode([Self].self, from: Data(connectionGalleryJSON.utf8)),
                !scenes.isEmpty
            else { preconditionFailure("The connection gallery fixtures must decode.") }
            return scenes
        }()
        static func named(_ id: String?) -> Self { all.first { $0.id == id } ?? all[0] }
        var needsAttention: Bool {
            if kind == "notice" { return settled != true }
            return links?.first.map { $0.outcome == .unreachable || $0.outcome == .unreadable } ?? false
        }
    }

    private struct Gallery: View {
        @State private var direction = Direction(rawValue: ConnectionGallery.argument("-connectionVariant") ?? "") ?? .a
        @State private var selected = Scene.named(ConnectionGallery.argument("-connectionScene")).id
        @State private var isLight = ConnectionGallery.argument("-connectionTheme") == "light"
        private let screenshot = CommandLine.arguments.contains("-connectionScreenshot")

        var body: some View {
            VStack(spacing: Metrics.Spacing.s) {
                if !screenshot {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        HStack {
                            Picker("Direction", selection: $direction) {
                                ForEach(Direction.allCases) { Text($0.title).tag($0) }
                            }
                            .pickerStyle(.menu)
                            .frame(minHeight: Metrics.tapTarget)
                            Spacer()
                            Button(isLight ? "Dark" : "Light") { isLight.toggle() }
                                .buttonStyle(.pill(.quiet, size: .compact)).fixedSize()
                                .accessibilityLabel("Switch to \(isLight ? "dark" : "light") theme")
                        }
                        Picker("Screen and state", selection: $selected) {
                            ForEach(Scene.all) { Text($0.label).tag($0.id) }
                        }
                        .pickerStyle(.menu)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                    }
                    .tint(Palette.fg)
                    .padding(.horizontal, Metrics.gutter)
                }
                Phone(direction: direction, initial: Scene.named(selected))
                    .id("\(direction.rawValue):\(selected)")
            }
            .foregroundStyle(Palette.fg).font(.body15)
            .background(Palette.bg.ignoresSafeArea())
            .preferredColorScheme(isLight ? .light : .dark)
        }
    }

    private struct Phone: View {
        let direction: Direction
        @State private var scene: Scene
        @State private var previous: Scene?
        @Environment(\.dynamicTypeSize) private var typeSize

        init(direction: Direction, initial: Scene) {
            self.direction = direction
            _scene = State(initialValue: initial)
        }

        var body: some View {
            VStack(spacing: Metrics.Spacing.m) {
                if !scene.isFirst { chrome }
                ScrollView {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        switch scene.kind {
                        case "connection":
                            quiet("Connection")
                            connectionContent
                        case "pair":
                            if !scene.isFirst { quiet("Pair") }
                            pairingContent
                        default:
                            NoticeBlock(
                                title: scene.title ?? "", message: scene.line, isSettled: scene.settled == true,
                                mark: scene.isOffline ? .offline : .mac)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .defaultScrollAnchor(CommandLine.arguments.contains("-connectionScrollBottom") ? .bottom : .top)
                if !scene.isFirst { field }
            }
            .padding(.horizontal, Metrics.gutter)
            .frame(maxWidth: Metrics.phoneWidth)
            .frame(maxWidth: .infinity)
        }

        private var chrome: some View {
            HStack {
                if scene.needsAttention && scene.kind == "notice" {
                    Button {
                        scene = .named(scene.isOffline ? "offline" : "mac-away")
                    } label: {
                        countMark
                    }
                    .buttonStyle(.plain)
                } else {
                    countMark
                }
                Spacer()
                Circle().fill(Palette.fg)
                    .frame(width: Metrics.pieSmall, height: Metrics.pieSmall)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .background(Palette.tint, in: .circle)
                    .accessibilityLabel("Pendant recording")
            }
        }

        private var countMark: some View {
            Text(scene.needsAttention ? "!" : "2").font(.body15)
                .foregroundStyle(scene.needsAttention ? Palette.flag : Palette.fg)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .background(Palette.tint, in: .circle)
                .accessibilityLabel(scene.needsAttention ? "Life is out of reach" : "Waiting on you: 2")
        }

        private var field: some View {
            HStack {
                Text("Ask Life").font(.body15).foregroundStyle(Palette.muted)
                Spacer()
                Glyph(.mic, size: Metrics.pie)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.xs)
            .background(Palette.tint, in: .capsule)
            .accessibilityLabel("Ask Life, preview only")
        }

        private func quiet(_ text: String) -> some View {
            Text(text).font(.body15).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }

        private func heading(_ text: String) -> some View {
            Text(text).font(.profileName).accessibilityAddTraits(.isHeader)
                .fixedSize(horizontal: false, vertical: true)
        }

        private func label(_ text: String) -> some View {
            Text(text).font(.rowTitle).accessibilityAddTraits(.isHeader)
        }

        private func box<Content: View>(surface: Surface = .sheet, @ViewBuilder _ content: () -> Content) -> some View {
            VStack(
                alignment: .leading, spacing: surface == .page ? Metrics.Spacing.l : Metrics.Spacing.s, content: content
            )
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                surface.fill,
                in: .rect(cornerRadius: surface == .page ? Metrics.Radius.sheet : Metrics.Radius.block))
        }

        private func group<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m, content: content)
        }

        private func fact(_ name: String, _ value: String) -> some View {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    quiet(name)
                    Spacer(minLength: Metrics.Spacing.s)
                    Text(value).multilineTextAlignment(.trailing).fixedSize(horizontal: true, vertical: false)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    quiet(name)
                    Text(value).fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .combine)
        }

        private func disc(_ connection: Connection) -> some View {
            ItemDisc(face: connection == .life ? .mark(.mac) : .symbol("server.rack"))
        }

        private func status(_ link: Reading, compact: Bool = false) -> some View {
            HStack(alignment: .center, spacing: Metrics.Spacing.m) {
                disc(link.connection)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    label(link.connection.name)
                    HStack(spacing: Metrics.Spacing.xs) {
                        link.glyph
                        Text(link.word).font(.bodyBold)
                            .foregroundStyle(link.isIssue ? Palette.flag : Palette.fg)
                    }
                    if !compact, let reason = link.explanation(offline: scene.isOffline) { quiet(reason) }
                }
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
        }

        private var headline: String {
            guard let links = scene.links, links.count == 2 else { return "Your two connections" }
            let life = links[0], server = links[1]
            if scene.isOffline { return "This phone is offline" }
            if life.isIssue && server.isIssue { return "Both connections need attention" }
            if life.isIssue {
                switch life.outcome {
                case .unreadable: return "Your thread did not read"
                case .notPaired: return "Pair with Life"
                default: return "Your Mac isn’t answering"
                }
            }
            if server.isIssue {
                return server.outcome == .notPaired ? "Pair the pendant server" : "The server isn’t answering"
            }
            if links.contains(where: { $0.outcome == .checking }) { return "Checking your connection" }
            if !(server.refused ?? []).isEmpty { return "Some edits weren’t accepted" }
            if server.uploadError != nil { return "Audio is waiting to upload" }
            return "Your two connections"
        }

        @ViewBuilder private var connectionContent: some View {
            let links = scene.links ?? []
            heading(direction == .a ? headline : "Your connection")
            if direction == .c {
                box { ForEach(links, id: \.kind) { status($0, compact: true) } }
            }
            ForEach(direction == .a ? links.sorted { $0.urgency > $1.urgency } : links, id: \.kind) { link in
                switch direction {
                case .a:
                    group {
                        status(link)
                        if link.isIssue {
                            actions(link); evidence(link); waiting(link)
                        } else {
                            waiting(link); actions(link); evidence(link)
                        }
                    }
                case .b:
                    box(surface: .page) {
                        HStack(spacing: Metrics.Spacing.m) {
                            disc(link.connection)
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                Text(link.connection.name).font(.header)
                                Text(link.word).font(.body15).foregroundStyle(link.isIssue ? Palette.flag : Palette.fg)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        if let reason = link.explanation(offline: scene.isOffline) { quiet(reason) }
                        evidence(link)
                        waiting(link)
                        actions(link)
                    }
                case .c:
                    group {
                        label(link.connection.name)
                        if let reason = link.explanation(offline: scene.isOffline) { quiet(reason) }
                        actions(link)
                        waiting(link)
                        evidence(link)
                    }
                }
            }
        }

        @ViewBuilder private func evidence(_ link: Reading) -> some View {
            if let address = link.address {
                if link.outcome != .works || link.show == true {
                    CheckLines(lines: ConnectionCheck.lines(link.connection, link.checkOutcome), showsWords: true)
                }
                box {
                    fact("Address", address)
                    if let checked = link.checked {
                        fact(link.outcome == .works ? "Checked" : "Last reading", checked)
                    }
                }
            }
        }

        @ViewBuilder private func waiting(_ link: Reading) -> some View {
            if let pending = link.waiting, !pending.isEmpty || link.uploadError != nil {
                label("Waiting")
                box {
                    ForEach(pending, id: \.self) { fact($0[0], $0[1]) }
                    uploadError(link)
                }
            } else if link.uploadError != nil {
                label("Waiting")
                box { uploadError(link) }
            }
            if let refused = link.refused, !refused.isEmpty {
                Text("Refused by the server").font(.rowTitle).foregroundStyle(Palette.flag)
                ForEach(refused, id: \.self) { edit in
                    group {
                        label(edit[0])
                        quiet(edit[1])
                        pill("OK") {
                            guard let index = scene.links?.firstIndex(where: { $0.kind == link.kind }) else { return }
                            scene.links?[index].refused?.removeAll { $0 == edit }
                        }
                    }
                }
            }
        }

        @ViewBuilder private func uploadError(_ link: Reading) -> some View {
            if let error = link.uploadError {
                Text("Upload failing").foregroundStyle(Palette.flag)
                quiet(error)
            }
        }

        private func pill(_ title: String, filled: Bool = false, busy: Bool = false, action: @escaping () -> Void)
            -> some View
        {
            Button(title, action: action).buttonStyle(.pill(filled ? .filled : .quiet, size: .compact, isBusy: busy))
                .disabled(busy)
        }

        @ViewBuilder private func actions(_ link: Reading) -> some View {
            if link.address == nil {
                pill("Pair", filled: true) { startPair(link) }
            } else if link.outcome == .notPaired {
                pill("Pair again", filled: true) { startPair(link) }
                pill("Try again") { recheck(link) }
            } else if link.outcome == .checking || direction == .a && link.isIssue {
                pill(
                    link.outcome == .checking ? "Checking…" : "Try again", filled: link.isIssue,
                    busy: link.outcome == .checking
                ) { recheck(link) }
                pill("Pair again") { startPair(link) }.disabled(link.outcome == .checking)
            } else {
                let layout =
                    typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s))
                    : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
                layout {
                    pill("Pair again") { startPair(link) }
                    pill(link.isIssue ? "Try again" : "Check now", filled: link.isIssue) { recheck(link) }
                }
            }
        }

        private func recheck(_ link: Reading) {
            guard let index = scene.links?.firstIndex(where: { $0.kind == link.kind }) else { return }
            scene.links?[index].outcome = .checking
            scene.links?[index].checked = nil
            scene.links?[index].show = true
            let selection = scene.id
            Task {
                try? await Task.sleep(for: .seconds(1))
                guard scene.id == selection, scene.links?[index].outcome == .checking else { return }
                scene.links?[index].outcome = link.outcome
                scene.links?[index].checked = link.outcome == .works ? "just now" : link.checked
            }
        }

        private func startPair(_ link: Reading) {
            previous = scene
            scene = .named("pair-again")
            scene.targets = [link.kind]
        }

        private var pairTitle: String {
            switch scene.phase {
            case "start", "confirm": "Pair with your Mac"
            case "running": "Pairing"
            case "done": "Paired"
            default: scene.errors?.contains(where: { $0 == nil }) == true ? "Partly paired" : "Not paired"
            }
        }

        private var pairSummary: (String, String) {
            switch scene.phase {
            case "start": ("Your Mac", "Connect once, then ask Life here.")
            case "confirm": ("New pairing", "Only the listed connections change.")
            case "running": ("Checking", "The checks update in place.")
            case "done": ("Pairing result", "Check the result below.")
            default: ("Pairing result", "See what was kept below.")
            }
        }

        @ViewBuilder private var pairingContent: some View {
            heading(pairTitle)
            switch direction {
            case .a:
                pairBody
                pairActions
            case .b:
                box(surface: .page) {
                    HStack {
                        disc(.life)
                        label(
                            scene.phase == "start"
                                ? "Connect this phone"
                                : scene.phase == "confirm"
                                    ? "Check where it will connect"
                                    : scene.phase == "running" ? "Checking the link" : "Pairing result")
                    }
                    pairBody
                    pairActions
                }
            case .c:
                box {
                    HStack(spacing: Metrics.Spacing.m) {
                        disc(.life)
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            label(pairSummary.0)
                            quiet(pairSummary.1)
                        }
                    }
                }
                pairBody
                pairActions
            }
        }

        private func target(_ connection: Connection) -> String {
            connection == .life ? "new-studio.example.test" : "new-audio.example.test"
        }

        private func oldAddress(_ connection: Connection) -> String? {
            guard !scene.isFirst else { return nil }
            if let previous { return previous.links?.first(where: { $0.connection == connection })?.address }
            return connection == .life ? "studio.example.test" : "audio.example.test"
        }

        @ViewBuilder private var pairBody: some View {
            if scene.phase == "start" {
                MarkdownView(
                    text: "1. Open Life on your Mac.\n2. Scan the code on its last step with the iPhone Camera.")
                if scene.invalid == true {
                    Text("That isn’t a pairing link.").foregroundStyle(Palette.flag)
                }
            } else {
                box { ForEach(scene.connections) { fact($0.name, target($0)) } }
                if scene.phase == "confirm" {
                    let old = scene.connections.compactMap { connection in
                        oldAddress(connection).map { "\(connection.name) at \($0)" }
                    }
                    quiet(
                        old.isEmpty
                            ? "This connects this iPhone to the addresses shown."
                            : "This replaces \(old.joined(separator: " and ")). Pair only if it moved to the address above."
                    )
                } else {
                    ForEach(Array(scene.connections.enumerated()), id: \.element) { index, connection in
                        pairProgress(index, connection)
                    }
                }
            }
        }

        private func pairProgress(_ index: Int, _ connection: Connection) -> some View {
            let steps = scene.passed ?? []
            let passed = steps.indices.contains(index) ? steps[index] : 0
            let errors = scene.errors ?? []
            let error = errors.indices.contains(index) ? errors[index] : nil
            let host = connection == .life ? "The Mac" : "The server"
            var words =
                ["The link is valid", "\(host) accepts this phone"] + (connection == .life ? ["Your thread reads"] : [])
            if error != nil, words.indices.contains(passed) {
                words[passed] =
                    ["The link did not work", "\(host) did not accept this phone", "Your thread did not read"][passed]
            }
            let kept = scene.kept?[index] ?? (passed == words.count)
            let active =
                scene.phase == "running"
                && scene.connections.prefix(index).enumerated().allSatisfy {
                    steps[$0.offset] == ($0.element == .life ? 3 : 2)
                }
            return group {
                label(connection.name)
                CheckLines(
                    lines: CheckLine.lines(
                        connection.id, words, passed: passed, failedAt: error == nil ? nil : passed, isRunning: active),
                    showsWords: true)
                if let error {
                    quiet(error + (!kept && oldAddress(connection) != nil ? " Your old pairing is unchanged." : ""))
                }
                if kept && error == nil { quiet("Pairing kept.") }
            }
        }

        @ViewBuilder private var pairActions: some View {
            switch scene.phase {
            case "start":
                pill("Paste link", filled: true) {
                    scene.phase = "confirm"; scene.invalid = false
                }
                quiet("Already have the link? Paste it instead of scanning.")
            case "confirm":
                pill("Pair this phone", filled: true) { playPair() }
                pill("Cancel") { cancelPair() }
            case "running":
                pill("Pairing…", filled: true, busy: true) {}
            case "done":
                pill("Done", filled: true) { finishPair() }
            default:
                let needsLink = scene.errors?.contains { $0?.contains("Make a new") == true } == true
                pill(needsLink ? "New link" : "Try again", filled: true) {
                    if needsLink { scene.phase = "start"; scene.invalid = false } else { playPair() }
                }
                pill("Cancel") { cancelPair() }
            }
        }

        private func cancelPair() {
            scene = previous ?? .named(scene.isFirst ? "pair-first" : "pair-again")
            previous = nil
        }

        private func playPair() {
            scene.phase = "running"
            scene.passed = scene.connections.indices.map { $0 == 0 ? 1 : 0 }
            scene.errors = nil
            scene.kept = nil
            let snapshot = scene
            Task {
                try? await Task.sleep(for: .seconds(1.2))
                guard scene == snapshot else { return }
                scene.phase = "done"
                scene.passed = scene.connections.map { $0 == .life ? 3 : 2 }
            }
        }

        private func finishPair() {
            let pair = scene
            scene = previous ?? .named("healthy")
            for (index, connection) in pair.connections.enumerated() {
                guard let linkIndex = scene.links?.firstIndex(where: { $0.connection == connection }) else { continue }
                let error = pair.errors?[index]
                scene.links?[linkIndex].address = target(connection)
                scene.links?[linkIndex].outcome = error == nil ? .works : .unreadable
                scene.links?[linkIndex].reason = error
                scene.links?[linkIndex].checked = error == nil ? "just now" : nil
                scene.links?[linkIndex].show = true
            }
            previous = nil
        }
    }
#endif
