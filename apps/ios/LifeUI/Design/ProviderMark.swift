import LifeWire
import SwiftUI

/// What runs an agent's turn, as T3 draws it (`ProviderIcon` in T3's app): its provider's mark by T3's driver kind,
/// found by `KnownProduct`; one this app doesn't know a sparkle in `muted`. In cream (`fg`), or `muted` inside a quiet
/// line (`isQuiet`); Antigravity's in its own colours, as T3 shows it. Its marks are in `Shared/ProviderMarks.xcassets`,
/// in the app and in its widgets.
public struct ProviderMark: View {
    let driver: String?
    let size: CGFloat
    let isQuiet: Bool

    public init(driver: String?, size: CGFloat = 12, isQuiet: Bool = false) {
        (self.driver, self.size, self.isQuiet) = (driver, size, isQuiet)
    }

    private var ink: Color { isQuiet ? Palette.muted : Palette.fg }

    public var body: some View {
        Group {
            switch KnownProduct(id: driver) {
            case .antigravity: Image("provider.antigravity").resizable().scaledToFit()
            // Only the marks in `Shared/ProviderMarks.xcassets`: the widgets hold no other.
            case .claude, .chatgpt, .cursor, .openCode, .pi, .kiro, .grok:
                Image(KnownProduct(id: driver)?.asset ?? "").renderingMode(.template).resizable().scaledToFit()
                    .foregroundStyle(ink)
            default: Glyph(.sparkle, size: size).foregroundStyle(Palette.muted)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
