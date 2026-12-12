import LifeWire
import LifeUI
import SwiftUI

struct MatterProof: View {
    let closed: Matter.Closed
    @State private var isShown = false

    var body: some View {
        if closed.proof != .owner, !closed.refs.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                QuietChip(isShown ? PhoneCopy.matterProofHide : PhoneCopy.matterProofShow) { isShown.toggle() }
                if isShown {
                    ForEach(closed.refs, id: \.ref) { LinkUnfold(ref: $0.ref) }
                }
            }
        }
    }
}
