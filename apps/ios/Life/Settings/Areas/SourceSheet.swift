import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One source: whether Life reads it, whether memory shows it and, for a messaging app, what people there see.
struct SourceSheet: View {
    let id: String
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isWriting = false
    @State private var failure: String?

    private enum Memory: Hashable { case shown, hidden, off }

    private var source: DataSource? {
        DataSource.all(in: settings.value, integrations: integrationsRead.value)?.first { $0.id == id }
    }
    private var integration: Integration? {
        integrationsRead.value?.all.first { $0.source == id || $0.network == id }
    }
    private var network: ListedReach? {
        messaging.list.read.value?.networkReach.first { $0.source == id }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let source {
                HStack(spacing: Metrics.Spacing.m) {
                    SourceIcon(source: source)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(source.name).font(.profileName).foregroundStyle(Palette.fg)
                            .accessibilityAddTraits(.isHeader)
                        Text(source.holds ?? (source.isOn ? "Amount unknown" : "Not read")).font(.body15)
                            .foregroundStyle(Palette.muted)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                memory(source)
                if let why = integration?.why, source.isOn, source.problem != nil {
                    Text(why).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
                }
                if integration?.group == .messaging { messaging(source) }
            } else {
                ReadWait(state: settings[""])
            }
        }
        .disabled(life.isOutOfReach)
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .task {
            async let chats: Void = messaging.list.refresh()
            async let integrations: Void = life.refreshIntegrations()
            _ = await (chats, integrations)
        }
    }

    // MARK: Memory

