import LifeNavigation
import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// Where Settings opens (`life://open?screen=settings/<place>`): one of the phone's own pages, or a setting by its key
/// or a section by its id (the section's page). Nil: the root.
/// Settings, over the thread (`OutsideThread.settings`): the root lists `read_settings`'s sections in its order, each
/// page draws its settings by control kind (`SettingRow`); then Preferences and the pages this phone holds
/// itself. Nothing here names a setting: a new one reaches this screen from Life alone.
extension EnvironmentValues {
    /// True when `SettingsScreen` is pushed onto the main `NavigationStack` rather than inside a modal sheet.
    @Entry var isPushedSettings = false
}

/// Pushes a `SettingsPath` onto `OutsideThreadDoor` when Settings is pushed on a tab's `NavigationStack`, or uses a
/// standard `NavigationLink` inside a modal Settings sheet.
struct SettingsLink<Label: View>: View {
    let value: SettingsPath
    @ViewBuilder let label: () -> Label
    @Environment(\.isPushedSettings) private var isPushed
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if isPushed {
            Button {
                door.open(.settingsPage(value))
            } label: {
                label()
            }
        } else {
            NavigationLink(value: value, label: label)
        }
    }
}

/// One pushed Settings sub-page rendered on a tab's `NavigationStack`.
struct SettingsSubpageView: View {
    let page: SettingsPath
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dismiss) private var dismiss

    private var pushedPath: Binding<[SettingsPath]> {
        Binding(
            get: { [] },
            set: { next in
                for item in next { door.open(.settingsPage(item)) }
            }
        )
    }

    var body: some View {
        Group {
            #if DEBUG
                if case .captureDump = page {
                    CaptureDump()
                } else {
                    subpage
                }
            #else
                subpage
            #endif
        }
        .background(Palette.bg.ignoresSafeArea())
        .environment(\.isPushedSettings, true)
    }

    @ViewBuilder private var subpage: some View {
        switch page {
        case .section(let id): SettingsSectionPage(id: id, path: pushedPath)
        case .value(let key): SettingValuePage(key: key)
        case .phone(let phonePage): phonePage.view { door.open(.settingsPage(.phone($0))) }
        case .instructions: InstructionsPage(path: pushedPath)
        case .instruction(let scope):
            SettingsScroll {
                PreferenceEditor(line: nil, fixed: scope) { dismiss() }
            }.navigationTitle(GlanceCopy.instructions)
        case .history: InstructionsHistoryPage()
        case .vault: VaultPage()
        case .updates: UpdatesPage()
        case .ownerVoice: OwnerVoicePage()
        case .textAndSpacing: TextAndSpacingPage()
        case .profile, .agent, .reconnectNetwork, .chatFilter: settingsDetailPage(page)
        #if DEBUG
            case .captureDump: EmptyView()
        #endif
        }
    }
}

struct SettingsScreen: View {
    var initial: SettingsPlace?
    var isPushed = false
    @Environment(\.dismiss) private var dismiss
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    private var path: [SettingsPath] {
        get { door.settingsPath }
        nonmutating set { door.settingsPath = newValue }
    }
    @State private var search = ""
    /// Where it opened has been taken: once, after the first read on a cold cache (#2827).
    @State private var hasOpenedInitial = false

    var body: some View {
        if initial == .ownerVoice && onboarding.record.showsFlow {
            OwnerVoicePage()
                .toolbar { CloseItem { dismiss() } }
                .sheetStack()
        } else if case .reconnectNetwork(let source) = initial {
            // A card or chat opens sign-in directly. Done returns to where the owner tapped.
            NetworkReconnectPage(source: source, label: NetworkName.name(source))
                .toolbar { CloseItem { dismiss() } }
                .sheetStack()
        } else {
            settings
        }
    }

