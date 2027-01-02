import LifeActions
import LifeNavigation
import LifeUI
import MacLink
import SwiftUI

/// "Show backup key", for each backup this person's Keychain holds the key of: nothing when it holds none. It asks who
/// holds the phone first, and needs no computer.
struct BackupKeyRows: View {
    var refresh = 0
    @State private var kept: [BackupKeys.Kept] = []
    @State private var reveal = BackupKeyReveal(canKeep: PhoneServices.canKeepBackupKey)
    @Environment(LifeReachability.self) private var reachability: LifeReachability?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        if PhoneServices.canKeepBackupKey {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(kept) { backup in
                    if scenePhase == .active, let shown = reveal.shown, shown.id == backup.id {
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
            .task(id: refresh) {
                kept = BackupKeys().list()
                if let shown = reveal.shown, !kept.contains(where: { $0.id == shown.id }) { reveal.reset() }
            }
            .onChange(of: scenePhase, initial: true) { _, phase in
                if phase == .active {
                    reveal.resume(pairing: reachability?.pairedLife, read: BackupKeys().read)
                } else {
                    reveal.pause(background: phase != .inactive)
                }
            }
            .onChange(of: reachability?.pairedLife) { _, _ in reveal.reset() }
            .onDisappear { reveal.reset() }
        }
    }

    private func detail(_ backup: BackupKeys.Kept) -> String {
        if let failure = reveal.failure, failure.id == backup.id {
            switch failure.reason {
            case .refused: return "Needs \(PhoneBiometry.current.name) or this \(DestinationCopy.device)’s passcode"
            case .unreadable: return "This \(DestinationCopy.device) couldn’t read this key. Try again."
            }
        }
        return [backup.place, backup.keptAt?.formatted(date: .abbreviated, time: .omitted)].compactMap(\.self)
            .joined(separator: ", ")
    }

    private func show(_ backup: BackupKeys.Kept) {
        guard let token = reveal.begin(backup.id, pairing: reachability?.pairedLife) else { return }
        Task {
            let passed = await LifeStore.authenticateDeviceOwner(reason: "Show your backup key")
            Motion.animate(Motion.standard) {
                reveal.finish(token, passed: passed, pairing: reachability?.pairedLife, read: BackupKeys().read)
            }
        }
    }
}
