import LifeWire
import LifeUI
import SwiftUI

struct MatterProof: View {
    let closed: Matter.Closed
    @State private var isShown = false

    var body: some View {
        if closed.proof != .owner, !closed.refs.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                QuietChip(isShown ? "Hide what proved it" : "What proved it") { isShown.toggle() }
                if isShown {
                    ForEach(closed.refs, id: \.ref) { LinkUnfold(ref: $0.ref) }
                }
            }
        }
    }
}
