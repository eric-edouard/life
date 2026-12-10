import LifeThreadState
import LifeWire
import SwiftUI

/// What a block may do: only his words, never an act of its own.
struct BlockActions {
    /// An answer he taps in a question goes to Life as his words. None on a past answer: once he has said more,
    /// its questions are stale, so they are not drawn.
    var say: ((String) -> Bool)?
}

/// One of Life's answer blocks (`LifeBlock`), switched to its view: each is `DesignSystem/<Kind>Block.swift`; items and
/// pictures are Life's own things by ref, drawn live (`Items/`).

/// A place in an answer: its tile with a chip for each maps app on the phone, the same in its menu beside Copy address.

/// Whether an app answering a URL scheme is on the phone. `canOpenURL` is deprecated in iOS 27 ("prefer attempting to
/// open"), but nothing else says what is installed, which a place's maps chips and `ChatOpenLink` need; asked through this protocol so the
/// deprecation, an error under warnings-as-errors, stays at this one call. Drop it when iOS offers a replacement.
@MainActor protocol InstalledAppProbe { func canOpenURL(_ url: URL) -> Bool }
extension UIApplication: InstalledAppProbe {}

extension EnvironmentValues {
    /// Every app counts as on the phone: the gallery's, to draw what each link shows on a simulator with none.
    @Entry var isEveryAppInstalled = false
}

/// Whether an app taking `url` is on the phone (or `isEveryAppInstalled`).
@MainActor func isAppInstalled(_ url: URL, isEveryAppInstalled: Bool) -> Bool {
    isEveryAppInstalled || (UIApplication.shared as any InstalledAppProbe).canOpenURL(url)
}

/// A block's Copy, its lines one under another.
func copy(_ lines: [String], title: String = GlanceCopy.copy) -> some View {
    Button(title) { UIPasteboard.general.string = lines.joined(separator: "\n") }
}

/// A phrase is shown to someone: `RootView` fades the field and its top controls.
struct PhraseShown: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}