    @ViewBuilder private func memory(_ source: DataSource) -> some View {
        let now: Memory = !source.isOn ? .off : source.isHidden ? .hidden : .shown
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ChoiceSelector(
                label: source.name,
                choices: [(.shown, "In memory"), (.hidden, "Hidden from memory"), (.off, "Off")], selection: now,
                choose: { choose($0, source) }
            )
            .disabled(isWriting)
            Text(effect(now, isHidden: source.isHidden)).font(.line).foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity)
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        if now == .off, source.isInUse {
            HStack(spacing: Metrics.Spacing.m) {
                Text("Hide what it already knows").font(.rowTitle).foregroundStyle(Palette.fg)
                    .frame(maxWidth: .infinity, alignment: .leading).accessibilityHidden(true)
                RowSwitch(title: "Hide what it already knows", isOn: source.isHidden) { setHidden($0, source) }
                    .disabled(isWriting)
            }
            .frame(minHeight: Metrics.tapTarget)
        }
    }

    private func effect(_ memory: Memory, isHidden: Bool) -> String {
        switch memory {
        case .shown: "Life reads it and remembers what matters."
        case .hidden: "Life keeps reading it, but leaves it out of your memory."
        case .off:
            isHidden
                ? "Life stops reading it. What it already knows stays hidden."
                : "Life stops reading it. What it already knows stays."
        }
    }

    /// Hides before it reads, and reads before it shows, so nothing hidden appears on the way.
    private func choose(_ memory: Memory, _ source: DataSource) {
        guard !isWriting else { return }
        switch memory {
        case .off: setOn(false, source)
        case .shown: setOn(true, source) { setHidden(false, source) }
        case .hidden: setHidden(true, source) { setOn(true, source) }
        }
    }

    private func setOn(_ isOn: Bool, _ source: DataSource, then next: @escaping () -> Void = { /* nothing */  }) {
        guard isOn != source.isOn else {
            next()
            return
        }
        guard let setting = settings.value?.setting("sources") else { return }
        let items = setting.value.items.filter { $0 != .string(id) } + (isOn ? [.string(id)] : [])
        Optional(door).change(setting, to: .list(items)) { confirmed in
            write(setting, .list(items), confirmed: confirmed, then: next)
        }
    }

    private func setHidden(
        _ isHidden: Bool, _ source: DataSource, then next: @escaping () -> Void = { /* nothing */  }
    ) {
        guard isHidden != source.isHidden else {
            next()
            return
        }
        guard let setting = settings.value?.setting(HiddenSources.key) else { return }
        let value = HiddenSources.after(HiddenSources.of(setting.value), id, isHidden: source.isHidden)
        door.open(
            .confirm(
                .init(
                    title: isHidden ? "Hide \(source.name) from memory?" : "Show \(source.name) in memory?",
                    message: isHidden
                        ? "Your days, search, people and matters leave it out. Life keeps what it has, so Show in memory is instant; summaries about people and projects may still mention it."
                        : "Everything Life read from \(source.name) comes back into your days, search, people and matters.",
                    action: isHidden ? "Hide from memory" : "Show in memory", isDestructive: isHidden
                ) { write(setting, value, confirmed: true, then: next) }))
    }

    private func write(_ setting: Setting, _ value: SettingValue, confirmed: Bool, then next: @escaping () -> Void) {
        (isWriting, failure) = (true, nil)
        Task {
            failure = await life.changeSetting(setting, to: value, confirmed: confirmed)
            isWriting = false
            await life.refreshIntegrations()
            if failure == nil { next() }
        }
    }

    // MARK: A messaging app

    @ViewBuilder private func messaging(_ source: DataSource) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Text(network?.availability(in: integration) ?? "Not connected").font(.rowTitle)
                .foregroundStyle(network?.isFlaggedInSettings(in: integration) == true ? Palette.flag : Palette.fg)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let ref = life.signInCard(for: id)?.signInPINRef(for: id) {
                GlassKey(title: PhoneCopy.showSignInPIN) { door.openSignInCard(ref) }
            } else if integration?.canReconnectFromPhone == true, integration?.needsFullDiskAccess == false {
                GlassKey(title: network == nil ? "Connect" : PhoneCopy.reconnect) {
                    close()
                    door.openSettings(.reconnectNetwork(source: id, label: source.name))
                }
                .accessibilityIdentifier(AID.reconnectNetwork(id))
            }
        }
        .frame(minHeight: Metrics.tapTarget)
        if let network {
            let list = messaging.list
            ForEach(ChatSignal.allCases.filter { network.takes[$0] }, id: \.self) { signal in
                let key = ChatMarkKey.signal(id, signal)
                SettingSwitchRow(
                    title: settings.value?.setting(signal.settingKey)?.label ?? signal.title,
                    detail: signal == .readReceipts ? "People see when you read" : "People see when you type",
                    isOn: list.isOn(signal, in: network), isTicked: list.isSaved(key), refusal: list.refusal(key)
                ) { isOn in
                    Task { await list.changeSignal(signal, on: isOn, source: id) }
                }
            }
            drafts(network, list)
        }
    }

    private func drafts(_ network: ListedReach, _ list: ChatListStore) -> some View {
        let now = list.notify(of: .source(id), read: network.notify) ?? .on
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("Draft notifications").font(.rowTitle).foregroundStyle(Palette.fg)
                .accessibilityAddTraits(.isHeader)
            ChoiceSelector(
                label: "Draft notifications", choices: ChatNotify.levels.map { ($0, $0.title) },
                selection: now == .unknown ? .on : now
            ) { picked in
                guard picked != now else { return }
                Task { await list.notify(picked, for: .source(id)) }
            }
            Text(now.note).font(.line).foregroundStyle(Palette.muted)
            if let refusal = list.refusal(.notify(.source(id))) {
                Text(refusal).font(.line).foregroundStyle(Palette.flag)
            }
        }
    }
}

#if DEBUG
    #Preview("Source: in memory") { PrivacyPreview { SourceSheet(id: "notes") { /* made up */  } } }
    #Preview("Source: signed out") { PrivacyPreview(.long) { SourceSheet(id: "telegram") { /* made up */  } } }
    #Preview("Source: off") { PrivacyPreview { SourceSheet(id: "git") { /* made up */  } } }
    #Preview("Source: unknown") { PrivacyPreview(.unknown) { SourceSheet(id: "notes") { /* made up */  } } }
#endif
