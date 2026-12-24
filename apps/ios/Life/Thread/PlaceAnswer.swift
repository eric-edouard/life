import LifeUI
import LifeWire
import SwiftUI

/// A place in an answer or request: its tile with a chip for each maps app on the phone (plus an explicit HTTPS Bolt
/// link when a request need supplies one), the same in its menu beside Copy address.
struct PlaceAnswer: View {
    private struct Open: Identifiable {
        var id: String { name }
        let name: String
        /// The app's mark in the asset catalogue, if any.
        let mark: String?
        let run: () -> Void
    }

    let place: LifeBlock.Place
    var googleMapsURL: URL? = nil
    var appleMapsURL: URL? = nil
    var boltURL: URL? = nil
    @Environment(\.openURL) private var openURL
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled

    private func url(for app: MapsApp) -> URL? {
        switch app {
        case .apple: appleMapsURL ?? app.url(for: place)
        case .google: googleMapsURL ?? app.url(for: place)
        }
    }

    var body: some View {
        let mapOpens = MapsApp.offered {
            $0.probe.map { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) } ?? false
        }
        .compactMap { app in
            url(for: app).map { url in
                Open(name: app.name, mark: app == .apple ? "link.applemaps" : "link.googlemaps") {
                    openURL(url)
                }
            }
        }
        let boltOpen =
            boltURL.map { url in
                [Open(name: "Bolt", mark: nil) { openURL(url) }]
            } ?? []
        let opens = mapOpens + boltOpen
        let copiedLines = [place.name, place.address].filter { !$0.isEmpty }
        PlaceBlock(name: place.name, address: place.address) {
            FlowLayout(spacing: Metrics.Spacing.s) {
                ForEach(opens) { open in QuietChip(open.name, mark: open.mark, action: open.run) }
            }
        }
        .contextMenu {
            ForEach(opens) { open in Button("Open in \(open.name)", action: open.run) }
            copy(copiedLines, title: PhoneCopy.copyAddress)
        }
    }
}
