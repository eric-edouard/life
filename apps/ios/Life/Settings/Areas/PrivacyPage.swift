import LifeMessaging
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
        SettingsPageScaffold(title: SettingsArea.privacy.title, ask: .privacy) {
            if let view = settingsRead.value {
                let sources = DataSource.all(in: view, integrations: integrationsRead.value)
                map(view, sources)
                VStack(spacing: Metrics.Spacing.zero) { rows(view, sources) }.padding(.top, Metrics.Spacing.l)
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
            openSources: { door.openSettings(.privacy(.sources)) },
            open: { door.openSettings(.privacy($0.kind == .developer ? .diagnostics : .sharedWith($0.id))) })
        if !shared.unknown.isEmpty {
            SettingsAside(text: "Unknown right now: \(shared.unknown.formatted(.list(type: .and))).")
        }
    }

    @ViewBuilder private func rows(_ view: SettingsView, _ sources: [DataSource]?) -> some View {
        let on = sources?.count(where: \.isOn)
        row("Data sources", on.map { $0 == 1 ? "1 source on" : "\($0) sources on" } ?? "Unknown", .sources)
        row("About you", "Profile, language, people", .aboutYou)
        let apps = ConnectedAppsPage.grouped(view.pairedApps).count
        row(
            "Connected apps", apps == 0 ? "None" : apps == 1 ? "1 app can reach Life" : "\(apps) apps can reach Life",
            .connectedApps)
        SettingsRowButton(title: "Privacy policy", detail: "What Life keeps and shares", id: AID.privacyPolicy) {
            if let policy = Self.policy { openURL(policy) }
        }
        SettingsRowButton(
            title: "More", detail: "Read receipts, logins, diagnostics",
            id: AID.settingsMore(SettingsArea.privacy.rawValue)
        ) { door.openSettings(.more(.privacy)) }
    }

    private func row(_ title: String, _ detail: String, _ part: PrivacyPart) -> some View {
        SettingsRowButton(title: title, detail: detail, id: AID.settingsSection("privacy.\(part)")) {
            door.openSettings(.privacy(part))
        }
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
        case .connectedApps: ConnectedAppsPage()
        case .receipts: ReadReceiptsPage()
        case .diagnostics: UsageAndDiagnosticsPage()
        case .sharedWith(let id): SharedWithPage(id: id)
        }
    }
}

/// More's own rows in Privacy.
struct PrivacyMoreRows: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        Group {
            SettingsRowButton(
                title: "Read receipts and typing", detail: receipts, id: AID.settingsSection("privacy.receipts")
            ) { door.openSettings(.privacy(.receipts)) }
            let logins = life.savedLogins.list().count + (life.macPassword.isKeptAny ? 1 : 0)
            SettingsRowButton(
                title: "Saved logins", detail: logins == 0 ? "None" : logins == 1 ? "1 login" : "\(logins) logins",
                id: AID.vault
            ) { door.openSettings(.vault) }
            SettingsRowButton(
                title: "Usage and diagnostics", detail: reports, id: AID.settingsSection("privacy.diagnostics")
            ) { door.openSettings(.privacy(.diagnostics)) }
            SettingsRowButton(title: "Other services", detail: "Connection, updates, downloads") {
                door.open(.privacySheet(.otherServices))
            }
        }
        .task { await messaging.list.refresh() }
    }

    private var receipts: String {
        let list = messaging.list
        guard let networks = list.read.value?.networkReach else { return "Unknown" }
        let on = networks.filter { network in
            ChatSignal.allCases.contains { network.takes[$0] && list.isOn($0, in: network) }
        }
        return on.isEmpty ? "Off" : on.count == 1 ? "On in \(on[0].label)" : "On in \(on.count) apps"
    }

    private var reports: String {
        let known = DataRecipient.reportKeys.compactMap { settings.value?.setting($0) }
            .filter { !$0.isUnavailable }
        guard known.count == DataRecipient.reportKeys.count else { return "Unknown" }
        let on = known.count { $0.value.isOn }
        return on == 0 ? "Off" : on == known.count ? "On" : "\(on) of \(known.count) on"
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
