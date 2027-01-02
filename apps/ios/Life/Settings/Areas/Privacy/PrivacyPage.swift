import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Privacy: where his data comes from, where it is kept, and who receives some of it now.
struct PrivacyPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @State private var activity = PrivacyActivityRead()

    /// Life's published privacy policy, the same page its App Store listing names.
    private static let policy = URL(string: "https://hostedbyme.app/privacy")

    var body: some View {
        SettingsPageScaffold(title: SettingsArea.privacy.title, ask: .privacy, isWide: true) {
            if let view = settingsRead.value {
                let sources = DataSource.all(in: view, integrations: integrationsRead.value)
                settingsColumns(firstGap: Metrics.Spacing.l) {
                    map(view, sources)
                } second: {
                    VStack(spacing: Metrics.Spacing.zero) { rows(view, sources) }
                }
                namedPlaceBelow(.privacy)
            } else {
                ReadWait(state: settingsRead[""])
            }
        }
        .task(id: scenePhase == .active ? activity.attempt : nil) {
            if scenePhase == .active { await refreshActivity() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { activity.invalidate() }
        }
        .onChange(of: life.isOutOfReach) { _, offline in
            if offline {
                activity.disconnect()
            } else {
                activity.reconnect()
            }
        }
        .onDisappear { activity.invalidate() }
        .id(life.pairedClientID)
        .task {
            async let integrations: Void = life.refreshIntegrations()
            async let agents: Void = life.refreshRegisteredAgents()
            _ = await (integrations, agents)
        }
    }

    private func refreshActivity() async {
        guard let client = life.pairedClientID else { return }
        let started = activity.begin()
        let answered = await life.rereadSettings()
        activity.finish(
            started, client: client, current: life.pairedClientID,
            succeeded: answered && !Task.isCancelled && scenePhase == .active && !life.isOutOfReach)
    }

    @ViewBuilder private func map(_ view: SettingsView, _ sources: [DataSource]?) -> some View {
        let shared = DataRecipient.all(in: view, overview: view.aiOverview, agents: agentsRead.value)
        let on = sources?.filter(\.isOn) ?? []
        SettingsGroupTitle(title: "Data sharing", isFirst: true).padding(.bottom, Metrics.Spacing.m)
        DataSharingMap(
            sources: on.isEmpty ? Array((sources ?? []).prefix(8)) : on, recipients: shared.recipients,
            openSources: { door.openSettings(.privacy(.sources), zoom: .from($0)) },
            open: { recipient, source in
                door.openSettings(
                    .privacy(recipient.kind == .developer ? .diagnostics : .sharedWith(recipient.id)),
                    zoom: .from(source))
            })
        if !shared.unknown.isEmpty {
            SettingsAside(text: "Unknown right now: \(shared.unknown.formatted(.list(type: .and))).")
        }
    }

    @ViewBuilder private func rows(_ view: SettingsView, _ sources: [DataSource]?) -> some View {
        let on = sources?.count(where: \.isOn)
        let current =
            scenePhase == .active && activity.refreshedClient != nil && activity.refreshedClient == life.pairedClientID
            && !life.isOutOfReach && settingsRead[""].phase == .loaded
        RecentAIActivity(activity: current ? view.aiOverview?.privacy : nil) { activity.invalidate() }

        row("Data sources", on.map { $0 == 1 ? "1 source on" : "\($0) sources on" } ?? "Unknown", .sources)
        row("About you", "Profile, language, people", .aboutYou)
        row("Connected Lives", "Whose Life can ask yours", .connectedLives)
        row("Hidden", "People, chats, and matters", .hidden)
        namedPlaceRow { NamedPlaceRow(area: .privacy) }
        SettingsRowButton(title: "Privacy policy", detail: "What Life keeps and shares", id: AID.privacyPolicy) {
            if let policy = Self.policy { openURL(policy) }
        }
    }

    private func row(_ title: String, _ detail: String, _ part: PrivacyPart) -> some View {
        SettingsRowButton(
            title: title, detail: detail, id: AID.settingsSection("privacy.\(part)"),
            zooming: { door.openSettings(.privacy(part), zoom: .from($0)) }
        )
    }
}

private struct RecentAIActivity: View {
    let activity: AIAccountsOverview.Activity?
    let retry: () -> Void
    @Environment(\.dynamicTypeSize) private var size
    @State private var expanded = false
    @State private var all = false

