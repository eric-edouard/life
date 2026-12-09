import LifeConnector
import LifeUI
import SwiftUI

/// Where Settings opens (`life://open?screen=settings/<place>`): one of the phone's own pages, or a setting by its key
/// or a section by its id (the section's page). Nil: the root.
enum SettingsPlace: Hashable {
    case phone(PhonePage)
    case setting(String)

    init(_ raw: String) {
        self = PhonePage(rawValue: raw).map(Self.phone) ?? .setting(raw)
    }
}

/// A page Settings pushes.
enum SettingsPath: Hashable {
    case section(String)
    /// A setting typed or with parts, on its own page, by its key.
    case value(String)
    case phone(PhonePage)
    case instructions
    /// An instruction opened by its id; nil: a new one.
    case instruction(String?)
    case history
}

/// Settings, over the thread (`OutsideThread.settings`): the root lists `read_settings`'s sections in its order, each
/// page draws its settings by control kind (`SettingRow`); then the Instructions and the pages this phone holds
/// itself. Nothing here names a setting: a new one reaches this screen from Life alone.
struct SettingsScreen: View {
    var initial: SettingsPlace?
    @Environment(\.dismiss) private var dismiss
    @Environment(LifeStore.self) private var life
    @State private var path: [SettingsPath] = []
    @State private var search = ""

    var body: some View {
        NavigationStack(path: $path) {
            root
                .navigationTitle("Settings")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { CloseItem { dismiss() } }
                .searchable(text: $search, prompt: "Search settings")
                .navigationDestination(for: SettingsPath.self) { page in
                    Group {
                        switch page {
                        case .section(let id): SettingsSectionPage(id: id, path: $path)
                        case .value(let key): SettingValuePage(key: key)
                        case .phone(let page): page.view { path.append(.phone($0)) }
                        case .instructions: InstructionsPage(path: $path)
                        case .instruction(let id): InstructionPage(id: id)
                        case .history: InstructionsHistoryPage()
                        }
                    }
                    .toolbar { CloseItem { dismiss() } }
                }
        }
        .background(Palette.sheet)
        .presentationBackground(Palette.sheet)
        .notesOpening(.settings)
        .accessibilityIdentifier("settings.sheet")
        .task { await life.refreshSettings() }
        .onAppear {
            guard path.isEmpty, let initial else { return }
            switch initial {
            case .phone(let page): path = [.phone(page)]
            case .setting(let key):
                let view = life.settings.value
                if let section = view?.setting(key)?.section ?? view?.sections.first(where: { $0.id == key })?.id {
                    path = [.section(section)]
                }
            }
        }
    }

    private var view: SettingsView? { life.settings.value }

    /// His defaults on Everything that lead `section`, as its rows.
    private func defaults(in section: String) -> [Setting] {
        (life.instructions.value?.defaults ?? []).filter { $0.section == section }.map(\.setting)
    }

    private var root: some View {
        SettingsScroll(spacing: Metrics.Spacing.l) {
            VStack(spacing: Metrics.Spacing.l) {
                if search.isEmpty {
                    if let view {
                        ForEach(Self.clusters(of: view.sections.count), id: \.self) { range in
                            group(range.map { view.sections[$0] }) { section in
                                Row(
                                    title: section.title, icon: Self.symbols[section.id] ?? "gearshape",
                                    detail: view.summary(of: section.id, leading: defaults(in: section.id))
                                        .nilIfEmpty, isInList: true
                                ) { RowValue() }
                                .accessibilityIdentifier("settings.section.\(section.id)")
                            } open: {
                                .section($0.id)
                            }
                        }
                    } else {
                        ReadWait(state: life.settings)
                    }
                    group([SettingsPath.instructions]) { _ in
                        Row(
                            title: "Instructions", icon: "text.quote",
                            detail: life.instructions.value.map { "\($0.count)" }, isInList: true
                        ) { RowValue() }
                    } open: {
                        $0
                    }
                    group(PhonePage.listed) { page in
                        Row(title: page.title, icon: page.symbol, isInList: true) { RowValue() }
                    } open: {
                        .phone($0)
                    }
                } else {
                    let found = view?.settings.filter { $0.matches(search) } ?? []
                    group(found) { setting in
                        Row(
                            title: setting.label,
                            detail: view?.sections.first { $0.id == setting.section }?.title, isInList: true
                        ) { RowValue(text: setting.words(setting.value)) }
                    } open: {
                        .section($0.section)
                    }
                }
            }
            .padding(.horizontal, -Metrics.gutter)
        }
        .task { if life.instructions.value == nil { await life.refreshInstructions() } }
    }

