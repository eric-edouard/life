import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// What a page needs and has not: waiting for its read, why that failed, or, once it is read, that it holds no such part.
struct ReadWait<V: Sendable>: View {
    let state: ReadState<V>
    /// What to say when the read came without it: a computer from before it was added sends nothing for it.
    var missing = PhoneCopy.olderComputer
    /// Opens Updates, where a read without it proves the computer is older.
    var openUpdates: (() -> Void)?
    @Environment(LifeReachability.self) private var reachability: LifeReachability?

    var body: some View {
        if let why {
            Text(why).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
        } else if state.value != nil {
            Text(missing).font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            if let openUpdates { Button(PhoneCopy.openUpdates, action: openUpdates).buttonStyle(.pill(.filled)) }
        } else {
            Spinner().frame(maxWidth: .infinity)
        }
    }

    private var why: String? {
        switch state.shown() {
        case .failed(let reason): reason
        case .unreachable:
            reachability?.isUnknownPhone == true ? MCPError.unknownPhone.reason : MCPError.unreachable.reason
        case .notPaired: MCPError.notPaired.reason
        default: nil
        }
    }
}
