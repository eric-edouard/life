import LifeConnector
import SwiftUI

/// Several people one name could be (a `which_person` block): their face tiles side by side, each a tap that sends the
/// tile's words, `<name> (<line>)`, as his words. The one he picked stays lit (`PersonCards`), and no second tap goes.
struct WhichPersonBlock: View {
    let people: [Party]
    var say: (String) -> Void = { _ in }

    var body: some View {
        PersonCards(people: people) { say(LifeBlock.whichPersonWords(of: $0)) }
    }
}
