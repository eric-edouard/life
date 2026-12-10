import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct CardOrGlass: ViewModifier {
    let isCard: Bool
    let glass: Glass

    func body(content: Content) -> some View {
        if isCard { content } else { content.glassEffect(glass, in: .circle) }
    }
}
