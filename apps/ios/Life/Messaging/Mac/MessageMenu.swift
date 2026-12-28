import LifeWire
import SwiftUI

extension View {
    func messageMenu(
        actions: @escaping () -> [MessageFocusAct], reactions: @escaping () -> QuickReactions?,
        mine: String?, pick: @escaping (String) -> Void, remove: @escaping () -> Void, more: @escaping () -> Void
    ) -> some View {
        contextMenu {
            if let quick = reactions() {
                Menu("React") {
                    ForEach(quick.keys, id: \.self) { key in
                        Button(key == mine ? QuickReactions.removeLabel(for: key) : key) {
                            if key == mine { remove() } else { pick(key) }
                        }
                    }
                    if quick.hasMore { Button(QuickReactions.moreLabel, action: more) }
                }
            }
            ForEach(actions()) { action in
                Button(action.title, role: action.isDestructive ? .destructive : nil, action: action.run)
                    .disabled(!action.isEnabled)
            }
        }
    }
}
