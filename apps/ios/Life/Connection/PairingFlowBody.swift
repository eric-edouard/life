import LifeUI
import SwiftUI

/// The confirmation, progress and failure projection shared by setup and the pairing card.
struct PairingFlowBody: View {
    let offer: PairOffer
    var isOnboarding = false
    var addresses = ""
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync

    @ViewBuilder var body: some View {
        if offer.phase == .confirming {
            if isOnboarding {
                OnboardingNoteCard(
                    icon: .shield, title: addresses,
                    message: GlanceCopy.endToEndEncryptedNyourMemoryIsKeptOnYourComputer)
            }
            if let replaced = offer.replaced(life: life, sync: sync) {
                Text(replaced).font(.line).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(isOnboarding ? .center : .leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            ForEach(offer.connections) { connection in
                if offer.connections.count > 1 { Caps(connection.name) }
                CheckLines(lines: offer.checkLines(for: connection), passedMark: isOnboarding ? .done : .ok)
            }
            if offer.phase == .done {
                ForEach(offer.connections) { connection in
                    if let reason = offer.runs[connection]?.reason {
                        let hadPairing = connection == .life ? life.isPaired : sync.isPaired
                        Text(
                            reason
                                + (offer.runs[connection]?.isKept == false && hadPairing
                                    ? " Your old pairing still works." : "")
                        )
                        .font(.line).foregroundStyle(isOnboarding ? Palette.flag : Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }
}
