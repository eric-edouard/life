import LifeNavigation
import LifeUI
import SwiftUI

/// The key and the iPhone: each letter he types cuts a tooth, and once kept the key sits in the phone's Unlock button.
struct UnlockKeyPicture: View {
    static let longest = 6
    private static let box = CGSize(width: 337, height: 156)
    private static let cuts = [15.0, 8, 19, 11, 17, 9]

    /// How many letters have cut their tooth.
    var teeth = 0
    var isKept = false

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            // Kept, the phone stands alone in the middle.
            var phone = context
            phone.translateBy(x: isKept ? -83 : 0, y: 0)
            func fill(_ rect: CGRect, _ radius: Double, _ color: Color, in layer: GraphicsContext) {
                layer.fill(Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
            }
            fill(CGRect(x: 213, y: 3, width: 76, height: 150), 18, Palette.frame, in: phone)
            fill(CGRect(x: 217, y: 7, width: 68, height: 142), 14, Palette.sheet, in: phone)
            phone.fill(
                Path(ellipseIn: CGRect(x: 230, y: 89, width: 42, height: 42)),
                with: .color(isKept ? Palette.fg : Palette.tint))
            var key = isKept ? phone : context
            key.translateBy(x: isKept ? 251 : 99, y: isKept ? 110 : 72)
            if isKept { key.scaleBy(x: 0.17, y: 0.17) }
            let ink = isKept ? Palette.bg : Palette.fg
            key.stroke(
                Path(ellipseIn: CGRect(x: -86, y: -20, width: 40, height: 40)), with: .color(ink), lineWidth: 11)
            fill(CGRect(x: -46, y: -6, width: 136, height: 12), 4, ink, in: key)
            for (index, height) in Self.cuts.prefix(min(teeth, Self.longest)).enumerated() {
                fill(CGRect(x: 16 + Double(index) * 12, y: 3, width: 8, height: height), 2, ink, in: key)
            }
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .overlay {
            GeometryReader { space in
                let unit = space.size.width / Self.box.width
                Group {
                    if PhoneBiometry.current.sensor == .touch {
                        Image(systemName: "touchid").font(.system(size: 36 * unit))
                    } else {
                        Glyph(.faceID, size: 36 * unit)
                    }
                }.foregroundStyle(isKept ? Palette.ok : Palette.fg)
                    .position(x: (isKept ? 168 : 251) * unit, y: 44 * unit)
            }
        }
        .accessibilityLabel(
            isKept
                ? "Your iPhone, with the key in it"
                : teeth > 0 ? "A key, next to your iPhone" : "A blank key, next to your iPhone")
    }
}
