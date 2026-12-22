import LifeTransport
import SwiftUI

/// What his fingers and the keyboard do on the computer: gestures and keys in, its mouse and keyboard's acts out.
@Observable final class ComputerScreenHands {
    /// The iPhone's keyboard is up, typing on the computer.
    var isTyping = false
    /// Held for the next key or click, then let go.
    private(set) var modifiers: Set<ComputerScreen.Modifier> = []

    @ObservationIgnored private let view: ComputerScreenView
    @ObservationIgnored private var lastTap: (at: TimeInterval, place: CGPoint, count: Int)?
    @ObservationIgnored private var scrolled = CGPoint.zero
    /// A second tap this soon and this near is a double click (a fraction of the screen's width).
    private static let doubleTap: TimeInterval = 0.4
    private static let near = 0.03

    init(view: ComputerScreenView) { self.view = view }

    func toggle(_ modifier: ComputerScreen.Modifier) {
        if modifiers.remove(modifier) == nil { modifiers.insert(modifier) }
    }

    /// A tap at `place` (fractions of the screen): a click at once, and a double or triple one as taps follow.
    func tap(_ place: CGPoint, at now: TimeInterval) {
        var count = 1
        if let lastTap, now - lastTap.at < Self.doubleTap,
            hypot(place.x - lastTap.place.x, place.y - lastTap.place.y) < Self.near
        {
            count = lastTap.count % 3 + 1
        }
        lastTap = (now, place, count)
        click(.left, place, count: count)
    }

    func secondaryTap(_ place: CGPoint) { click(.right, place, count: 1) }

    private func click(_ button: ComputerScreen.Button, _ place: CGPoint, count: Int) {
        let held = letGo()
        view.act([
            .button(button, isDown: true, clicks: count, place.x, place.y, held),
            .button(button, isDown: false, clicks: count, place.x, place.y, held),
        ])
    }

    func press(_ place: CGPoint) { view.act([.button(.left, isDown: true, place.x, place.y, letGo())]) }
    func drag(_ place: CGPoint) { view.act([.move(place.x, place.y)]) }
    func release(_ place: CGPoint) { view.act([.button(.left, isDown: false, place.x, place.y)]) }

    /// Two fingers moved by `by` points: the page under them follows, as on his phone.
    func scroll(_ by: CGPoint, at place: CGPoint) {
        scrolled.x += by.x
        scrolled.y += by.y
        let (dx, dy) = (Int(scrolled.x), Int(scrolled.y))
        guard dx != 0 || dy != 0 else { return }
        scrolled.x -= CGFloat(dx)
        scrolled.y -= CGFloat(dy)
        view.act([.scroll(dx, dy, place.x, place.y)])
    }

    /// Words from the keyboard: with ⌘ or ⌃ held each is a shortcut's key, else they are typed as they are.
    func type(_ text: String) {
        if text == "\n" {
            press("return")
            return
        }
        if text == "\t" {
            press("tab")
            return
        }
        guard modifiers.isEmpty else {
            view.act([.key(text.lowercased(), letGo())])
            return
        }
        view.type(text)
    }

    func press(_ key: String) { view.act([.key(key, letGo())]) }

    private func letGo() -> [ComputerScreen.Modifier] {
        defer { modifiers = [] }
        return ComputerScreen.Modifier.allCases.filter(modifiers.contains)
    }
}
