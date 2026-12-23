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
    /// The app's mark over Send's lower right corner, a thin gap cut around it instead of a ring (the no-borders rule).
    /// It stays inside Send's 44 pt target.
    func wearsNetwork(_ network: String?) -> some View {
        let corner: CGFloat = (Metrics.tapTarget - Metrics.Chat.badge) / 2 - 1
        let hole: CGFloat = Metrics.Chat.badge + Metrics.Spacing.xs
        return mask {
            Rectangle().overlay {
                if network != nil {
                    Circle().frame(width: hole, height: hole).offset(x: corner, y: corner).blendMode(.destinationOut)
                }
            }
            .compositingGroup()
        }
        .overlay {
            if let network {
                NetworkMark(network: network, size: Metrics.Chat.badge)
                    .id(network).transition(Motion.fade)
                    .offset(x: corner, y: corner)
            }
        }
        .motion(Motion.standard, value: network)
    }
}
