import LifeUI
import SwiftUI

/// The top of a phone, its foot fading out, around what its screen shows.
struct PhoneTopPicture<Content: View>: View {
    var height = Metrics.Settings.lockScreen
    var top = Metrics.Settings.lockTop
    /// Takes the room a page offers it, past its own height.
    var isGrowing = false
    @ViewBuilder let content: Content

    var body: some View {
        content
            .padding(.top, top)
            .padding(.bottom, Metrics.Settings.phoneFade)
            .frame(
                maxWidth: .infinity, minHeight: height - Metrics.Settings.lockFrame,
                maxHeight: isGrowing ? .infinity : nil, alignment: .top
            )
            .background(Palette.paper, in: shape(Metrics.Settings.lockScreenRadius))
            .overlay(alignment: .top) {
                RoundedRectangle(cornerRadius: Metrics.Settings.notchHeight / 2, style: .continuous)
                    .fill(Palette.frame)
                    .frame(width: Metrics.Settings.notchWidth, height: Metrics.Settings.notchHeight)
                    .padding(.top, Metrics.Spacing.row)
            }
            .padding([.horizontal, .top], Metrics.Settings.lockFrame)
            .background(Palette.frame, in: shape(Metrics.Settings.lockRadius))
            .mask {
                VStack(spacing: Metrics.Spacing.zero) {
                    Rectangle()
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                        .frame(height: Metrics.Settings.phoneFade)
                }
            }
    }

    private func shape(_ radius: CGFloat) -> some Shape {
        UnevenRoundedRectangle(topLeadingRadius: radius, topTrailingRadius: radius, style: .continuous)
    }
}
