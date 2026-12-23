import LifeUI
import MacLink
import SwiftUI

/// "Show backup key", for each backup this person's Keychain holds the key of: nothing when it holds none. It asks who
/// holds the phone first, and needs no computer.
struct BackupKeyRows: View {
    @State private var kept: [BackupKeys.Kept] = []
    @State private var shown: (id: String, key: String)?
    /// The one he tapped and iPhone didn't open: cancelled, or a phone with no passcode.
    @State private var refused: String?

    var body: some View {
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
    }

    private func detail(_ backup: BackupKeys.Kept) -> String {
        if refused == backup.id { return "Needs Face ID or this iPhone’s passcode" }
        return [backup.place, backup.keptAt?.formatted(date: .abbreviated, time: .omitted)].compactMap(\.self)
            .joined(separator: ", ")
    }

    private func show(_ backup: BackupKeys.Kept) {
        Task {
            guard await LifeStore.authenticateDeviceOwner(reason: "Show your backup key"),
                let key = BackupKeys().read(backup.id)
            else {
                refused = backup.id
                return
            }
            Motion.animate(Motion.standard) { shown = (backup.id, key) }
        }
    }
}
