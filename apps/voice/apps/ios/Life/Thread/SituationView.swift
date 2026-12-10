import LifeReadState
import LifeWire
import ContextMarkdown
import LifeUI
import SwiftUI

struct SituationView: View {
    let parts: [SituationPart]

    var body: some View {
        if !parts.isEmpty {
            AnswerView(parts: AnswerPart.parts(of: SituationPart.markdown(of: parts)), actions: BlockActions())
        }
    }
}
