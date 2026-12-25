import AppKit
import CoreImage
import SwiftUI

/// Life's look (`docs/brand.md`): its colours and type, copied from `assets/brand/tokens.css` under the token's own
/// name (`brand.test.ts` checks them). Dark only, as everything Life shows; a surface that still follows the Mac's
/// appearance gets both values here.
enum Brand {
    static let bg = Color(light: 0xf3f4f5, dark: 0x000000)
    static let fg = Color(light: 0x0d0e11, dark: 0xfff8ea)
    static let tile = Color(light: 0xe8e9eb, dark: 0x111214)
    static let paper = Color(light: 0xfbfbfa, dark: 0x131416)
    static let muted = Color(light: 0x57544f, dark: 0x8a867e)
    static let faint = Color(light: 0x6c6964, dark: 0x85817a)
    /// Something needs him: a deadline, a failure.
    static let flag = Color(light: 0xb3412b, dark: 0xf0896f)
    /// An agent, or a guess of Life's.
    static let ai = Color(light: 0x33468f, dark: 0x9aa8ec)
    /// It worked.
    static let ok = Color(light: 0x2c7a4b, dark: 0x78b88a)
    /// Someone's face, and the little pictures setup draws.
    static let faceRose = Color(light: 0xa3345e, dark: 0xee8fb1)
    static let faceAmber = Color(light: 0x8f5510, dark: 0xf2ad5b)
    static let faceSand = Color(light: 0x7a5a24, dark: 0xe3c48f)
    static let faceSage = Color(light: 0x3f6b35, dark: 0xa7cf96)
    static let faceSky = Color(light: 0x1f5f8b, dark: 0x86c5f0)
    /// Text on a filled button.
    static let on = Color(light: 0xf3f4f5, dark: 0x000000)

    /// Cream at a strength, over what it sits on: a quiet pill, a row under the pointer.
    static let tint = fg.opacity(0.1)
    /// A floating control over what is behind it.
    static let glass = fg.opacity(0.14)
    static let minimumAddressScale: CGFloat = 0.6
    static let keyTracking: CGFloat = 19 * 0.06
    static let iconRadiusRatio: CGFloat = 0.22
    static let iconLetterRatio: CGFloat = 0.5

    /// A light page inside Life's dark window (the invite's mail): the light theme's own tokens.
    enum Light {
        static let fg = Color(nsColor: colour(0x0d0e11))
    }

    /// A small control.
    static let control: CGFloat = 12
    /// A block in a screen.
    static let block: CGFloat = 18
    /// A sheet, a panel.
    static let panel: CGFloat = 22

    /// xs/s/m/l/xl/xxl match the shared phone Metrics.Spacing scale; the other names preserve Mac optical roles.
    enum Spacing {
        static let signInGutter: CGFloat = 28
        static let leadLift: CGFloat = -6
        static let headingLift: CGFloat = -4
        static let none: CGFloat = 0
        static let optical: CGFloat = 2
        static let tight: CGFloat = 3
        static let xs: CGFloat = 4
        static let compact: CGFloat = 6
        static let s: CGFloat = 8
        static let row: CGFloat = 10
        static let m: CGFloat = 12
        static let content: CGFloat = 14
        static let l: CGFloat = 16
        static let section: CGFloat = 18
        static let panelBottom: CGFloat = 22
        static let xl: CGFloat = 24
        static let panelTop: CGFloat = 26
        static let pageBottom: CGFloat = 28
        static let pageVertical: CGFloat = 32
        static let flowIndent: CGFloat = 36
        static let xxl: CGFloat = 48
        static let pageGutter: CGFloat = 56
        static let pairingTop: CGFloat = 60
    }

