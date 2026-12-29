import SwiftUI
import UIKit

/// Life's palette (docs/brand.md, `assets/brand/tokens.css`), shared by the app, its widgets and the Watch, dark and
/// light as the system says. This is the one copy on the phone: `scripts/brand.test.ts` fails when it drifts from
/// tokens.css, so edit tokens.css first. Colour always means something: `flag` needs the owner, `ai` is an agent or
/// Life's guess, `ok` is "it worked".
/// Unspecified (the Watch, always dark) reads as dark. Nonisolated: SwiftUI resolves dynamic colors on its async render thread, and a main-actor provider closure traps
/// there.
nonisolated public enum Palette {
    /// The launch screen's ground, the asset `UILaunchScreen` names too.
    public static let launchBg = Color("LaunchBg")
    public static let bg = token(dark: 0x000000, light: 0xf3f4f5)
    public static let fg = token(dark: 0xfff8ea, light: 0x0d0e11)
    public static let card = token(dark: 0x0b0c0e, light: 0xe8e9eb)
    public static let tile = token(dark: 0x111214, light: 0xe8e9eb)
    public static let sheet = token(dark: 0x000000, light: 0xf3f4f5)
    /// A small sheet over a page of the same black: lifted, so its edge shows.
    public static let raised = token(dark: 0x1a1c20, light: 0xf3f4f5)
    public static let paper = token(dark: 0x131416, light: 0xfbfbfa)
    public static let muted = token(dark: 0x8a867e, light: 0x57544f)
    public static let faint = token(dark: 0x85817a, light: 0x6c6964)
    public static let line = token(dark: 0x1f2024, light: 0xd8d9dc)
    /// The body of a thing drawn in Settings (`PendantPicture`, `HandsetPicture`, `LaptopPicture`).
    public static let frame = token(dark: 0x44474e, light: 0xaeb1b7)
    public static let flag = token(dark: 0xf0896f, light: 0xb3412b)
    public static let ai = token(dark: 0x9aa8ec, light: 0x33468f)
    public static let ok = token(dark: 0x78b88a, light: 0x2c7a4b)
    /// A part of his computer working hard, then overloaded (`ComputerLoadParts`); the words under it change too.
    public static let warn = token(dark: 0xf5a742, light: 0xb45f06)
    public static let critical = token(dark: 0xff5f4a, light: 0xc4261a)
    public static let on = token(dark: 0x000000, light: 0xf3f4f5)
    /// On track for native iOS switches: warm slate so the white thumb stays legible in both themes.
    public static let switchOn = token(dark: 0x56534e, light: 0x3b3935)
    /// What he hasn't read: a chat's count, its dot, its time. Plain ink, never `ai` (Life's guess) nor `flag`.
    public static let unread = fg
    /// A line icon beside a row (components.md "Settings row"): `fg` at 85%.
    public static let icon = fg.opacity(0.85)
    /// A QR's paper, white in both themes: a code scans dark on white.
    public static let qrPaper = Color.white
    public static let onLightBubble = Color.black
    public static let onDarkBubble = Color.white

    /// A colour for dark and light. Life's own are the tokens above; the other callers are a draft's chat, drawn in
    /// its platform's own colours (`ChatLook`, decision 82), and a product's mark, in its brand's (`ProductTile`).
    public static func token(dark: UInt32, light: UInt32) -> Color {
        #if os(watchOS)
            Color(uiColor: rgb(dark))
        #else
            Color(uiColor: UIColor { $0.userInterfaceStyle == .light ? rgb(light) : rgb(dark) })
        #endif
    }

    private static func rgb(_ hex: UInt32) -> UIColor {
        UIColor(
            red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

extension Palette {
    /// Cream at a strength, as tokens.css's `--tint`, `--glass`, `--wash`: a quiet pill or a loading shape; a floating
    /// control; an unfolded item. The only greys the phone draws.
    public static let tint = fg.opacity(0.10)
    public static let glass = fg.opacity(0.14)
    public static let wash = fg.opacity(0.05)
}

nonisolated extension Palette {
    /// A face's hues, tokens.css's `--face-*` (checked by `brand.test.ts`): a picture-less face's initial, by its name.
    public static let faceHues: [(name: String, color: Color)] = [
        ("rose", token(dark: 0xee8fb1, light: 0xa3345e)), ("amber", token(dark: 0xf2ad5b, light: 0x8f5510)),
        ("sand", token(dark: 0xe3c48f, light: 0x7a5a24)), ("sage", token(dark: 0xa7cf96, light: 0x3f6b35)),
        ("teal", token(dark: 0x6cd0c4, light: 0x126e66)), ("sky", token(dark: 0x86c5f0, light: 0x1f5f8b)),
        ("orchid", token(dark: 0xc59bf0, light: 0x6a3ba6)), ("silver", token(dark: 0xc4c7cf, light: 0x555963)),
    ]

    /// Which of them a name has, the same on every launch (a sum, not Swift's seeded hash).
    public static func faceHueIndex(of name: String) -> Int {
        name.unicodeScalars.reduce(0) { $0 + Int($1.value) } % faceHues.count
    }
}

extension Palette {
    /// The desktop behind the Life window in "Finish at your computer", the same in both themes: a made-up wallpaper.
    public static let wallpaper: [Color] = [
        token(dark: 0x24596b, light: 0x24596b), token(dark: 0x4f8f8a, light: 0x4f8f8a),
        token(dark: 0xd9b48a, light: 0xd9b48a),
    ]
}

extension Palette {
    /// The lock screen in setup's day, the same in both themes: a made-up wallpaper, and a notification on it. A
    /// picture's colours, not the brand's: typed, so `brand.test.ts` doesn't look for them in tokens.css.
    public static let dawn: [Color] = [
        token(dark: 0x24566c, light: 0x24566c), token(dark: 0x4d938b, light: 0x4d938b),
        token(dark: 0xd3b07c, light: 0xd3b07c),
    ]
    public static let notice: Color = token(dark: 0xf6f6f8, light: 0xf6f6f8)
    public static let noticeInk: Color = token(dark: 0x0d0e11, light: 0x0d0e11)
    public static let noticeMuted: Color = token(dark: 0x4c4c50, light: 0x4c4c50)
}