    /// Rows in one quiet group, each pushing its page.
    private func group<Item: Hashable, Label: View>(
        _ items: [Item], @ViewBuilder row: @escaping (Item) -> Label, open: @escaping (Item) -> SettingsPath
    ) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element) { index, item in
                NavigationLink(value: open(item)) { row(item) }
                    .buttonStyle(.groupedRow(at: index, of: items.count))
            }
        }
    }

    /// The sections in quiet groups, separated by space alone, four at most to a group.
    static func clusters(of count: Int) -> [[Int]] {
        stride(from: 0, to: count, by: 4).map { Array($0..<min($0 + 4, count)) }
    }

    /// Each section's mark: a symbol, never words; a section the phone doesn't know yet takes the gear.
    private static let symbols = [
        "general": "gearshape", "notifications": "bell", "messaging": "bubble.left.and.bubble.right",
        "appearance": "circle.lefthalf.filled", "todosAndCalendar": "checklist", "payments": "creditcard",
        "pendant": "waveform", "sources": "tray.full", "ai": "cpu", "agents": "person.2",
        "profile": "person.crop.circle", "devicesAndPairing": "iphone", "mac": "laptopcomputer",
        "developer": "hammer",
    ]
}

/// A page's scroll: the gutter, the reading width, the soft edge.
struct SettingsScroll<Content: View>: View {
    var spacing = Metrics.Spacing.xl
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: spacing) { content }
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.l)
                .readingWidth()
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .background(Palette.sheet)
    }
}

/// A read not there yet: waiting, or why it failed.
struct ReadWait<V: Sendable>: View {
    let state: ReadState<V>

    var body: some View {
        if let why {
            Text(why).font(.line).foregroundStyle(Palette.flag).padding(.horizontal, Metrics.gutter)
        } else {
            Spinner().frame(maxWidth: .infinity)
        }
    }

    private var why: String? {
        switch state.shown() {
        case .failed(let reason): reason
        case .unreachable: MCPError.unreachable.reason
        case .notPaired: MCPError.notPaired.reason
        default: nil
        }
    }
}

/// One section's settings, in the read's order; those only the phone's own page draws (`phone`, Messaging's networks)
/// under them, out of reach headed by that page's notice.
struct SettingsSectionPage: View {
    let id: String
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life

