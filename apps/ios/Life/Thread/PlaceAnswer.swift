import LifeUI
import LifeWire
import SwiftUI

/// A place in an answer: its tile with a chip for each maps app on the phone, the same in its menu beside Copy address.
struct PlaceAnswer: View {
    private struct Open: Identifiable {
        var id: String { name }
        let name: String
        /// The app's mark in the asset catalogue.
        let mark: String
        let run: () -> Void
    }

    let place: LifeBlock.Place
    @Environment(\.openURL) private var openURL
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled

    var body: some View {
        let opens = MapsApp.offered {
            $0.probe.map { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) } ?? false
        }
        .compactMap { app in
            app.url(for: place).map { url in
                Open(name: app.name, mark: app == .apple ? "link.applemaps" : "link.googlemaps") {
                    openURL(url)
                }
            }
        }
        PlaceBlock(name: place.name, address: place.address) {
            FlowLayout(spacing: Metrics.Spacing.s) {
                ForEach(opens) { open in QuietChip(open.name, mark: open.mark, action: open.run) }
            }
        }
        .contextMenu {
            ForEach(opens) { open in Button("Open in \(open.name)", action: open.run) }
            copy([place.name, place.address], title: PhoneCopy.copyAddress)
        }
    }
}