    /// Mac geometry by the role that owns it; typography and radii above follow the shared brand tokens.
    enum Size {
        static let labelGap: CGFloat = 12
        static let statusSymbol: CGFloat = 18
        static let numberBadge: CGFloat = 22
        static let compactIntegrationIcon: CGFloat = 20
        static let optionDot: CGFloat = 8
        static let optionIndicator: CGFloat = 20
        static let compactControlHeight: CGFloat = 28
        static let progressCurrentWidth: CGFloat = 18
        static let revealOffset: CGFloat = 6
        static let titleBarHeight: CGFloat = 32
        static let questionTracking: CGFloat = -0.4
        static let addressTracking: CGFloat = -0.3
        static let none: CGFloat = 0
        static let underline: CGFloat = 2
        static let underlineOffset: CGFloat = 4
        static let progressDot: CGFloat = 6
        /// An integration row's flag dot. The menu bar L's own is `LifeLSize.menuBarDot`.
        static let flagDot: CGFloat = 6
        static let statusDot: CGFloat = 8
        static let minimumGap: CGFloat = 10
        static let actionSymbol: CGFloat = 12
        static let spinner: CGFloat = 14
        static let sourceCheckbox: CGFloat = 20
        static let stepRow: CGFloat = 22
        static let stepBadge: CGFloat = 24
        static let smallIcon: CGFloat = 28
        static let integrationIcon: CGFloat = 32
        static let controlHeight: CGFloat = 34
        static let brandMark: CGFloat = 36
        static let languagePill: CGFloat = 38
        static let tapTarget: CGFloat = 44
        static let fieldHeight: CGFloat = 46
        static let qr: CGFloat = 148
        static let actionMinWidth: CGFloat = 150
        static let menuListMaxHeight: CGFloat = 280
        static let menuWidth: CGFloat = 300
        static let signInCompactWidth: CGFloat = 480
        static let signInStandard: CGFloat = 540
        static let readingWidth: CGFloat = 560
        static let setupHeight: CGFloat = 700
        static let signInExpandedHeight: CGFloat = 680
        static let setupWidth: CGFloat = 780
    }

    enum Radius {
        static let small: CGFloat = 6
        static let menuRow: CGFloat = 7
        static let compact: CGFloat = 9
    }

    enum FontSize {
        static let statusGlyph: CGFloat = 9
        static let compactMeta: CGFloat = 10
        static let caption: CGFloat = 12
        static let small: CGFloat = 12.5
        static let body: CGFloat = 14
        static let largeBody: CGFloat = 14.5
        static let title: CGFloat = 20
    }

    enum Opacity {
        static let opaque: CGFloat = 1
        static let hidden: CGFloat = 0
        static let selectedOption: CGFloat = 0.09
        static let selectedPill: CGFloat = 0.18
        static let selectedSecondary: CGFloat = 0.76
        static let disabled: CGFloat = 0.45
        static let running: CGFloat = 0.5
        static let pressed: CGFloat = 0.82
    }

    static var qrInk: CIColor { .black }
    static let qrBackground = Color.white
    static var pill: Capsule { Capsule() }
    static var windowBackground: NSColor {
        NSColor(name: nil) { look in
            Brand.colour(look.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? 0x000000 : 0xf3f4f5)
        }
    }
    static func menuMarkColour(_ appearance: NSAppearance) -> NSColor {
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? .white : .black
    }
    static func system(size: CGFloat, weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }

    enum Motion {
        static let standard = Animation.easeOut(duration: 0.3)
        static let fast = Animation.easeOut(duration: 0.25)
        static let reveal = Animation.easeOut(duration: 0.35)
        static let stagger = 0.05
        static let spin = Animation.linear(duration: 0.8).repeatForever(autoreverses: false)
        static let fullTurn = 360.0
        static let zeroTurn = 0.0
        static let rowHover = Animation.easeOut(duration: 0.2)
        static let automation = Animation.smooth(duration: 0.35)
        static let spinnerArc: CGFloat = 0.75
        static let spinnerWidth: CGFloat = 1.8
        /// How long a Copy chip reads "Copied" before it reads "Copy" again.
        static let copiedFor: Duration = .seconds(1.5)
        static func animate(_ animation: Animation, _ body: () -> Void) { withAnimation(animation, body) }
    }

    /// The brand's type steps (`--text-*`), by their token's name.
    enum Weight {
        static let regular: CGFloat = 450
        static let medium: CGFloat = 500
        static let semibold: CGFloat = 600
        static let bold: CGFloat = 650
    }

