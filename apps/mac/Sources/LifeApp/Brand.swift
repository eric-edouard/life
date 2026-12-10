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
    /// Text on a filled button.
    static let on = Color(light: 0xf3f4f5, dark: 0x000000)

    /// Cream at a strength, over what it sits on: a quiet pill, a row under the pointer.
    static let tint = fg.opacity(0.1)
    /// A floating control over what is behind it.
    static let glass = fg.opacity(0.14)
    /// The invite mock's baseline white text, independent of the adaptive on-colour.
    static let mailInk = Color.white
    static let minimumAddressScale: CGFloat = 0.6
    static let keyTracking: CGFloat = 19 * 0.06
    static let iconRadiusRatio: CGFloat = 0.22
    static let iconLetterRatio: CGFloat = 0.5

    /// A light page inside Life's dark window (the invite's mail): the light theme's own tokens.
    enum Light {
        static let on = Color(nsColor: colour(0xf3f4f5))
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

    enum Spacing {
        static let sminus6: CGFloat = -6
        static let sminus4: CGFloat = -4
        static let s0: CGFloat = 0
        static let s1: CGFloat = 1
        static let s2: CGFloat = 2
        static let s3: CGFloat = 3
        static let s4: CGFloat = 4
        static let s6: CGFloat = 6
        static let s8: CGFloat = 8
        static let s10: CGFloat = 10
        static let s12: CGFloat = 12
        static let s14: CGFloat = 14
        static let s16: CGFloat = 16
        static let s18: CGFloat = 18
        static let s22: CGFloat = 22
        static let s24: CGFloat = 24
        static let s26: CGFloat = 26
        static let s28: CGFloat = 28
        static let s32: CGFloat = 32
        static let s36: CGFloat = 36
        static let s48: CGFloat = 48
        static let s56: CGFloat = 56
        static let s60: CGFloat = 60
    }

    enum Size {
        static let sminus0_4: CGFloat = -0.4
        static let sminus0_3: CGFloat = -0.3
        static let s0: CGFloat = 0
        static let s2: CGFloat = 2
        static let s4: CGFloat = 4
        static let s6: CGFloat = 6
        static let s7: CGFloat = 7
        static let s8: CGFloat = 8
        static let s10: CGFloat = 10
        static let s12: CGFloat = 12
        static let s14: CGFloat = 14
        static let s18: CGFloat = 18
        static let s20: CGFloat = 20
        static let s22: CGFloat = 22
        static let s24: CGFloat = 24
        static let s28: CGFloat = 28
        static let s32: CGFloat = 32
        static let s34: CGFloat = 34
        static let s36: CGFloat = 36
        static let s38: CGFloat = 38
        static let s44: CGFloat = 44
        static let s46: CGFloat = 46
        static let s148: CGFloat = 148
        static let s150: CGFloat = 150
        static let s300: CGFloat = 300
        static let s480: CGFloat = 480
        static let s540: CGFloat = 540
        static let s560: CGFloat = 560
        static let s620: CGFloat = 620
        static let s680: CGFloat = 680
        static let s780: CGFloat = 780
    }

    enum Radius {
        static let s6: CGFloat = 6
        static let s7: CGFloat = 7
        static let s8: CGFloat = 8
        static let s9: CGFloat = 9
    }

    enum FontSize {
        static let s9: CGFloat = 9
        static let s10: CGFloat = 10
        static let s12: CGFloat = 12
        static let s12_5: CGFloat = 12.5
        static let s14: CGFloat = 14
        static let s14_5: CGFloat = 14.5
        static let s20: CGFloat = 20
    }

    enum Opacity {
        static let s1: CGFloat = 1
        static let s0: CGFloat = 0
        static let s0_09: CGFloat = 0.09
        static let disabled: CGFloat = 0.45
        static let running: CGFloat = 0.5
        static let pressed: CGFloat = 0.82
    }

    static var qrInk: CIColor { .black }
    static var pill: Capsule { Capsule() }
    static var windowBackground: NSColor { colour(0x000000) }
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
        static func animate(_ animation: Animation, _ body: () -> Void) { withAnimation(animation, body) }
    }

    /// The brand's type steps (`--text-*`), by their token's name.
    enum Weight {
        static let regular: CGFloat = 450
        static let s500: CGFloat = 500
        static let s600: CGFloat = 600
        static let s650: CGFloat = 650
    }

    enum TextSize {
        static let header: CGFloat = 19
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

    /// The L `scripts/packaging/app.ts` makes from the brand's svg (`life-l.pdf`), as a template so macOS paints it in its own text
    /// colour: the menu bar's icon, and the mark on a page.
    static let lifeL: NSImage = {
        let image = NSImage(named: "life-l") ?? NSImage(size: NSSize(width: 22, height: 22))
        image.isTemplate = true
        return image
    }()

    /// The same L with the dot: a drawn image can't be a template (the dot would take the bar's colour too), so the L is
    /// painted in the bar's text colour here, black or white by its appearance.
    static let lifeLMarked: NSImage = {
        let height: CGFloat = 18
        let size = NSSize(width: height * Brand.lifeL.size.width / max(Brand.lifeL.size.height, 1), height: height)
        return NSImage(size: size, flipped: false) { _ in
            let appearance = NSAppearance.currentDrawing()
            Brand.lifeL.draw(in: NSRect(origin: .zero, size: size))
            Brand.menuMarkColour(appearance).setFill()
            NSRect(origin: .zero, size: size).fill(using: .sourceAtop)
            NSColor(Brand.flag).setFill()
            NSBezierPath(
                ovalIn: NSRect(x: size.width - 7, y: size.height - 7, width: Brand.Size.s7, height: Brand.Size.s7)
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