    @ViewBuilder private var settings: some View {
        if isPushed {
            root
                .navigationTitle(GlanceCopy.settings)
                .navigationBarTitleDisplayMode(.inline)
                .searchable(text: $search, prompt: "Search settings")
                .background(Palette.bg.ignoresSafeArea())
                .environment(\.isPushedSettings, true)
                .notesOpening(.settings)
                .task { await life.refreshSettings() }
        } else {
            PageRouter(path: Binding(get: { door.settingsPath }, set: { door.settingsPath = $0 })) {
                root
                    .navigationTitle(GlanceCopy.settings)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { CloseItem { dismiss() } }
                    .searchable(text: $search, prompt: "Search settings")
                    .navigationDestination(for: SettingsPath.self) { page in
                        #if DEBUG
                            if case .captureDump = page {
                                CaptureDump()
                            } else {
                                settingsPage(page)
                            }
                        #else
                            settingsPage(page)
                        #endif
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
    }

    /// A pushed page and its Close.
    private func settingsPage(_ page: SettingsPath) -> some View {
        Group {
            switch page {
            case .section(let id):
                SettingsSectionPage(id: id, path: Binding(get: { door.settingsPath }, set: { door.settingsPath = $0 }))
            case .value(let key): SettingValuePage(key: key)
            case .phone(let page): page.view { path.append(.phone($0)) }
            case .instructions:
                InstructionsPage(path: Binding(get: { door.settingsPath }, set: { door.settingsPath = $0 }))
            case .instruction(let scope):
                SettingsScroll {
                    PreferenceEditor(line: nil, fixed: scope) { dismiss() }
                }.navigationTitle(GlanceCopy.instructions)
            case .history: InstructionsHistoryPage()
            case .vault: VaultPage()
            case .updates: UpdatesPage()
            case .ownerVoice: OwnerVoicePage()
            case .textAndSpacing: TextAndSpacingPage()
            case .profile, .agent, .reconnectNetwork, .chatFilter: settingsDetailPage(page)
            #if DEBUG
                case .captureDump: EmptyView()  // drawn with no Close, by the destination
            #endif
            }
        }
        .toolbar { if page != .instructions { CloseItem { dismiss() } } }
    }

    /// Opens where the link said, once: at once from a kept read, else when the first read lands.
    private func openInitial() {
        guard !hasOpenedInitial, path.isEmpty, let initial else { return }
        switch initial {
        case .ownerVoice: path = [.ownerVoice]
        case .phone(let page): path = [.phone(page)]
        case .newInstruction(let scope): path = [.instruction(scope)]
        case .reconnectNetwork: return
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

    private var showsPreferences: Bool {
        search.isEmpty || GlanceCopy.instructions.localizedCaseInsensitiveContains(search)
            || "Instructions".localizedCaseInsensitiveContains(search)
    }

    private var showsVault: Bool {
        search.isEmpty || "Vault".localizedCaseInsensitiveContains(search)
            || "1Password".localizedCaseInsensitiveContains(search)
    }

    private var preferencesGroup: some View {
        group([SettingsPath.instructions]) { _ in
            Row(
                title: GlanceCopy.instructions, icon: "text.quote",
                detail: life.instructions.value.map { "\($0.count)" }, isInList: true
            ) { RowValue() }
        } open: {
            $0
        } identify: { _ in
            AID.preferences
        }
    }

    private var vaultGroup: some View {
        group([SettingsPath.vault]) { _ in
            Row(title: "Vault", icon: "key.horizontal", detail: "1Password", isInList: true) { RowValue() }
        } open: {
            $0
        } identify: { _ in
            AID.vault
        }
    }

    private var root: some View {
        SettingsScroll(spacing: Metrics.Spacing.l) {
            VStack(spacing: Metrics.Spacing.l) {
                if search.isEmpty
                    || "Updates Computer updates iPhone updates TestFlight version support"
                        .localizedCaseInsensitiveContains(search)
                {
                    group([SettingsPath.updates]) { _ in
                        Row(
                            title: "Updates",
                            icon: "arrow.down.circle",
                            isInList: true
                        ) {
                            RowValue(text: hostUpdates.trailingSettingsSummary)
                        }
                    } open: {
                        $0
                    }
                }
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
                            } open: {
                                .section($0.id)
                            } identify: {
                                AID.settingsSection($0.id)
                            }
                        }
                    } else {
                        ReadWait(state: life.settings)
                    }
                }
                if showsPreferences { preferencesGroup }
                if search.isEmpty
                    || "Your voice recognition Hey Life instant feedback".localizedCaseInsensitiveContains(search)
                {
                    group([SettingsPath.ownerVoice]) { _ in
                        Row(
                            title: "Your voice", icon: "waveform", detail: "Hey Life and instant feedback",
                            isInList: true
                        ) { RowValue() }
                    } open: {
                        $0
                    }
                }
                if showsVault { vaultGroup }
                if search.isEmpty {
                    group(PhonePage.listed) { page in
                        Row(title: page.title, icon: page.symbol, isInList: true) { RowValue() }
                    } open: {
                        .phone($0)
                    }
                } else {
                    let found =
                        view?.settings.filter {
                            $0.matches(search)
                                && isVisibleSetting($0, view: view)
                        } ?? []
                    if view == nil {
                        ReadWait(state: life.settings).padding(.horizontal, Metrics.gutter)
                    } else if found.isEmpty, !showsPreferences, !showsVault {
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
        _ items: [Item], @ViewBuilder row: @escaping (Item) -> Label, open: @escaping (Item) -> SettingsPath,
        identify: @escaping (Item) -> String? = { _ in nil }
    ) -> some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(Array(items.enumerated()), id: \.element) { index, item in
                SettingsLink(value: open(item)) { row(item) }
                    .buttonStyle(.groupedRow())
                    .identified(identify(item))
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
        "profile": "person.crop.circle", "devicesAndPairing": "iphone", "host": "laptopcomputer",
        "developer": "hammer",
    ]
}

@ViewBuilder private func settingsDetailPage(_ page: SettingsPath) -> some View {
    switch page {
    case .profile(let part): ProfilePage(part: part)
    case .agent(let id): AgentPage(id: id)
    case .reconnectNetwork(let source, let label): NetworkReconnectPage(source: source, label: label)
    case .chatFilter(let id): ChatFilterPage(id: id)
    default: EmptyView()
    }
}

/// A page's scroll: the gutter, the reading width, the soft edge.

/// A read not there yet: waiting, or why it failed.

/// One section's settings, in the read's order, under its Mac steps and the parts Life gives beside its settings
/// (`SettingsSectionParts`); those only the phone's own page draws (`phone`, Messaging's networks) under them, out of
/// reach headed by that page's notice.

/// Pendant-only controls follow the same visibility in search and sections.
func isVisibleSetting(_ setting: Setting, view: SettingsView?) -> Bool {
    setting.isVisible(hasPendant: view?.phone.hasNoPendant != true)
}
