import LifeSettingsMeta
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One source: whether Life reads it, whether memory shows it and, for a messaging app, what people there see.
struct SourceSheet: View {
    @State private var zoomScope = UUID()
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

    /// The chat list was read without this app, and nothing says it works: unread, it says nothing.
    private var isAbsent: Bool {
        messaging.list.read.value != nil && network == nil && integration?.state != .working
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let source {
                SourcePicture(source: source)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(source.name).font(.settingsFigure).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                    Text(source.holds ?? (source.isOn ? "Amount unknown" : "Not read")).font(.titleLight)
                        .foregroundStyle(Palette.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                memory(source)
                if let why = integration?.why, source.isOn, source.problem != nil {
                    Text(why).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
                }
                if integration?.group == .messaging { messaging(source) }
            } else {
                ReadWait(state: settings[""], missing: DataSource.unknown)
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
            SettingsNoteLine(text: effect(now, isHidden: source.isHidden))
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
        Optional(door).change(setting, to: setting.value.with(.string(id), isIn: isOn)) { confirmed in
            write(setting, isIn: isOn, confirmed: confirmed, then: next)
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
        door.open(
            .confirm(
                .init(
                    title: isHidden ? "Hide \(source.name) from memory?" : "Show \(source.name) in memory?",
                    message: isHidden
                        ? "Your days, search, people and matters leave it out. Life keeps what it has, so Show in memory is instant; summaries about people and projects may still mention it."
                        : "Everything Life read from \(source.name) comes back into your days, search, people and matters.",
                    action: isHidden ? "Hide from memory" : "Show in memory", isDestructive: isHidden
                ) { write(setting, isIn: isHidden, confirmed: true, then: next) }), zoom: .system)
    }

    /// Every source shares these lists: only this one's place in it changes.
    private func write(_ setting: Setting, isIn: Bool, confirmed: Bool, then next: @escaping () -> Void) {
        (isWriting, failure) = (true, nil)
        Task {
            let save = await life.changeSetting(setting, confirmed: confirmed) { $0.with(.string(id), isIn: isIn) }
            (failure, isWriting) = (save.refusal, false)
            await life.refreshIntegrations()
            if save == .saved { next() }
        }
    }

    // MARK: A messaging app

    @ViewBuilder private func messaging(_ source: DataSource) -> some View {
        let app = life.messagingNetworks.first { $0.source == id }
        let pin = life.signInCard(for: id)?.signInPINRef(for: id)
        let canReconnect = integration?.canReconnectFromPhone == true && integration?.needsFullDiskAccess == false
        if let pin {
            let pinSource = zoomID(zoomScope, "pin-\(id)")
            Button(PhoneCopy.showSignInPIN) { door.openAsk(.ref(pin), zoom: .from(pinSource)) }
                .buttonStyle(.pill(.filled))
                .pageZoomSource(pinSource)
        } else if canReconnect, integration?.needsSignIn == true || isAbsent {
            Button("Sign in to \(source.name)") { reconnect(source) }.buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.reconnectNetwork(id))
        } else {
            HStack(spacing: Metrics.Spacing.m) {
                Text(app?.connection ?? "Unknown").font(.rowTitle)
                    .foregroundStyle(app?.isFlagged == true ? Palette.flag : Palette.fg)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if canReconnect {
                    GlassKey(title: PhoneCopy.reconnect) { reconnect(source) }
                        .accessibilityIdentifier(AID.reconnectNetwork(id))
                }
            }
            .frame(minHeight: Metrics.tapTarget)
        }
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

    private func reconnect(_ source: DataSource) {
        close()
        door.openSettings(.reconnectNetwork(source: id, label: source.name), zoom: .system)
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

/// The source and Life, with a line between them only while Life reads it, and Life's eye closed while it is hidden.
private struct SourcePicture: View {
    let source: DataSource

    var body: some View {
        HStack(spacing: Metrics.Spacing.content) {
            ProductTile(
                product: source.product, name: source.name, size: Metrics.Settings.sourceMark, isOn: source.isOn,
                appearance: source.appearance)
            Capsule().fill(source.isOn ? Palette.fg : Palette.line)
                .frame(width: Metrics.Settings.sourceLine, height: Metrics.Settings.sourceLineHeight)
            ProductTile(product: .life, name: "Life", size: Metrics.Settings.sourceMark, isHidden: source.isHidden)
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: source)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    #Preview("Source: in memory") { PrivacyPreview { SourceSheet(id: "notes") { /* made up */  } } }
    #Preview("Source: signed out") { PrivacyPreview(.long) { SourceSheet(id: "telegram") { /* made up */  } } }
    #Preview("Source: off") { PrivacyPreview { SourceSheet(id: "git") { /* made up */  } } }
    #Preview("Source: unknown") { PrivacyPreview(.unknown) { SourceSheet(id: "notes") { /* made up */  } } }
#endif
