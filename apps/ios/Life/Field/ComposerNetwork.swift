import LifeUI
import LifeWire
import SwiftUI

/// The chat a merged page's next send goes into, and the ones he can pick instead.
struct ComposerNetwork {
    let chats: [ChatRef]
    let into: ChatRef
    let pick: (ChatRef) -> Void
}

/// That chat's own mark inside the field, before the words: its menu picks another.
struct ComposerNetworkMenu: View {
    let network: ComposerNetwork

    var body: some View {
        Menu {
            Picker("Send on", selection: Binding(get: { network.into }, set: { network.pick($0) })) {
                ForEach(network.chats, id: \.self) { chat in Text(NetworkName.name(chat.source)).tag(chat) }
            }
        } label: {
            ZStack {
                NetworkMark(network: network.into.source, size: Metrics.gutter)
                    .id(network.into).transition(Motion.fade)
            }
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .menuOrder(.fixed)
        .motion(Motion.standard, value: network.into)
        .accessibilityLabel("Sends on \(NetworkName.name(network.into.source))")
    }
}
