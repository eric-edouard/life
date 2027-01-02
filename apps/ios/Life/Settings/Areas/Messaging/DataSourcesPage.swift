import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

extension DataSource {
    /// Life sent its settings and could not read this one.
    static let unknown = "Life couldn’t say what it reads."
}

/// What Life reads now, each source a tile that opens its sheet.
struct DataSourcesPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead
    @Environment(OutsideThreadDoor.self) private var door
    @State private var google: GoogleAccounts?

    var body: some View {
        SettingsPageScaffold(title: "Data sources", question: "What can Life read?", ask: .privacy) {
            if let view = settingsRead.value {
                if let sources = DataSource.all(in: view, integrations: integrationsRead.value) {
                    let used = sources.filter(\.isInUse)
                    if used.isEmpty {
                        Text("Life reads nothing yet.").font(.titleLight).foregroundStyle(Palette.muted)
                    }
                    SourceGrid(sources: used)
                    googleRow
                    let others = sources.count - used.count
                    if others > 0 {
                        SettingsRowButton(
                            title: "Other sources", detail: others == 1 ? "1 you can add" : "\(others) you can add",
                            id: AID.settingsSection("privacy.otherSources"),
                            zooming: { door.openSettings(.privacy(.otherSources), zoom: .from($0)) }
                        )
                    }
                } else {
                    Text(DataSource.unknown).font(.titleLight).foregroundStyle(Palette.flag)
                }
                SettingGroups(groups: SettingsMap.groups(of: .sources, in: view.settings))
            } else {
                ReadWait(state: settingsRead[""])
            }
        }
        .task {
            async let settings: Void = life.refreshSettings()
            async let integrations: Void = life.refreshIntegrations()
            _ = await (settings, integrations)
        }
        .task(id: door.isSettingsUncovered) {
            guard door.isSettingsUncovered else { return }
            // Unread, the row says nothing: its page says why.
            do { google = try await life.readGoogleAccounts() } catch { google = nil }
        }
    }

    private var googleRow: some View {
        SettingsRowButton(
            title: "Google accounts", detail: google?.summary,
            isFlagged: google?.accounts.contains(where: \.needsSignIn) == true,
            id: AID.settingsSection("privacy.googleAccounts"),
            zooming: { door.openSettings(.privacy(.googleAccounts), zoom: .from($0)) }
        )
    }
}

/// What Life could read and doesn't.
struct OtherSourcesPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead

    var body: some View {
        SettingsPageScaffold(title: "Other sources", question: "What else can Life read?", ask: .privacy) {
            if let all = DataSource.all(in: settings.value, integrations: integrationsRead.value) {
                let others = all.filter { !$0.isInUse }
                if others.isEmpty {
                    Text("Life already reads everything it can.").font(.titleLight).foregroundStyle(Palette.muted)
                }
                SourceGrid(sources: others, saysOff: false)
            } else {
                ReadWait(state: settings[""], missing: DataSource.unknown)
            }
        }
        .task { await life.refreshIntegrations() }
    }
}

/// Sources as tiles: icon, name and, when it isn't simply read, the word that says so.
private struct SourceGrid: View {
    @State private var zoomScope = UUID()
    let sources: [DataSource]
    /// False where every one is off, so none says it.
    var saysOff = true
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        LazyVGrid(
            columns: [
                GridItem(
                    .adaptive(
                        minimum: size.isAccessibilitySize ? Metrics.Settings.laptop : Metrics.Settings.sourceTile),
                    alignment: .top)
            ],
            spacing: Metrics.Spacing.l + Metrics.Spacing.xs
        ) {
            ForEach(sources) { source in
                let origin = zoomID(zoomScope, "source.\(source.id)")
                Button {
                    door.open(.settings(.privacySheet(.source(source.id))), zoom: .of(origin))
                } label: {
                    VStack(spacing: Metrics.Spacing.optical) {
                        SourceIcon(source: source).padding(.bottom, Metrics.Spacing.compact)
                        Text(source.name).font(.lineStrong).foregroundStyle(Palette.fg)
                        if let word = source.word, saysOff || source.problem != nil {
                            Text(word).font(.line)
                                .foregroundStyle(source.problem == nil ? Palette.muted : Palette.flag)
                        }
                    }
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .contentShape(.rect)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
                .pageZoomSource(origin)
                .accessibilityElement(children: .combine)
                // The closed eye, when the word under the name says something more pressing.
                .accessibilityValue(source.isOn && source.isHidden && source.problem != nil ? "Hidden" : "")
                .accessibilityIdentifier("data.source.\(source.id)")
            }
        }
        .padding(.bottom, Metrics.Spacing.l)
    }
}

#if DEBUG
    #Preview("Data sources") { PrivacyPreview { DataSourcesPage() } }
    #Preview("Data sources, long") { PrivacyPreview(.long) { DataSourcesPage() } }
    #Preview("Data sources, none") { PrivacyPreview(.empty) { DataSourcesPage() } }
    #Preview("Data sources, unknown") { PrivacyPreview(.unknown) { DataSourcesPage() } }
    #Preview("Other sources") { PrivacyPreview { OtherSourcesPage() } }
#endif
