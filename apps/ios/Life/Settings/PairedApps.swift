import LifeWire
import LifeUI
import SwiftUI

/// His paired apps, each revoked after "Are you sure?".
struct PairedApps: View {
    let apps: [PairedApp]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var revoking: String?
    @State private var failure: String?

    var body: some View {
        Part(title: "Paired apps", empty: apps.isEmpty ? "No other apps paired yet." : nil) {
            RowGroup {
                ForEach(apps) { app in
                    Row(title: app.name, detail: detail(app)) {
                        RowButton(title: "Revoke", isBusy: revoking == app.client) { confirm(app) }
                            .accessibilityIdentifier(AID.pairedAppRevoke(app.client))
                    }
                }
            }
        }
        .disabled(life.isOutOfReach)
        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
    }

    private func detail(_ app: PairedApp) -> String? {
        [app.isPhone ? "Phone" : nil, app.agent == nil ? nil : "Agent"].compactMap(\.self).joined(separator: " · ")
            .nilIfEmpty
    }

    private func confirm(_ app: PairedApp) {
        door?.open(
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
