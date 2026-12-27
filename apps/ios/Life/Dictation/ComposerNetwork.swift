import LifeUI
import LifeWire
import SwiftUI

/// The chat a merged page's next send goes into, and the ones he can pick instead: Send wears its app's mark, and a long
/// press on Send opens the choice (`SendKey`; the owner, 23 Dec 2026).
struct ComposerNetwork {
    let chats: [ChatRef]
    let into: ChatRef
    let pick: (ChatRef) -> Void
}

/// The apps his next send can go through, each with its own mark.
struct ComposerNetworkPicker: View {
    let network: ComposerNetwork

    var body: some View {
        Picker("Send with", selection: Binding(get: { network.into }, set: { network.pick($0) })) {
            ForEach(network.chats, id: \.self) { chat in
                Label {
                    Text(NetworkName.name(chat.source))
                } icon: {
                    if let asset = NetworkMark(network: chat.source).asset { Image(asset).renderingMode(.original) }
                }
                .tag(chat)
            }
        }
        .pickerStyle(.inline)
    }
}

extension View {
    /// The app's mark over Send's lower right corner, on a round of the page's ground as on a chat row's face (the owner,
    /// 27 Dec 2026). It stays inside Send's 44 pt target.
    func wearsNetwork(_ network: String) -> some View {
        let corner: CGFloat = (Metrics.tapTarget - Metrics.Chat.badge) / 2 - 1
        return overlay {
            ZStack {
                NetworkMark(network: network, size: Metrics.Chat.badge).id(network).transition(Motion.fade)
            }
            .padding(Metrics.Spacing.optical).background(Palette.bg, in: .circle)
            .offset(x: corner, y: corner)
            .allowsHitTesting(false)
            // Send's own value says it.
            .accessibilityHidden(true)
        }
        .motion(Motion.standard, value: network)
    }
}
