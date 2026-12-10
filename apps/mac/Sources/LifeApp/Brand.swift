import AppKit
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
    /// Text on a filled button.
    static let on = Color(light: 0xf3f4f5, dark: 0x000000)

    /// Cream at a strength, over what it sits on: a quiet pill, a row under the pointer.
    static let tint = fg.opacity(0.1)
    /// A floating control over what is behind it.
    static let glass = fg.opacity(0.14)

    /// A light page inside Life's dark window (the invite's mail): the light theme's own tokens.
    enum Light {
        static let bg = Color(nsColor: colour(0xf3f4f5))
        static let fg = Color(nsColor: colour(0x0d0e11))
        static let muted = Color(nsColor: colour(0x57544f))
        /// `--ai`: Life blue, the invite's button.
        static let ai = Color(nsColor: colour(0x33468f))
    }

    /// A small control.
    static let control: CGFloat = 12
    /// A block in a screen.
    static let block: CGFloat = 18
    /// A sheet, a panel.
    static let panel: CGFloat = 22

    /// The brand's type steps (`--text-*`), by their token's name.
    enum TextSize {
        static let onboardingTitle: CGFloat = 30
        static let profile: CGFloat = 26
        static let title: CGFloat = 16
        static let body: CGFloat = 15
        static let line: CGFloat = 13.5
        static let heading: CGFloat = 13
        static let meta: CGFloat = 11.5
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

    /// The L `scripts/app.ts` makes from the brand's svg (`life-l.pdf`), as a template so macOS paints it in its own text
    /// colour: the menu bar's icon, and the mark on a page.
    static let lifeL: NSImage = {
        let image = NSImage(named: "life-l") ?? NSImage(size: NSSize(width: 22, height: 22))
        image.isTemplate = true
        return image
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
