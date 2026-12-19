import LifeWire
import Incidents
import LifeUI
import SwiftUI

struct PendantPairingBox: View {
    let name: String
    let pairing: PendantPairing
    /// The pendant's battery, once it gave one.
    let battery: Int?
    /// iOS shows its Bluetooth pairing request and waits for his Pair.
    var waitsForApproval = false
    private static let disc: CGFloat = 56

    private var isPaired: Bool { pairing == .paired }

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            // The disc lights when the pendant answers, and breathes while it is held.
            ZStack {
                Circle().fill(Palette.glass)
                StateDot(color: Palette.fg, isLit: isPaired)
            }
            .frame(width: Self.disc, height: Self.disc)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(name).font(.rowTitle)
                line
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
                        ? GlanceCopy.looking
                        : waitsForApproval ? "Found it. Tap Pair on the Bluetooth request." : "Found it, pairing…")
            }
            .font(.line).foregroundStyle(Palette.muted)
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
