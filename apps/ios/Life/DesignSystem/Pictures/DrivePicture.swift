import LifeUI
import SwiftUI

/// A backup drive: a tick once copies are made, else its light says it isn't there yet.
struct DrivePicture: View {
    var isBackingUp = false

    private static let box = CGSize(width: 70, height: 84)

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            context.fill(
                Path(roundedRect: CGRect(x: 0, y: 0, width: 70, height: 84), cornerRadius: 14, style: .continuous),
                with: .color(Palette.frame))
            context.fill(
                Path(roundedRect: CGRect(x: 10, y: 10, width: 50, height: 46), cornerRadius: 7, style: .continuous),
                with: .color(Palette.paper))
            context.fill(
                Path(ellipseIn: CGRect(x: 31, y: 66, width: 8, height: 8)),
                with: .color(isBackingUp ? Palette.ok : Palette.flag))
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .overlay {
            if isBackingUp {
                GeometryReader { space in
                    Glyph(.tick, size: space.size.width * 0.5).foregroundStyle(Palette.ok)
                        .position(x: space.size.width / 2, y: space.size.height * 0.39)
                }
            }
        }
        .accessibilityHidden(true)
    }
}