    var body: some View {
        Button {
            expanded.toggle()
            if !expanded { all = false }
        } label: {
            HStack {
                SettingsRowWords(
                    title: "Recent AI activity", detail: "Direct requests Life tried to send", isFlagged: false)
                Spacer()
                Glyph(.fold, size: 16).foregroundStyle(Palette.muted)
                    .rotationEffect(.degrees(expanded ? 180 : 90))
                    .accessibilityHidden(true)
            }
            .frame(minHeight: Metrics.Settings.row)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityValue(expanded ? UICopy.expanded : UICopy.collapsed)
        if expanded {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if let activity {
                    if activity.coverage == "partial", let since = activity.since, !activity.events.isEmpty {
                        attempts(activity.events, since: since)
                    } else {
                        SettingsFactRow(
                            title: "No attempts recorded",
                            detail:
                                "Life can’t tell whether any were made. This list starts again whenever Life restarts on your computer."
                        )
                    }
                    note("Agents, speech and AI subscriptions aren’t included.")
                } else {
                    SettingsFactRow(
                        title: "Life can’t read this right now", detail: "Check the connection to your computer.")
                    QuietChip("Try again", action: retry)
                }
            }
            .padding(Metrics.Spacing.m)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            .padding(.bottom, Metrics.Spacing.m)
        }
    }

    private func note(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.line).foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func attempts(_ events: [AIAccountsOverview.Activity.Attempt], since: Date) -> some View {
        note(
            "Attempted means Life tried to send. It doesn’t prove anything arrived. Blocked means Life stopped before sending."
        )
        ForEach(events.prefix(all ? 50 : 6).indices, id: \.self) { i in
            let event = events[i]
            if i == 0 || !Calendar.current.isDate(events[i - 1].at, inSameDayAs: event.at) {
                SettingsGroupTitle(title: event.at.formatted(date: .abbreviated, time: .omitted))
            }
            let known = event.recipient == "openrouter"
            let outcome =
                event.outcome == "blocked" ? "Blocked" : event.outcome == "attempted" ? "Attempted" : "Unknown"
            HStack(spacing: Metrics.Spacing.s) {
                if known {
                    ProductTile(product: .openRouter, name: "OpenRouter", size: Metrics.Settings.rowTile, isRound: true)
                }
                SettingsFactRow(title: known ? "OpenRouter" : "Unknown recipient", detail: event.materials) {
                    VStack(alignment: size.isAccessibilitySize ? .leading : .trailing) {
                        Text(outcome).foregroundStyle(event.outcome == "blocked" ? Palette.flag : Palette.fg)
                        Text(event.at, style: .time).foregroundStyle(Palette.muted)
                    }.font(.line)
                }
            }
        }
        if events.count > 6 && !all { QuietChip("Show earlier") { all = true } }
        note(
            "A partial list of up to 50 direct requests since \(since.formatted(date: .abbreviated, time: .shortened)). Request contents aren’t shown. This list starts again whenever Life restarts on your computer."
        )
    }
}

/// Which page a `PrivacyPart` is.
struct PrivacyPartView: View {
    let part: PrivacyPart

    var body: some View {
        switch part {
        case .sources: DataSourcesPage()
        case .googleAccounts: GoogleAccountsPage()
        case .googleAccount(let account): GoogleAccountPage(account: account)
        case .otherSources: OtherSourcesPage()
        case .aboutYou: AboutYouPage()
        case .hidden: HiddenInLifePage()
        case .connectedApps: ConnectedAppsPage()
        case .receipts: ReadReceiptsPage()
        case .diagnostics: UsageAndDiagnosticsPage()
        case .sharedWith(let id): SharedWithPage(id: id)
        case .connectedLives: ConnectedLivesPage()
        case .connectedLife(let id): ConnectedLifePage(id: id)
        case .connectedLifeHistory(let id): ConnectedLifeHistoryPage(id: id)
        }
    }
}

#if DEBUG
    #Preview("Privacy, 7 sources") { PrivacyPreview { PrivacyPage() } }
    #Preview("Privacy, 1 source") { PrivacyPreview(.one) { PrivacyPage() } }
    #Preview("Privacy, 20 sources") { PrivacyPreview(.twenty) { PrivacyPage() } }
    #Preview("Privacy, 20 sources, dark") {
        PrivacyPreview(.twenty) { PrivacyPage() }.preferredColorScheme(.dark)
    }
    #Preview("Privacy, long") { PrivacyPreview(.long) { PrivacyPage() } }
    #Preview("Privacy, nothing on") { PrivacyPreview(.empty) { PrivacyPage() } }
    #Preview("Privacy, unknown") { PrivacyPreview(.unknown) { PrivacyPage() } }
    #Preview("Privacy, More") { PrivacyPreview { SettingsMorePage(area: .privacy) } }
#endif
