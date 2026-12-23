import LifeWire
import LifeUI
import SwiftUI

/// Life's stored reading of someone or a matter (its situation), drawn as Ask Life's answers are.
struct SituationView: View {
    let parts: [SituationPart]

    var body: some View {
        if !parts.isEmpty {
            AnswerView(parts: AnswerPart.parts(of: SituationPart.markdown(of: parts)), actions: BlockActions())
        }
    }
}
