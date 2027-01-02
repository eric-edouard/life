import LifeActions
import LifeNavigation
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// "Show backup key", for each backup this person's Keychain holds the key of: nothing when it holds none. It asks who
/// holds the phone first, and needs no computer.
struct BackupKeyRows: View {
    var refresh = 0
    @State private var reveal = BackupKeyReveal(kept: PhoneServices.canKeepBackupKey ? BackupKeys().list() : [])
    @Environment(\.scenePhase) private var scenePhase
    @Environment(LifeReachability.self) private var reachability: LifeReachability?

    var body: some View {
        if PhoneServices.canKeepBackupKey {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(reveal.kept) { backup in
                    if let shown = reveal.shown, shown.id == backup.id {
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
            .onAppear {
                reveal.sync(
                    pairing: reachability?.pairedLife, isActive: scenePhase == .active,
                    canKeep: PhoneServices.canKeepBackupKey
                ) { BackupKeys().list() }
            }
            .onChange(of: refresh) { _, _ in
                reveal.reload(canKeep: PhoneServices.canKeepBackupKey) { BackupKeys().list() }
            }
            // Away from the app, or under the app switcher: asked again, never left showing.
            .onChange(of: scenePhase) { _, phase in reveal.setActive(phase == .active) }
            // Another pairing (or none): never leave a key revealed or accept a check started for the last one.
            .onChange(of: reachability?.pairedLife) { _, pairing in reveal.setPairing(pairing) }
            .onDisappear { reveal.reset() }
        }
    }

    private func detail(_ backup: BackupKeys.Kept) -> String {
        if let refused = reveal.refused, refused.id == backup.id { return refused.why }
        return [backup.place, backup.keptAt?.formatted(date: .abbreviated, time: .omitted)].compactMap(\.self)
            .joined(separator: ", ")
    }

    private func show(_ backup: BackupKeys.Kept) {
        reveal.show(
            backup,
            pairing: reachability?.pairedLife,
            isActive: scenePhase == .active,
            canKeep: PhoneServices.canKeepBackupKey,
            biometryName: PhoneBiometry.current.name,
            deviceName: DestinationCopy.device,
            authenticate: { await LifeStore.authenticateDeviceOwner(reason: $0) },
            readKey: { BackupKeys().read($0) },
            animate: { Motion.animate(Motion.standard, $0) }
        )
    }
}
