#if DEBUG
    import SwiftUI

    extension CatalogView {
        static var settingsRowsGallery: some View { SettingsRowsGallery() }
    }

    /// A comparison fixture, not a phone settings store. No control reaches a device, server or permission API.
    private struct SettingsRowsGallery: View {
        private enum Layout: String, CaseIterable {
            case a = "A", b = "B", c = "C"
            var title: String {
                switch self {
                case .a: "Grouped controls"
                case .b: "Explain the choice"
                case .c: "Open list"
                }
            }
        }

        private enum Scene: String, CaseIterable {
            case normal, needs, unpaired, limited, half, off, health, waiting, saving, saved, refused, values, focused
            case focusedValue = "focused-value", focusedAccess = "focused-access"
            case offer, offered, asking

            var title: String {
                switch self {
                case .normal: "All settings"
                case .needs: "Needs you"
                case .unpaired: "Not paired"
                case .limited: "Limited permissions"
                case .half: "Location half done"
                case .off: "Access off"
                case .health: "Health read missing"
                case .waiting: "Offline"
                case .saving: "Change waiting to save"
                case .saved: "Change saved"
                case .refused: "Change refused"
                case .values: "Other selected values"
                case .focused: "Focused switch"
                case .focusedValue: "Focused value"
                case .focusedAccess: "Focused access"
                case .offer: "Offered setting · off"
                case .offered: "Offered setting · asked"
                case .asking: "Permission request in progress"
                }
            }
        }

        private enum Feedback: String {
            case saving = "Waiting to save…"
            case saved = "Saved"
            case refused = "Not saved · the server refused the change. Previous value restored."
            case asking = "Waiting for iPhone…"
        }

        private struct Row: Identifiable {
            enum Kind { case toggle, values([String]), info }
            let id: String
            let title: String
            var detail = ""
            var kind: Kind = .info
            var action: String? = nil
            var flag = false
        }

        private struct Fixture {
            var values: [String: Int] = [
                "face": 1, "appearance": 0, "layout": 1, "dictation": 0, "transcribe": 1,
                "reminder": 0, "battery": 2, "storage": 2, "offer": 0,
            ]
            var feedback: [String: Feedback] = [:]
            var permissions = ["allowed", "allowed", "allowed", "allowed", "asked"]
            var needs: [Row] = []
            var unknown = false
            var customBattery = false

            init(_ scene: Scene) {
                let server = Row(
                    id: "server", title: "Server does not answer", detail: "Audio waits on this phone.",
                    action: "Check", flag: true)
                let notifications = Row(
                    id: "notify", title: "Notifications are off", detail: "Cards can't reach you.", action: "Open",
                    flag: true)
                switch scene {
                case .needs:
                    needs = [
                        Row(
                            id: "life", title: "Life does not answer",
                            detail: "Last read at 9:12. The Mac may be asleep.", action: "Check", flag: true),
                        server,
                        Row(
                            id: "credits", title: "ElevenLabs credits are out",
                            detail: "2 conversations wait for words. Top up ElevenLabs and they go on their own.",
                            flag: true),
                        Row(
                            id: "mac", title: "3 conversations waiting for your Mac",
                            detail: "They will transcribe when your Mac is reachable.", flag: true),
                        notifications,
                    ]
                    permissions[0] = "off"
                case .unpaired:
                    needs = [
                        Row(
                            id: "life", title: "Not paired", detail: "Inbox and Matters need Life on your Mac.",
                            action: "Pair with Life", flag: true),
                        Row(
                            id: "server", title: "Server is not paired", detail: "Recording goes on; nothing is sent.",
                            action: "Pair", flag: true),
                        Row(
                            id: "notify", title: "Notifications not allowed yet", detail: "Cards can't reach you.",
                            action: "Allow", flag: true),
                    ]
                    permissions = Array(repeating: "notAsked", count: 5)
                    unknown = true
                case .limited: permissions = ["quiet", "off", "approximate", "off", "asked"]
                case .half: permissions = ["allowed", "skipped", "half", "allowed", "asked"]
                case .off:
                    needs = [notifications]
                    permissions = ["off", "limited", "whileOpen", "off", ""]
                case .health: permissions[4] = "off"
                case .waiting:
                    unknown = true
                    needs = [server]
                case .saving:
                    values.merge(["transcribe": 0, "dictation": 1, "reminder": 3]) { _, new in new }
                    feedback = ["transcribe": .saving, "dictation": .saving, "reminder": .saving]
                case .saved:
                    values.merge(["transcribe": 0, "dictation": 1, "face": 0]) { _, new in new }
                    feedback = ["transcribe": .saved, "dictation": .saved, "face": .saved]
                case .refused: feedback = ["transcribe": .refused, "dictation": .refused]
                case .values:
                    values.merge([
                        "face": 0, "appearance": 2, "layout": 2, "dictation": 1, "transcribe": 0, "reminder": 4,
                        "battery": 3, "storage": 0,
                    ]) { _, new in new }
                    customBattery = true
                case .focusedAccess: permissions = ["notAsked", "", "", "", ""]
                case .offered: values["offer"] = 1
                case .asking:
                    permissions = ["allowed", "allowed", "off", "notAsked", "notAsked"]
                    feedback["permission3"] = .asking
                default: break
                }
            }

            var permissionRows: [Row] {
                let names = ["Notifications", "Your pendant", "Location, always", "Microphone", "Apple Health"]
                let lines = [
                    [
                        "allowed": "On · quiet during a Focus", "notAsked": "Tell you when something needs you",
                        "quiet": "Delivered quietly · turn on Banners", "off": "Off",
                    ],
                    [
                        "allowed": "Paired", "notAsked": "Keeps what it hears on this iPhone",
                        "skipped": "No pendant · skipped", "off": "Bluetooth off · turn on in Settings",
                        "limited": "Bluetooth off · turn on in Settings",
                    ],
                    [
                        "allowed": "Always · each conversation gets its place",
                        "notAsked": "iPhone asks twice: “While Using”, then “Always”",
                        "half": "Half done · when iPhone asks again, tap “Change to Always Allow”",
                        "approximate": "Approximate only · turn on Precise Location",
                        "whileOpen": "Only while the app is open · choose Always",
                        "off": "Off · choose Always in Settings",
                    ],
                    [
                        "allowed": "On", "notAsked": "Hold the mic and talk; Life writes what you say",
                        "off": "Off · turn on in Settings",
                    ],
                    [
                        "asked": "Asked · first read tomorrow morning", "notAsked": "Sleep and workouts",
                        "off": "Nothing came last night · check in Settings",
                    ],
                ]
                return permissions.enumerated().compactMap { index, state in
                    guard let line = lines[index][state] else { return nil }
                    let id = "permission\(index)"
                    let listed = index == 0 && needs.contains { $0.id == "notify" }
                    let action: String? =
                        if listed || feedback[id] == .asking { nil } else if state == "notAsked" {
                            index == 1 ? "Pair" : "Allow"
                        } else if ["quiet", "off", "limited", "approximate", "whileOpen"].contains(state) {
                            "Settings"
                        } else { nil }
                    return Row(id: id, title: names[index], detail: line, action: action)
                }
            }
        }

        private static func argument(_ name: String) -> String? {
            CommandLine.arguments.drop { $0 != name }.dropFirst().first
        }

        @State private var layout = Layout(rawValue: argument("-settings-layout") ?? "") ?? .a
        @State private var scene = Scene(rawValue: argument("-settings-scene") ?? "") ?? .normal
        @State private var fixture = Fixture(Scene(rawValue: argument("-settings-scene") ?? "") ?? .normal)
        @State private var light = argument("-settings-theme") == "light"
        @State private var scroll = ScrollPosition(y: Double(argument("-settings-scroll") ?? "") ?? 0)
        @Environment(\.dynamicTypeSize) private var typeSize

        private let face = Row(
            id: "face", title: "Face ID before Send", detail: "Unlock with Face ID before a message goes out.",
            kind: .toggle)
        private var battery: Row {
            Row(
                id: "battery", title: "Warn me at low battery", detail: "When your pendant reaches this battery level.",
                kind: .values(
                    fixture.customBattery ? ["Off", "10%", "20%", "25%", "30%"] : ["Off", "10%", "20%", "30%"]))
        }
        private let offer = Row(
            id: "offer", title: "Tell me when a delivery is late",
            detail: "Turning this on asks Life. It is not saved as a phone setting.", kind: .toggle)

        var body: some View {
            VStack(spacing: Metrics.Spacing.s) {
                selectors
                HStack {
                    chrome("2", label: "Waiting on you")
                    Spacer()
                    chrome("circle.fill", label: "Pendant", isSymbol: true)
                }
                ScrollView {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                            Text(caption).font(.line).foregroundStyle(Palette.muted)
                            Text(title).font(.header).accessibilityAddTraits(.isHeader)
                        }
                        turn
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, Metrics.Spacing.s)
                }
                .scrollPosition($scroll)
                HStack {
                    Text("Ask Life").foregroundStyle(Palette.muted)
                    Spacer()
                    Image(systemName: "mic").accessibilityHidden(true)
                }
                .padding(Metrics.Spacing.l).background(Palette.tint, in: .capsule)
                .accessibilityLabel("Ask Life, preview only")
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: Metrics.phoneWidth)
            .frame(maxWidth: .infinity)
            .foregroundStyle(Palette.fg).font(.body15)
            .background(Palette.bg.ignoresSafeArea())
            .preferredColorScheme(light ? .light : .dark)
            .onChange(of: scene) { _, next in
                fixture = Fixture(next); scroll.scrollTo(edge: .top)
            }
        }

        private var selectors: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                HStack {
                    Menu {
                        Picker("Scene", selection: $scene) {
                            ForEach(Scene.allCases, id: \.self) { Text($0.title).tag($0) }
                        }
                    } label: {
                        Label(scene.title, systemImage: "chevron.down").font(.line)
                            .frame(minHeight: Metrics.tapTarget)
                    }
                    Spacer()
                    Button {
                        light.toggle()
                    } label: {
                        Image(systemName: light ? "moon" : "sun.max").frame(
                            minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                    }
                    .accessibilityLabel(light ? "Switch to dark theme" : "Switch to light theme")
                }
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(Layout.allCases, id: \.self) { option in
                        Button(option.rawValue) { layout = option }
                            .buttonStyle(.pill(layout == option ? .filled : .quiet, size: .compact))
                            .accessibilityLabel(option.title)
                            .accessibilityAddTraits(layout == option ? .isSelected : [])
                    }
                }
                Text(layout.title).font(.meta).foregroundStyle(Palette.muted)
            }
        }

        private func chrome(_ word: String, label: String, isSymbol: Bool = false) -> some View {
            Group {
                if isSymbol { Image(systemName: word) } else { Text(word) }
            }
            .font(.bodyStrong).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .background(Palette.tint, in: .circle).accessibilityLabel(label)
        }

        private var caption: String {
            switch scene {
            case .focused: "Face ID before I send?"
            case .focusedValue: "Warn me when the battery is low"
            case .focusedAccess: "Can you notify me?"
            case .offer, .offered: "Tell me when a delivery is late"
            default: "Settings"
            }
        }

        private var title: String {
            switch scene {
            case .focused:
                layout == .c ? (fixture.values["face"] == 1 ? "Face ID is on" : "Face ID is off") : "Before you send"
            case .focusedValue: "Pendant battery warning"
            case .focusedAccess: "Notify me"
            case .offer, .offered:
                layout == .c
                    ? (fixture.values["offer"] == 1 ? "Life has your request" : "Ask for a reminder")
                    : "Delivery reminders"
            default: "Your settings"
            }
        }

        @ViewBuilder private var turn: some View {
            switch scene {
            case .focused: group(nil, [face])
            case .focusedValue: group(nil, [battery])
            case .focusedAccess: group(nil, fixture.permissionRows)
            case .offer, .offered: group(nil, [offer])
            default:
                if !fixture.needs.isEmpty { group("Needs you", fixture.needs) }
                group(
                    "Sending",
                    [
                        face,
                        Row(
                            id: "appearance", title: "Appearance", detail: "Auto follows your iPhone.",
                            kind: .values(["Auto", "Dark", "Light"])),
                        Row(
                            id: "layout", title: "Thread",
                            detail: "Read one turn at a time, a continuous thread, or both.",
                            kind: .values(["Threaded", "Pager", "Mix"])),
                    ])
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    heading("Dictation")
                    if fixture.unknown {
                        cardRow(
                            Row(
                                id: "dictation", title: "Where your words are heard",
                                detail: "Not yet known · waiting for the server"))
                    } else {
                        dictation
                    }
                }
                group("Pendant", pendantRows)
                group("This phone allows", fixture.permissionRows)
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    group("Help", [Row(id: "build", title: "Build", detail: "1.0 (example)")])
                    QuestionBlock(answers: ["Diagnostics", "Backup"]).allowsHitTesting(false)
                }
            }
        }

        private var pendantRows: [Row] {
            let transcribe =
                fixture.unknown
                ? Row(
                    id: "transcribe", title: "Transcribe what it hears",
                    detail: "Not yet known · waiting for the server")
                : Row(
                    id: "transcribe", title: "Transcribe what it hears",
                    detail: "Keep turning recorded speech into words.", kind: .toggle)
            let reminder = Row(
                id: "reminder", title: "Remind me to open the app", detail: "After this long away from Life.",
                kind: .values(["Off", "10 min", "15 min", "30 min", "60 min"]))
            return [transcribe] + (fixture.unknown ? [] : [reminder]) + [
                battery,
                Row(
                    id: "storage", title: "Warn me when storage fills",
                    detail: "When your pendant reaches this storage level.",
                    kind: .values(["Off", "70%", "80%", "90%"])),
            ]
        }

        private func heading(_ word: String) -> some View {
            Text(word).font(.bodyStrong).accessibilityAddTraits(.isHeader)
        }

        @ViewBuilder private func group(_ title: String?, _ rows: [Row]) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if let title { heading(title) }
                if layout == .a {
                    SettingsBlock { ForEach(rows) { row($0) } }
                } else {
                    ForEach(rows) { item in
                        if layout == .b || isSwitch(item) { cardRow(item) } else { row(item) }
                    }
                }
            }
        }

        private func isSwitch(_ row: Row) -> Bool {
            if case .toggle = row.kind { return true }
            return false
        }

        private func cardRow(_ item: Row) -> some View { SettingsBlock { row(item) } }

        @ViewBuilder private func row(_ item: Row) -> some View {
            let selected = fixture.values[item.id] ?? 0
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                switch item.kind {
                case .toggle:
                    let on = selected == 1
                    let value = item.id == "offer" ? (on ? "Asked Life" : "Not asked") : (on ? "On" : "Off")
                    HStack(spacing: Metrics.Spacing.m) {
                        label(item, detail: layout == .b ? value + " · " + item.detail : value)
                        Spacer(minLength: 0)
                        RowSwitch(title: item.title, isOn: on) { value in change(item.id, to: value ? 1 : 0) }
                    }
                case .values(let choices):
                    label(item, detail: layout == .b ? item.detail : "")
                    pills(choices, selected: selected) { change(item.id, to: $0) }
                case .info:
                    label(
                        item,
                        detail: item.detail
                            + (layout == .b && item.id == "permission0" && fixture.permissions[0] == "notAsked"
                                ? ". Life only notifies you when something needs your attention." : ""))
                    if let action = item.action {
                        Button(action) {}.buttonStyle(.pill(.filled, size: .row)).allowsHitTesting(false)
                    }
                }
                feedback(item.id)
            }
            .padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
        }

        private func label(_ item: Row, detail: String) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(item.title).font(.rowTitle).foregroundStyle(item.flag ? Palette.flag : Palette.fg)
                if !detail.isEmpty { Text(detail).font(.line).foregroundStyle(item.flag ? Palette.fg : Palette.muted) }
            }
        }

        private func pills(_ choices: [String], selected: Int, choose: @escaping (Int) -> Void) -> some View {
            let per = typeSize.isAccessibilitySize ? 1 : choices.count == 5 ? 3 : choices.count
            return VStack(spacing: Metrics.Spacing.s) {
                ForEach(Array(stride(from: 0, to: choices.count, by: per)), id: \.self) { start in
                    PillRow {
                        ForEach(start..<min(start + per, choices.count), id: \.self) { i in
                            Button(choices[i]) { choose(i) }
                                .buttonStyle(.pill(i == selected ? .filled : .quiet, size: .row))
                                .accessibilityAddTraits(i == selected ? .isSelected : [])
                        }
                        if per == 3 && start + per > choices.count {
                            Color.clear.frame(maxWidth: .infinity, minHeight: Metrics.tapTarget).accessibilityHidden(
                                true)
                        }
                    }
                }
            }
        }

        private var dictation: some View {
            let choices = ["On your Mac", "Instant (ElevenLabs)"]
            let details = [
                "Words appear when you pause, heard on your Mac.",
                "Words appear as you speak. Your audio goes to ElevenLabs.",
            ]
            return VStack(spacing: Metrics.Spacing.s) {
                ForEach(choices.indices, id: \.self) { i in
                    let selected = fixture.values["dictation"] == i
                    SettingsBlock {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            Button(choices[i]) { change("dictation", to: i) }
                                .buttonStyle(.pill(selected ? .filled : .quiet, size: .row))
                                .accessibilityAddTraits(selected ? .isSelected : [])
                            Text(details[i] + (selected ? " · Selected" : "")).font(.line).foregroundStyle(
                                Palette.muted)
                        }
                        .padding(.vertical, Metrics.Spacing.m)
                    }
                }
                feedback("dictation")
            }
        }

        @ViewBuilder private func feedback(_ id: String) -> some View {
            if let state = fixture.feedback[id] {
                Group {
                    if state == .saved { Label(state.rawValue, systemImage: "checkmark") } else { Text(state.rawValue) }
                }
                .font(.line).foregroundStyle(
                    state == .refused ? Palette.flag : state == .saved ? Palette.ok : Palette.muted)
            }
        }

        private func change(_ key: String, to value: Int) {
            fixture.values[key] = key == "offer" ? 1 : value
            if key == "face" { fixture.feedback[key] = .saved }
            if ["transcribe", "dictation", "reminder"].contains(key) { fixture.feedback[key] = .saving }
        }
    }
#endif
