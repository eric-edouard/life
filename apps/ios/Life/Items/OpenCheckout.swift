import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// A checkout card's one way to its page. With its own address (`browserCheckoutURL`) it opens in his own browser, at
/// full speed and with his saved cards; else, or when he asks, it is the page on his computer (`BrowserTurnPage`).
/// Neither answers the card.
struct OpenCheckout: View {
    let requestForOwner: RequestForOwner
    let site: String
    let isOutOfReach: Bool
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        let url = requestForOwner.browserCheckoutURL
        VStack(spacing: Metrics.Spacing.xs) {
            Button {
                if let url { open(url) } else { openOnComputer() }
            } label: {
                Text("Open checkout").frame(maxWidth: .infinity)
            }
            .buttonStyle(.pill(.filled, size: .large))
            // His own browser needs nothing of his computer.
            .disabled(url == nil && isOutOfReach)
            .accessibilityIdentifier(AID.browserTurnOpen(requestForOwner.ref))
            if url != nil {
                Button(action: openOnComputer) {
                    Text("Open on computer instead").font(.line).foregroundStyle(Palette.muted)
                        .frame(minHeight: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(isOutOfReach)
                .accessibilityIdentifier(AID.browserTurnOnComputer(requestForOwner.ref))
            }
        }
    }

    private func open(_ url: URL) {
        if PhoneServices.opensCheckoutOverCard {
            door?.open(.computer(.checkoutPage(url)), zoom: .system)
        } else {
            Task { if await !UIApplication.shared.open(url) { openOnComputer() } }
        }
    }

    private func openOnComputer() {
        door?.open(
            .computer(.browserTurn(BrowserTurnPresentation(card: requestForOwner, site: site))), zoom: .system)
    }
}
