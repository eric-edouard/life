import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Everything paired with Life, one row per app however often it was paired.
struct ConnectedAppsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    /// Pairings of one name together, in Life's order.
    static func grouped(_ apps: [PairedApp]) -> [(name: String, pairings: [PairedApp])] {
        apps.reduce(into: []) { groups, app in
            if let same = groups.firstIndex(where: { $0.name == app.name }) {
                groups[same].pairings.append(app)
            } else {
                groups.append((app.name, [app]))
            }
        }
    }

    var body: some View {
        SettingsPageScaffold(title: "Connected apps", question: "What can reach Life?", ask: .privacy) {
            if let view = settings.value {
                let apps = Self.grouped(view.pairedApps)
                if apps.isEmpty {
                    Text("Nothing is connected.").font(.titleLight).foregroundStyle(Palette.muted)
                }
                ForEach(apps, id: \.name) { app in
                    SettingsRowButton(
                        title: app.name, detail: detail(app.pairings),
                        tile: ProductTile(product: KnownProduct(appName: app.name), name: app.name),
                        id: AID.connectedApp(app.name)
                    ) {
                        door.open(.privacySheet(.app(app.name)))
                    }
                }
                Button("Connect an app") { door.open(.privacySheet(.connectApp)) }
                    .buttonStyle(.pill(.quiet)).padding(.top, Metrics.Spacing.l)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { await life.refreshSettings() }
    }

    private func detail(_ pairings: [PairedApp]) -> String {
        let kind =
            pairings.contains(where: \.isPhone) ? "Phone" : pairings.contains { $0.agent != nil } ? "Agent" : "App"
        return pairings.count == 1 ? kind : "\(kind), paired \(pairings.count) times"
    }
}

/// One connected app: what it can reach, and each pairing's Revoke.
struct ConnectedAppSheet: View {
    let name: String
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var revoking: String?
    @State private var failure: String?

    var body: some View {
        let pairings = settings.value?.pairedApps.filter { $0.name == name } ?? []
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text(
                pairings.isEmpty
                    ? "No longer connected."
                    : pairings.contains(where: \.isPhone)
                        ? "Can use everything in Life."
                        : "Can read your memory. What it reads also goes to the company that runs it."
            )
            .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            ForEach(Array(pairings.enumerated()), id: \.element.id) { index, app in
                HStack(spacing: Metrics.Spacing.m) {
                    Text(pairings.count == 1 ? "Connected" : "Pairing \(index + 1)").font(.rowTitle)
                        .foregroundStyle(Palette.fg).frame(maxWidth: .infinity, alignment: .leading)
                    GlassKey(title: "Revoke", isDisabled: revoking != nil || life.isOutOfReach) { confirm(app) }
                        .accessibilityLabel(
                            pairings.count == 1 ? "Revoke \(name)" : "Revoke \(name), pairing \(index + 1)"
                        )
                        .accessibilityIdentifier(AID.pairedAppRevoke(app.client))
                }
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
            if !pairings.isEmpty {
                Text("To connect it again, you need a new code.").font(.line).foregroundStyle(Palette.muted)
            }
        }
        .sheetScroll { SheetHeader(title: name, close: close) }
        .fittedSheet()
    }

    private func confirm(_ app: PairedApp) {
        door.open(
            .confirm(
                .init(
                    title: "Revoke this app?",
                    message: "It loses access right away. Pairing it again takes a new code on your computer.",
                    action: "Revoke", isDestructive: true
                ) {
                    (revoking, failure) = (app.client, nil)
                    Task {
                        failure = await life.revokePairedApp(app.client)
                        revoking = nil
                    }
                }))
    }
}

/// Where another app adds Life, and its one-use code.
struct ConnectAppSheet: View {
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let view = settings.value {
                // It brings its own gutter.
                ConnectorAddress(address: view.connectorAddress).padding(.horizontal, -Metrics.gutter)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .sheetScroll { SheetHeader(title: "Connect an app", close: close) }
        .fittedSheet()
    }
}

#if DEBUG
    #Preview("Connected apps") { PrivacyPreview { ConnectedAppsPage() } }
    #Preview("Connected apps, long") { PrivacyPreview(.long) { ConnectedAppsPage() } }
    #Preview("Connected apps, none") { PrivacyPreview(.empty) { ConnectedAppsPage() } }
    #Preview("Connected apps, unknown") { PrivacyPreview(.unknown) { ConnectedAppsPage() } }
    #Preview("One connected app") { PrivacyPreview { ConnectedAppSheet(name: "Life for iPhone") { /* made up */  } } }
    #Preview("Connect an app") { PrivacyPreview { ConnectAppSheet { /* made up */  } } }
#endif
