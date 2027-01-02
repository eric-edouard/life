import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Everything paired with Life, one row per app however often it was paired.
struct ConnectedAppsPage: View {
    @State private var zoomScope = UUID()
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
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
        let apps = settings.value.map { Self.grouped($0.pairedApps) }
        SettingsPageScaffold(
            title: "Connected apps", question: apps?.isEmpty == true ? nil : "What can reach Life?", ask: .security
        ) {
            if let apps {
                if apps.isEmpty {
                    ConnectAppFlow { /* connected, the list takes its place */  }
                } else {
                    ForEach(apps, id: \.name) { app in
                        SettingsRowButton(
                            title: app.name,
                            detail: AppUse.words(
                                app.pairings, ownClient: reachability.pairedClientID, now: reachability.now()),
                            tile: ProductTile(product: KnownProduct(appName: app.name), name: app.name),
                            id: AID.connectedApp(app.name),
                            zooming: {
                                door.open(.settings(.privacySheet(.app(app.name))), zoom: .from($0))
                            })
                    }
                    let connectSource = zoomID(zoomScope, "connectApp")
                    Button("Connect an app") {
                        door.open(.settings(.privacySheet(.connectApp)), zoom: .from(connectSource))
                    }
                    .buttonStyle(.pill(.quiet)).padding(.top, Metrics.Spacing.l)
                    .pageZoomSource(connectSource)
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { await settingsActions.refreshSettings() }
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
                        : "Can read your memory, change things and act for you. What it reads also goes to the company that runs it."
            )
            .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            ForEach(pairings) { app in
                let title = AppUse.pairingTitle(app, in: pairings, ownClient: life.pairedClientID)
                HStack(spacing: Metrics.Spacing.m) {
                    SettingsRowWords(
                        title: title,
                        detail: AppUse.words([app], ownClient: life.pairedClientID, now: life.now()), isFlagged: false
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                    GlassKey(title: "Revoke", isDisabled: revoking != nil || life.isOutOfReach) { confirm(app) }
                        .accessibilityLabel(pairings.count == 1 ? "Revoke \(name)" : "Revoke \(name), \(title)")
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
        let prompt = AppUse.revokePrompt(isThisPhone: app.client == life.pairedClientID, isPhone: app.isPhone)
        door.open(
            .confirm(
                .init(
                    title: prompt.title,
                    message: prompt.message,
                    action: "Revoke", isDestructive: true
                ) {
                    (revoking, failure) = (app.client, nil)
                    Task {
                        failure = await life.revokePairedApp(app.client)
                        revoking = nil
                    }
                }), zoom: .system)
    }
}

#if DEBUG
    #Preview("Connected apps") { PrivacyPreview { ConnectedAppsPage() } }
    #Preview("Connected apps, long") { PrivacyPreview(.long) { ConnectedAppsPage() } }
    #Preview("Connected apps, none") { PrivacyPreview(.empty) { ConnectedAppsPage() } }
    #Preview("Connected apps, unknown") { PrivacyPreview(.unknown) { ConnectedAppsPage() } }
    #Preview("One connected app") { PrivacyPreview { ConnectedAppSheet(name: "Life for iPhone") { /* made up */  } } }
#endif
