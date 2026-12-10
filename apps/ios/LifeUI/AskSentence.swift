import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct AskSentence: View {
    public let markdown: String
    public var isMuted = false
    public init(markdown: String, isMuted: Bool = false) { (self.markdown, self.isMuted) = (markdown, isMuted) }

    public var body: some View {
        Text((try? AttributedString(markdown: markdown)) ?? AttributedString(markdown))
            .font(.body15).foregroundStyle(isMuted ? Palette.muted : Palette.fg)
            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
    }
}