    enum TextSize {
        static let header: CGFloat = 19
        static let onboardingTitle: CGFloat = 30
        static let profile: CGFloat = 26
        static let title: CGFloat = 16
        static let body: CGFloat = 15
        static let line: CGFloat = 13.5
        static let heading: CGFloat = 13
    }

    /// SF Pro for legible reading/UI text (`< 24 pt`); DM Sans (`assets/fonts`, the helper's resources, `ATSApplicationFontsPath`) for large
    /// display titles (`>= 24 pt`) with real `wght` and `opsz` axes.
    static func sans(_ size: CGFloat, _ weight: CGFloat = 450) -> Font {
        if size >= 24 {
            let opsz = min(max(size, 9), 40)
            let descriptor = NSFontDescriptor(fontAttributes: [
                .name: "DMSans-9ptRegular",
                .variation: [0x7767_6874: weight, 0x6F70_737A: opsz],
            ])
            return Font(NSFont(descriptor: descriptor, size: size) ?? .systemFont(ofSize: size, weight: .semibold))
        }
        let systemWeight: NSFont.Weight =
            switch weight {
            case ..<520: .regular
            case ..<620: .semibold
            default: .bold
            }
        return Font(NSFont.systemFont(ofSize: size, weight: systemWeight))
    }

    /// The Mac's monospaced face (`--font-mono`): code, figures and the pairing code.
    static func mono(_ size: CGFloat) -> Font {
        .system(size: size, design: .monospaced)
    }

    /// The L `scripts/packaging/app.ts` makes from the brand's svg (`life-l.pdf`), as a template so macOS paints it in its own text
    /// colour: the menu bar's icon, and the mark on a page.
    static let lifeL: NSImage = {
        if let named = NSImage(named: "life-l"), !named.representations.isEmpty {
            named.isTemplate = true
            return named
        }
        let bundledSVG = Helper.resources.appending(path: "assets/brand/life-l.svg")
        if let image = NSImage(contentsOf: bundledSVG), !image.representations.isEmpty {
            image.isTemplate = true
            return image
        }
        #if DEBUG
            let devSVG = URL(filePath: #filePath)
                .deletingLastPathComponent()
                .appending(path: "../../../../assets/brand/life-l.svg")
                .standardized
            if let image = NSImage(contentsOf: devSVG), !image.representations.isEmpty {
                image.isTemplate = true
                return image
            }
        #endif
        let fallback = NSImage(size: NSSize(width: 22, height: 22))
        fallback.isTemplate = true
        return fallback
    }()

    /// Whether Life's L artwork loaded cleanly (never render an empty square if missing).
    static var hasLifeL: Bool { !lifeL.representations.isEmpty }

    /// The same L with the dot: a drawn image can't be a template (the dot would take the bar's colour too), so the L is
    /// painted in the bar's text colour here, black or white by its appearance.
    static let lifeLMarked: NSImage = {
        let size: NSSize = Self.lifeL.size
        return NSImage(size: size, flipped: false) { _ in
            let appearance: NSAppearance = .currentDrawing()
            Self.lifeL.draw(in: NSRect(origin: .zero, size: size))
            Self.menuMarkColour(appearance).setFill()
            NSRect(origin: .zero, size: size).fill(using: .sourceAtop)
            NSColor(Self.flag).setFill()
            NSBezierPath(
                ovalIn: NSRect(
                    x: size.width - LifeLSize.menuBarDot, y: size.height - LifeLSize.menuBarDot,
                    width: LifeLSize.menuBarDot, height: LifeLSize.menuBarDot)
            ).fill()
            return true
        }
    }()
    static func colour(_ hex: UInt32) -> NSColor {
        NSColor(
            srgbRed: CGFloat(hex >> 16 & 0xff) / 255, green: CGFloat(hex >> 8 & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: 1)
    }
}

extension Color {
    /// One colour for each appearance, picked by the Mac's light or dark setting.
    init(light: UInt32, dark: UInt32) {
        self.init(
            nsColor: NSColor(name: nil) { look in
                Brand.colour(look.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light)
            })
    }
}
