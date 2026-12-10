import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct CallLine: View {
    let text: String
    var isMissed = false

    var body: some View {
        Text(text).font(.meta).foregroundStyle(isMissed ? Palette.flag : Palette.muted)
            .multilineTextAlignment(.center)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
            .pillFill(Palette.tint)
            .frame(maxWidth: .infinity)
            .padding(.vertical, Metrics.Spacing.xs)
    }
}
