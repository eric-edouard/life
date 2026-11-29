import AppKit
import SwiftUI

/// Life's look (`docs/brand.md`): its colours and type, copied from `assets/brand/tokens.css` under the token's own
/// name (`brand.test.ts` checks them). Dark only, as everything Life shows; a surface that still follows the Mac's
/// appearance gets both values here.
enum Brand {
  static let bg = Color(light: 0xf3f4f5, dark: 0x000000)
  static let fg = Color(light: 0x0d0e11, dark: 0xfff8ea)
  static let card = Color(light: 0xe8e9eb, dark: 0x0b0c0e)
  static let tile = Color(light: 0xe8e9eb, dark: 0x111214)
  static let paper = Color(light: 0xfbfbfa, dark: 0x131416)
  static let muted = Color(light: 0x57544f, dark: 0x8a867e)
  static let faint = Color(light: 0x6c6964, dark: 0x85817a)
  static let line = Color(light: 0xd8d9dc, dark: 0x1f2024)
  /// Something needs him: a deadline, a failure.
  static let flag = Color(light: 0xb3412b, dark: 0xf0896f)
  /// An agent, or a guess of Life's.
  static let ai = Color(light: 0x33468f, dark: 0x9aa8ec)
  /// It worked.
  static let ok = Color(light: 0x1a7f3c, dark: 0x30d158)
  /// Text on a filled button.
  static let on = Color(light: 0xf3f4f5, dark: 0x000000)

  /// Cream at a strength, over what it sits on: a quiet pill, a row under the pointer.
  static let tint = fg.opacity(0.1)
  /// A floating control over what is behind it.
  static let glass = fg.opacity(0.14)
  /// An unfolded item.
  static let wash = fg.opacity(0.05)

  /// A light page inside Life's dark window (setup's web sheet, the invite's mail): the light theme's own tokens.
  enum Light {
    static let bg = Color(nsColor: colour(0xf3f4f5))
    static let fg = Color(nsColor: colour(0x0d0e11))
    static let muted = Color(nsColor: colour(0x57544f))
    static let line = Color(nsColor: colour(0xd8d9dc))
    /// `--aura-sky`: TestFlight's blue, near enough.
    static let sky = Color(nsColor: colour(0x1f5f8b))
  }

  /// A small control.
  static let control: CGFloat = 12
  /// A block in a screen.
  static let block: CGFloat = 18
  /// A window's own surface.
  static let panel: CGFloat = 22

  /// Manrope, the brand's one face (`apps/mac/Fonts`, `ATSApplicationFontsPath`): one variable font, its weight set on
  /// the `wght` axis, so 450, 600 and 650 are real weights rather than the system's nearest match.
  static func sans(_ size: CGFloat, _ weight: CGFloat = 450) -> Font {
    let descriptor = NSFontDescriptor(fontAttributes: [
      .family: "Manrope",
      // The variation axis by its four-character tag.
      .variation: [0x7767_6874: weight],
    ])
    return Font(NSFont(descriptor: descriptor, size: size) ?? .systemFont(ofSize: size, weight: .regular))
  }

  /// The Mac's monospaced face (`--font-mono`): code, figures and the pairing code.
  static func mono(_ size: CGFloat) -> Font {
    .system(size: size, design: .monospaced)
  }

  /// A colour AppKit draws itself, which has no SwiftUI environment to resolve one: the flag, warm in a dark bar.
  static func flag(_ appearance: NSAppearance) -> NSColor {
    colour(appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? 0xf0896f : 0xb3412b)
  }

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
