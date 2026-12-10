import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct ReactionMark: View {
    let reaction: Reaction

    var body: some View {
        // The system font: an emoji in Manrope's line box measures as clipped.
        Text(reaction.rawValue).font(.callout).accessibilityHidden(true)
    }
}
