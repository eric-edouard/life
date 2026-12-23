import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// A mark on a message: the rating's three marks, and 👀 for work handed on. Monotone in Life's interface (owner,
/// 26 Nov 2026). A reaction is never his OK and never `said`.
enum Reaction: String, CaseIterable {
    case handedOn = "👀"
    case down = "👎"
    case up = "👍"
    case delighted = "🤩"

    /// The three he gives: the rating's and a reaction's.
    static let rating: [Reaction] = [.down, .up, .delighted]
}

extension RatingMark {
    /// The wire's mark for each of the rating's three: 👎 is bad, 👍 is okay, 🤩 is good (delighted). The one mapping.
    static func of(_ reaction: Reaction) -> RatingMark {
        switch reaction {
        case .down: .bad
        case .up: .okay
        case .delighted: .good
        case .handedOn: .unknown
        }
    }
}

struct ReactionMark: View {
    let reaction: Reaction

    var body: some View {
        // The system font: an emoji in Manrope's line box measures as clipped.
        Text(reaction.rawValue).font(.callout).accessibilityHidden(true)
    }
}