    var body: some View {
        let view = life.settings.value
        let isMessaging = id == MessagingSettings.section
        SettingsScroll(spacing: Metrics.Spacing.xl + Metrics.Spacing.xs) {
            if isMessaging { MessagingOutOfReach() }
            // His defaults on Everything lead their section, written as his instructions.
            ForEach(life.instructions.value?.defaults?.filter { $0.section == id } ?? []) { row in
                LiveSettingRow(
                    setting: row.setting,
                    writes: { value, _ in
                        guard let pick = row.pick(value, now: life.now()) else { return nil }
                        return await life.recordInstruction(pick)
                    })
            }
            ForEach(view?.settings(in: id).filter { !$0.rules.contains(.phone) } ?? []) { setting in
                LiveSettingRow(setting: setting) { path.append(.value(setting.key)) }
            }
            if isMessaging { MessagingSettings() }
        }
        .navigationTitle(view?.sections.first { $0.id == id }?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// A `SettingRow` that writes: his change shows at once and goes through `change_setting` (after "Are you sure?" when
/// its rules ask), then Life's read; a refusal shows Life's reason under it and the value goes back.
struct LiveSettingRow: View {
    let setting: Setting
    var open: () -> Void = {}
    /// Where his change goes instead of `change_setting` (his defaults: `record_instruction`); Life's refusal, or nil.
    var writes: ((SettingValue, Bool) async -> String?)?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var pending: SettingValue?
    @State private var failure: String?

    var body: some View {
        SettingRow(
            setting: setting, value: pending ?? setting.value, failure: failure, change: change,
            showInfo: { door?.open(.settingInfo($0)) }, open: open
        )
        .disabled(life.isOutOfReach)
        .onChange(of: setting.value) { pending = nil }
    }

    private func change(_ value: SettingValue) {
        let shown = value == .null ? setting.default : value
        guard shown != (pending ?? setting.value) else { return }
        guard setting.needsConfirm(to: value) else { return write(value, shown: shown, confirmed: false) }
        door?.open(
            .confirm(
                .init(
                    title: "Are you sure?", message: setting.info?.effect ?? setting.label,
                    action: setting.words(shown) ?? SettingRow.notSet
                ) { write(value, shown: shown, confirmed: true) }))
    }

    private func write(_ value: SettingValue, shown: SettingValue, confirmed: Bool) {
        (pending, failure) = (shown, nil)
        Task {
            if let writes {
                failure = await writes(value, confirmed)
            } else {
                failure = await life.changeSetting(setting, to: value, confirmed: confirmed)
            }
            pending = nil
        }
    }
}

/// A setting typed, picked from a list or with parts, on its own page: its name and "i", then its editor by control
/// kind; a value with parts reads as its lines (changed through Ask Life).
struct SettingValuePage: View {
    let key: String
    @Environment(LifeStore.self) private var life
    @State private var text = ""
    @State private var day = Date()

    /// A date setting's day, in his zone: the day he picked, never UTC's.
    static var dayStyle: Date.ISO8601FormatStyle { .init(timeZone: .current).year().month().day() }

    var body: some View {
        let setting = life.settings.value?.setting(key)
        SettingsScroll {
            if let setting {
                LiveSettingEditor(setting: setting, text: $text, day: $day)
            }
        }
        .navigationTitle(setting?.label ?? "")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            text = setting.flatMap { Setting.words($0.value) } ?? ""
            day = setting?.value.text.flatMap { try? Date($0, strategy: Self.dayStyle) } ?? Date()
        }
    }
}

/// The editor of one value-page setting, writing through `LiveSettingRow`'s path.
private struct LiveSettingEditor: View {
    let setting: Setting
    @Binding var text: String
    @Binding var day: Date
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var failure: String?
    @State private var added = ""

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SettingName(title: setting.label, info: setting.info) { door?.open(.settingInfo($0)) }
                if let caption = setting.caption { Text(caption).font(.line).foregroundStyle(Palette.muted) }
                DefaultLine(word: setting.words(setting.default) ?? SettingRow.notSet, differs: setting.isChanged) {
                    change(.null)
                }
            }
            editor
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
        }
        .disabled(life.isOutOfReach)
    }

    @ViewBuilder private var editor: some View {
        switch setting.control {
        case .text, .number:
            Field(prompt: setting.label, text: $text) { save() }
            Button("Save", action: save).buttonStyle(.pill(.filled))
        case .date:
            DatePicker(setting.label, selection: $day, displayedComponents: .date).datePickerStyle(.graphical)
                .tint(Palette.fg)
            Button("Save") { change(.string(day.formatted(SettingValuePage.dayStyle))) }
                .buttonStyle(.pill(.filled))
        case .list:
            RowGroup {
                ForEach(setting.value.items, id: \.self) { item in
                    Row(title: Setting.words(item) ?? "") {
                        RowButton(title: "Remove") { change(.list(setting.value.items.filter { $0 != item })) }
                    }
                }
            }
            Field(prompt: setting.label, text: $added) {
                let word = added.trimmingCharacters(in: .whitespaces)
                guard !word.isEmpty else { return }
                change(.list(setting.value.items + [.string(word)]))
                added = ""
            }
        case .multi(let options):
            RowGroup {
                ForEach(options, id: \.self) { option in
                    let isOn = setting.value.items.contains(.string(option))
                    let label = setting.words(.string(option)) ?? option
                    Row(title: label) {
                        RowSwitch(title: label, isOn: isOn) { on in
                            change(
                                .list(
                                    options.filter { $0 == option ? on : setting.value.items.contains(.string($0)) }
                                        .map(SettingValue.string)))
                        }
                    }
                }
            }
        case .page, .pills, .switch, .stepper, .unknown:
            RowGroup {
                if case .record(let parts) = setting.value {
                    ForEach(parts.keys.sorted(), id: \.self) { part in
                        Row(title: part) {
                            Text(Setting.words(parts[part] ?? .null) ?? SettingRow.notSet).font(.line)
                                .foregroundStyle(Palette.muted)
                        }
                    }
                } else {
                    Row(title: setting.words(setting.value) ?? SettingRow.notSet) { EmptyView() }
                }
            }
        }
    }

    private func save() {
        let words = text.trimmingCharacters(in: .whitespaces)
        if case .number = setting.control {
            // Words that aren't a number go as typed, for Life to refuse with its reason; only empty is a reset.
            change(words.isEmpty ? .null : Double(words).map(SettingValue.number) ?? .string(words))
        } else {
            change(words.isEmpty ? .null : .string(words))
        }
    }

    private func change(_ value: SettingValue) {
        let write = { (confirmed: Bool) in
            failure = nil
            Task { failure = await life.changeSetting(setting, to: value, confirmed: confirmed) }
        }
        guard setting.needsConfirm(to: value) else { return write(false) }
        let shown = value == .null ? setting.default : value
        door?.open(
            .confirm(
                .init(
                    title: "Are you sure?", message: setting.info?.effect ?? setting.label,
                    action: setting.words(shown) ?? SettingRow.notSet
                ) { write(true) }))
    }
}

extension String {
    /// Nil when empty: a line not drawn.
    fileprivate var nilIfEmpty: String? { isEmpty ? nil : self }
}
