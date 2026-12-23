import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// A read not there yet: waiting, or why it failed.
struct ReadWait<V: Sendable>: View {
    let state: ReadState<V>

    var body: some View {
        if let why {
            Text(why).font(.line).foregroundStyle(Palette.flag).padding(.horizontal, Metrics.gutter)
        } else {
            Spinner().frame(maxWidth: .infinity)
        }
    }

    private var why: String? {
        switch state.shown() {
        case .failed(let reason): reason
        case .unreachable: MCPError.unreachable.reason
        case .notPaired: MCPError.notPaired.reason
        default: nil
        }
    }
}
