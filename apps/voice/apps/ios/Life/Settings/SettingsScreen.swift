import LifeConnector
import LifeUI
import SwiftUI

/// Where Settings opens (`life://open?screen=settings/<place>`): one of the phone's own pages, or a setting by its key
/// or a section by its id (the section's page). Nil: the root.
enum SettingsPlace: Hashable {
    case phone(PhonePage)
    case setting(String)
    /// A new instruction on one subject, its scope fixed (a matter's or a chat's Add rule).
    case newInstruction(InstructionScope)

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
    /// An instruction opened by its id; nil: a new one, on Everything unless its scope is given.
    case instruction(String?, InstructionScope? = nil)
    case history
    case textAndSpacing
    case profile(ProfilePart)
    /// A registered agent's page, by its id.
    case agent(String)
}

/// A subject an instruction holds on, fixed when a matter or chat adds one: its scope and the name it reads as.
struct InstructionScope: Hashable {
    let scope: String
    let name: String
}

/// Settings, over the thread (`OutsideThread.settings`): the root lists `read_settings`'s sections in its order, each
/// page draws its settings by control kind (`SettingRow`); then the Instructions and the pages this phone holds
/// itself. Nothing here names a setting: a new one reaches this screen from Life alone.
struct SettingsScreen: View {
    @Environment(CaptureStore.self) private var capture
    var initial: SettingsPlace?
    @Environment(\.dismiss) private var dismiss
    @Environment(LifeStore.self) private var life
    @State private var path: [SettingsPath] = []
    @State private var search = ""
    /// Where it opened has been taken: once, after the first read on a cold cache (#2827).
    @State private var hasOpenedInitial = false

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
                        case .instruction(let id, let scope):
                            InstructionPage(id: id, fixed: scope, saved: scope == nil ? nil : { dismiss() })
                        case .history: InstructionsHistoryPage()
                        case .textAndSpacing: TextAndSpacingPage()
                        case .profile(let part): ProfilePage(part: part)
                        case .agent(let id): AgentPage(id: id)
                        }
                    }
                    .toolbar { CloseItem { dismiss() } }
                }
        }
        .background(Palette.sheet)
        .presentationBackground(Palette.sheet)
        .notesOpening(.settings)
        .onAppear { openInitial() }
        .task {
            await life.refreshSettings()
            openInitial()
        }
    }

    /// Opens where the link said, once: at once from a kept read, else when the first read lands.
    private func openInitial() {
        guard !hasOpenedInitial, path.isEmpty, let initial else { return }
        switch initial {
        case .phone(let page): path = [.phone(page)]
        case .newInstruction(let scope): path = [.instruction(nil, scope)]
        case .setting(let key):
            guard let view = life.settings.value else { return }
            guard let section = view.setting(key)?.section ?? view.sections.first(where: { $0.id == key })?.id
            else { break }
            path = [.section(section)]
        }
        hasOpenedInitial = true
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
                                ) {
                                    // A Mac step that needs him says so on its section's row, in `flag`.
                                    if view.needsMac(section.id), let words = view.macStepWords {
                                        Text(words.button).font(.line).foregroundStyle(Palette.flag)
                                    }
                                    RowValue()
                                }
                                .accessibilityIdentifier(AID.settingsSection(section.id))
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
                    let found =
                        view?.settings.filter {
                            $0.matches(search)
                                && isVisibleSetting(
                                    $0, view: view,
                                    isOmi: (capture.status.deviceKind ?? CaptureStore.pairedKind) == .omi)
                        } ?? []
                    if view == nil {
                        ReadWait(state: life.settings).padding(.horizontal, Metrics.gutter)
                    } else if found.isEmpty {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            Text("No matching settings").font(.rowTitle).foregroundStyle(Palette.fg)
                            Text("Try another word or check a section below.").font(.line).foregroundStyle(
                                Palette.muted)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, Metrics.gutter)
                        group(view?.sections ?? []) { section in
                            Row(title: section.title, isInList: true) { RowValue() }
                        } open: {
                            .section($0.id)
                        }
                    }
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

/// One section's settings, in the read's order, under its Mac steps and the parts Life gives beside its settings
/// (`SettingsSectionParts`); those only the phone's own page draws (`phone`, Messaging's networks) under them, out of
/// reach headed by that page's notice.
struct SettingsSectionPage: View {
    @Environment(CaptureStore.self) private var capture
    let id: String
    @Binding var path: [SettingsPath]
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(LifeStore.self) private var life

    var body: some View {
        let view = life.settings.value
        let isMessaging = id == MessagingSettings.section
        SettingsScroll(spacing: Metrics.Spacing.xl + Metrics.Spacing.xs) {
            if isMessaging { MessagingOutOfReach() }
            if let view, let words = view.macStepWords, !view.macSteps(in: id).isEmpty {
                MacStepRows(steps: view.macSteps(in: id), words: words)
            }
            SettingsSectionParts(id: id, isBefore: true, path: $path)
            // His defaults on Everything lead their section, written as his instructions.
            ForEach(life.instructions.value?.defaults?.filter { $0.section == id } ?? []) { row in
                LiveSettingRow(
                    setting: row.setting,
                    writes: { value, _ in
                        guard let pick = row.pick(value) else { return nil }
                        return await life.recordInstruction(pick)
                    },
                    beforeChange: { value, write in
                        guard let pick = row.pick(value) else { return }
                        door.record(
                            pick, title: "Stop acting on open matters?",
                            message: "Life will close matching open matters and stay quiet on new ones.",
                            action: "Do nothing", write: write)
                    })
            }
            ForEach(
                view?.settings(in: id).filter {
                    !$0.rules.contains(.phone)
                        && isVisibleSetting(
                            $0, view: view, isOmi: (capture.status.deviceKind ?? CaptureStore.pairedKind) == .omi)
                } ?? []
            ) { setting in
                LiveSettingRow(setting: setting) { path.append(.value(setting.key)) }
            }
            SettingsSectionParts(id: id, isBefore: false, path: $path)
            if isMessaging { MessagingSettings() }
        }
        .navigationTitle(view?.sections.first { $0.id == id }?.title ?? "")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Pendant-only controls follow the same visibility in search and sections.
private func isVisibleSetting(_ setting: Setting, view: SettingsView?, isOmi: Bool) -> Bool {
    if view?.phone.hasNoPendant == true,
        [
            "phone.pendantLight", "phone.pendantBatteryWarning", "phone.pendantStorageWarning", "openAppAfterMinutes",
            "transcription",
        ].contains(setting.key)
    {
        return false
    }
    return !(isOmi && setting.key == "phone.pendantLight")
}
