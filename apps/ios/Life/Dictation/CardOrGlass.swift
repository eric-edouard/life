import AVFAudio
import Accessibility
import LifeUI
import SwiftUI

struct CardOrGlass: ViewModifier {
    let isCard: Bool
    let glass: Glass

    func body(content: Content) -> some View {
        if isCard { content } else { content.glassEffect(glass, in: .circle) }
    }
}
