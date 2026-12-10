import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct AskFoot: View {
    public let text: String
    public init(text: String) { self.text = text }
    public var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading)
    }
}
