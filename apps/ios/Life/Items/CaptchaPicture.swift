import LifeTransport
import LifeUI
import SwiftUI

/// A site's CAPTCHA as Life's browser on his computer shows it (`SignInForm`'s CAPTCHA step): its picture, never wider than
/// the site draws it, and where he pressed until the next picture answers. Life neither reads nor keeps it.
struct CaptchaPicture: View {
    let captcha: SiteSignIn.Captcha?
    let presses: [SiteSignIn.CaptchaPress]
    let isChecking: Bool
    /// At `x`, `y` of the picture's own points.
    let press: (Double, Double) -> Void

    /// The room a CAPTCHA's first box takes, kept until its picture is here.
    private static let firstSize = CGSize(width: 304, height: 78)
    private static let markSize: CGFloat = 24

    var body: some View {
        let size = captcha.map { CGSize(width: $0.width, height: $0.height) } ?? Self.firstSize
        let image = captcha.flatMap { UIImage(data: $0.picture) }
        let isWaiting = image == nil || isChecking
        Color.clear
            .aspectRatio(size.width / max(size.height, 1), contentMode: .fit)
            .overlay {
                GeometryReader { room in
                    let scale = room.size.width / max(size.width, 1)
                    ZStack {
                        if let image { Image(uiImage: image).resizable().accessibilityHidden(true) }
                        ForEach(Array(presses.enumerated()), id: \.offset) { _, at in
                            Circle().fill(Palette.ai.opacity(Metrics.Opacity.dim))
                                .frame(width: Self.markSize, height: Self.markSize)
                                .position(x: at.x * scale, y: at.y * scale)
                        }
                    }
                    .contentShape(.rect)
                    .gesture(
                        SpatialTapGesture().onEnded { tap in press(tap.location.x / scale, tap.location.y / scale) })
                }
            }
            .overlay {
                if isWaiting {
                    ZStack {
                        Palette.tile.opacity(image == nil ? 1 : Metrics.Opacity.dim)
                        Spinner().foregroundStyle(Palette.fg)
                    }
                    .transition(Motion.fade)
                }
            }
            .motion(Motion.standard, value: isWaiting)
            .clipShape(.rect(cornerRadius: Metrics.Radius.control, style: .continuous))
            .frame(maxWidth: size.width)
            .accessibilityElement(children: .ignore)
            // VoiceOver lets his touches through: where he presses is the answer.
            .accessibilityAddTraits([.isImage, .allowsDirectInteraction])
    }
}
