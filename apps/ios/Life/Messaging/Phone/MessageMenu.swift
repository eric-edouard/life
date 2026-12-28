import LifeWire
import SwiftUI

extension View {
    func messageMenu(
        actions: @escaping () -> [MessageFocusAct], reactions: @escaping () -> QuickReactions?,
        mine: String?, pick: @escaping (String) -> Void, remove: @escaping () -> Void, more: @escaping () -> Void
    ) -> Self { self }
}
