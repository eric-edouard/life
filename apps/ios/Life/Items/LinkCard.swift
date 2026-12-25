import LifeWire
import SwiftUI
import LifeUI

/// A link looks like where it goes (owner, 26 Nov 2026: link B v2): the site's mark in its colour, its plain name, the
/// key fact large and what is there under it, so he knows where the tap lands before he taps. A site Life does not know
/// shows its host under its initial, no brand. The key fact is the server's to send (it sends none yet); without it the
/// card is the name and its line. A chat's link preview (§10.4) adds only what the network sent: its image over the
/// card, its title, and its description as the line.
struct LinkCard: View {
    let url: URL
    /// What is there ("Rue des Lilas 14"), or a preview's description.
    var line: String?
    /// The one fact he came for ("Thu 9:30"); nil until the server sends it.
    var keyFact: String?
    /// A preview's title, as the network sent it.
    var title: String?
    /// A preview's image bytes, as the network sent them.
    var image: Data?
    var picture: UIImage?
    /// The link has a picture still loading: its room is held at its final height, so the card never grows.
    var hasPicture = false
    @State private var loadedPicture: UIImage?

    /// One row of the table: the hosts it answers to, its name, and its mark's colours and letter.
    private struct Kind {
        let hosts: [String]
        let name: String
        let background: UInt32
        let foreground: UInt32
        let letter: String
        /// The drawn mark in LinkMarks.xcassets or Marks.xcassets; none: the letter on its colour.
        var mark: String?
        /// True when `mark` is a template asset tinted with `foreground` over `background`.
        var isTemplateMark = false
    }

    private static let kinds: [Kind] = [
        Kind(
            hosts: ["maps.app.goo.gl", "maps.google.com", "maps.google.fr", "google.com/maps", "goo.gl/maps"],
            name: "Google Maps",
            background: 0x34A853, foreground: 0xFFFFFF, letter: "G", mark: "link.googlemaps"),
        Kind(
            hosts: ["maps.apple.com"], name: "Apple Maps", background: 0xFFFFFF, foreground: 0x0A84FF, letter: "A",
            mark: "link.applemaps"),
        Kind(
            hosts: ["doctolib.fr", "doctolib.de", "doctolib.it", "doctolib.com"], name: "Doctolib",
            background: 0x107ACA, foreground: 0xFFFFFF, letter: "d"),
        Kind(hosts: ["calendly.com"], name: "Calendly", background: 0x006BFF, foreground: 0xFFFFFF, letter: "C"),
        Kind(hosts: ["planity.com"], name: "Planity", background: 0x000000, foreground: 0xFFFFFF, letter: "P"),
        Kind(
            hosts: ["paypal.com", "paypal.me"], name: "PayPal", background: 0x003087, foreground: 0xFFFFFF, letter: "P"),
        Kind(
            hosts: ["lydia-app.com", "lydia.me"], name: "Lydia", background: 0x0080FF, foreground: 0xFFFFFF, letter: "L"
        ),
        // A bank app by its own scheme (`BankApp`).
        Kind(hosts: ["kplus"], name: "K PLUS", background: 0x00A950, foreground: 0xFFFFFF, letter: "K"),
        Kind(
            hosts: ["revolut.com", "revolut.me", "revolut"], name: "Revolut", background: 0xFFFFFF,
            foreground: 0x000000,
            letter: "R"),
        Kind(hosts: ["wise.com"], name: "Wise", background: 0x9FE870, foreground: 0x163300, letter: "W"),
        Kind(
            hosts: ["tmn.app.link", "truemoney.com"], name: "TrueMoney", background: 0xFF6A13, foreground: 0xFFFFFF,
            letter: "T"),
        Kind(
            hosts: ["dhl.com", "dhl.de", "dhl.fr"], name: "DHL", background: 0xFFCC00, foreground: 0xD40511,
            letter: "DHL"),
        Kind(hosts: ["fedex.com"], name: "FedEx", background: 0x4D148C, foreground: 0xFFFFFF, letter: "F"),
        Kind(
            hosts: ["meet.google.com"], name: "Google Meet", background: 0x00AC47, foreground: 0xFFFFFF, letter: "M",
            mark: "link.meet"),
        Kind(
            hosts: ["zoom.us"], name: "Zoom", background: 0x0B5CFF, foreground: 0xFFFFFF, letter: "Z", mark: "link.zoom"
        ),
        Kind(
            hosts: ["drive.google.com", "docs.google.com"], name: "Google Drive", background: 0xFFBA00,
            foreground: 0x0066DA, letter: "D", mark: "link.drive"),
        Kind(
            hosts: ["airbnb.com", "airbnb.fr"], name: "Airbnb", background: 0xFF385C, foreground: 0xFFFFFF, letter: "a"),
        Kind(hosts: ["booking.com"], name: "Booking.com", background: 0x003580, foreground: 0xFFFFFF, letter: "B"),
        Kind(
            hosts: ["instagram.com", "ig.me"], name: "Instagram", background: 0xD62976, foreground: 0xFFFFFF,
            letter: "I", mark: "link.instagram"),
        Kind(
            hosts: ["youtube.com", "youtu.be"], name: "YouTube", background: 0xFF0000, foreground: 0xFFFFFF,
            letter: "Y", mark: "link.youtube"),
        Kind(
            hosts: ["testflight.apple.com", "apps.apple.com"], name: "App Store", background: 0x0D84FF,
            foreground: 0xFFFFFF, letter: "A"),
        Kind(
            hosts: ["ride.bolt.eu", "bolt.eu"], name: "Bolt", background: 0x34D186, foreground: 0xFFFFFF, letter: "B"),
        Kind(hosts: ["grab.com"], name: "Grab", background: 0x00B14F, foreground: 0xFFFFFF, letter: "G"),
        Kind(
            hosts: ["github.com"], name: "GitHub", background: 0x24292F, foreground: 0xFFFFFF, letter: "G",
            mark: "product.github", isTemplateMark: true),
        Kind(hosts: ["t3.codes"], name: "T3 Code", background: 0x262930, foreground: 0xFFF8EA, letter: "T3"),
    ]

