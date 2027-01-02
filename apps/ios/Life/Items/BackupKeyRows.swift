import LifeActions
import LifeNavigation
import LifeUI
import MacLink
import SwiftUI

/// "Show backup key", for each backup this person's Keychain holds the key of: nothing when it holds none. It asks who
/// holds the phone first, and needs no computer.
struct BackupKeyRows: View {
    @State private var kept: [BackupKeys.Kept] = []
    @State private var shown: (id: String, key: String)?
    /// The one he tapped and iPhone didn't open: cancelled, or a phone with no passcode.
    @State private var refused: (id: String, why: String)?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        if PhoneServices.canKeepBackupKey {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(kept) { backup in
                    if let shown, shown.id == backup.id {
                        HStack(spacing: Metrics.Spacing.s) {
                            Text(shown.key).font(.line).fontDesign(.monospaced).foregroundStyle(Palette.fg)
                                .fixedSize(horizontal: false, vertical: true)
                                .privacySensitive()
                            Spacer(minLength: 0)
                            CopyButton(text: shown.key, label: "Copy backup key")
                        }
                        .padding(Metrics.Spacing.l)
                        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
                        .transition(Motion.fade)
                    } else {
                        SettingsRowButton(title: "Show backup key", detail: detail(backup)) { show(backup) }
                    }
                }
            }
            .task { kept = BackupKeys().list() }
            // Away from the app, or under the app switcher: asked again, never left showing.
            .onChange(of: scenePhase) { _, phase in if phase != .active { shown = nil } }
        }
    }

    private func detail(_ backup: BackupKeys.Kept) -> String {
        if let refused, refused.id == backup.id { return refused.why }
        return [backup.place, backup.keptAt?.formatted(date: .abbreviated, time: .omitted)].compactMap(\.self)
            .joined(separator: ", ")
    }

    private func show(_ backup: BackupKeys.Kept) {
        Task {
            guard await LifeStore.authenticateDeviceOwner(reason: "Show your backup key") else {
                refused = (
                    backup.id, "Needs \(PhoneBiometry.current.name) or this \(DestinationCopy.device)’s passcode"
                )
                return
            }
            guard let key = BackupKeys().read(backup.id) else {
                refused = (backup.id, "This \(DestinationCopy.device) couldn’t read this key. Try again.")
                return
            }
            Motion.animate(Motion.standard) { (shown, refused) = ((backup.id, key), nil) }
        }
    }
}
