import CaptureTypes
import LifeWire
import Incidents
import LifeUI
import PendantProtocol
import SwiftUI

/// The pendant pairing in the thread: its disc, its name and how it is going, live.
struct PendantPairingBox: View {
    let name: String
    let pairing: PendantPairing
    /// The pendant's battery, once it gave one.
    let battery: Int?
    /// iOS shows its Bluetooth pairing request and waits for his Pair.
    var waitsForApproval = false
    var checkingBluetooth = false
    /// The model he picked (nil: no hint): what its light should show while looking, choosing and
    /// waiting (`PendantLight`).
    var kind: DeviceKind?
    /// Several heard: his pick, and a scan again.
    var choose: (DiscoveredPendant) -> Void = { _ in }
    var rescan: () -> Void = {}
    /// Found one that may be a neighbour's: let go of it and look for another.
    var notThisOne: (() -> Void)?
    private static let disc: CGFloat = 56

    private var isPaired: Bool { pairing == .paired }
    private var isChoosing: Bool { if case .choosing = pairing { true } else { false } }

    var body: some View {
        // A list of pendants to choose from is tall: the disc stays by the name.
        HStack(alignment: isChoosing ? .top : .center, spacing: Metrics.Spacing.l) {
            // The disc lights when the pendant answers, and breathes while it is held.
            ZStack {
                Circle().fill(Palette.glass)
                StateDot(color: Palette.fg, isLit: isPaired)
            }
            .frame(width: Self.disc, height: Self.disc)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(name).font(.rowTitle)
                line
                if !checkingBluetooth, let moment = PendantLight.Moment(pairing) {
                    LightHint(moment: moment, kind: kind)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(Metrics.Spacing.l)
        .card(Palette.tile)
    }

    @ViewBuilder private var line: some View {
        switch pairing {
        case .looking, .pairing:
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small)
                Text(
                    pairing == .looking
                        ? (checkingBluetooth ? "Checking Bluetooth…" : GlanceCopy.looking)
                        : waitsForApproval ? "Found one. Tap Pair on the Bluetooth request." : "Found one, pairing…")
            }
            .font(.line).foregroundStyle(Palette.muted)
            if pairing == .pairing, let notThisOne {
                QuietChip(title: "Not this one", action: notThisOne)
                    .accessibilityIdentifier("pendant.notThisOne")
            }
        case .choosing(let heard):
            PendantChoices(heard: heard, choose: choose, rescan: rescan)
        case .paired:
            HStack(spacing: Metrics.Spacing.xs) {
                Text(PhoneCopy.paired).foregroundStyle(Palette.ok)
                if let battery { Text("· battery \(battery)%") }
            }
            .font(.line).foregroundStyle(Palette.muted)
        case .failed(let reason):
            Text(reason).font(.line).foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