    /// Quiet inline open wording for bare external URLs (e.g. Matter History): "Open in T3 Code" or "Open example.org".
    static func openLabel(for url: URL) -> String {
        if let known = Self.kinds.first(where: {
            $0.hosts.contains { LinkHost.matches(url, entry: $0) || url.scheme?.lowercased() == $0 }
        }) {
            return "Open in \(known.name)"
        }
        let host = (url.host() ?? "").replacingOccurrences(of: "www.", with: "")
        return host.isEmpty ? "Open link" : "Open \(host)"
    }

    private var kind: Kind {
        if let known = Self.kinds.first(where: {
            $0.hosts.contains { LinkHost.matches(url, entry: $0) || url.scheme?.lowercased() == $0 }
        }) {
            return known
        }
        let host = (url.host() ?? "link").replacingOccurrences(of: "www.", with: "")
        return Kind(
            hosts: [], name: host, background: 0x2A2B31, foreground: 0xFFF8EA, letter: host.prefix(1).uppercased())
    }

    /// The site's mark in its colour: its drawing, or its letter on a rounded square (a host with no kind).
    @ViewBuilder private func mark(of kind: Kind) -> some View {
        if let mark = kind.mark, kind.isTemplateMark {
            Image(mark).resizable().scaledToFit()
                .padding(Metrics.Spacing.s)
                .foregroundStyle(Color(hex: kind.foreground))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(hex: kind.background), in: .rect(cornerRadius: Metrics.linkHostMarkRadius))
        } else if let mark = kind.mark {
            Image(mark).resizable().scaledToFit()
        } else {
            Text(kind.letter).font(.bodyBold).lineLimit(1).minimumScaleFactor(0.5).foregroundStyle(
                Color(hex: kind.foreground)
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color(hex: kind.background), in: .rect(cornerRadius: Metrics.linkHostMarkRadius))
        }
    }

    var body: some View {
        let kind = kind
        Link(destination: url) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                // Inset on the card's own surface, its corners following the card's.
                let picture = picture ?? loadedPicture
                if picture != nil || hasPicture || image != nil {
                    // One height whether it has loaded or not: the card never grows under his finger.
                    Palette.tint
                        .frame(maxWidth: .infinity).frame(height: Metrics.Chat.thumb * 0.6)
                        .overlay { if let picture { Image(uiImage: picture).resizable().scaledToFill() } }
                        .clipped()
                        .clipShape(.rect(cornerRadius: Metrics.Radius.block - Metrics.Spacing.xs))
                        .padding([.horizontal, .top], Metrics.Spacing.xs)
                        .accessibilityHidden(true)
                }
                HStack(spacing: Metrics.Spacing.m) {
                    // Its tile edge to edge on a quiet fill of the same shape, so a white mark (Apple Maps) still
                    // stands off a light card and no rim shows round it (the no-borders rule).
                    mark(of: kind).frame(width: Metrics.disc, height: Metrics.disc)
                        .background(Palette.tint, in: .rect(cornerRadius: Metrics.disc / 4))
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        Text(kind.name).font(.meta).foregroundStyle(Palette.muted)
                        Group {
                            if let title { Text(title).font(.rowTitle).lineLimit(2) }
                            if let keyFact { Text(keyFact).font(.header) }
                            if let line { Text(line).font(.line).lineLimit(3) }
                        }
                        .foregroundStyle(Palette.fg)
                    }
                    Spacer(minLength: 0)
                    Glyph(.open, size: 18).foregroundStyle(Palette.fg)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .accessibilityHidden(true)
                }
                .padding(Metrics.Spacing.m)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.paper)
            .clipShape(.rect(cornerRadius: Metrics.Radius.block))
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityLabel(spokenLabel(for: kind))
        .task(id: image) { if let image { loadedPicture = await ImageDecoding.image(image, maxPixels: 512) } }
    }

    private func spokenLabel(for kind: Kind) -> String {
        let details = [title, keyFact, line].compactMap(\.self).filter { !$0.isEmpty }
        let parts = details + [kind.name]
        return "Open \(parts.joined(separator: ", "))"
    }
}

private extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }
}
