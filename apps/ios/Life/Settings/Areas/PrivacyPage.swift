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
        .task {
            async let settings: Void = life.refreshSettings()
            async let integrations: Void = life.refreshIntegrations()
            async let agents: Void = life.refreshRegisteredAgents()
            _ = await (settings, integrations, agents)
        }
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

/// Which page a `PrivacyPart` is.
struct PrivacyPartView: View {
    let part: PrivacyPart

    var body: some View {
        switch part {
        case .sources: DataSourcesPage()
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
