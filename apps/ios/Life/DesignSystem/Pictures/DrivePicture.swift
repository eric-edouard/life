import LifeUI
import SwiftUI

/// A backup drive, its light saying it isn't there yet.
struct DrivePicture: View {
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
            context.fill(Path(ellipseIn: CGRect(x: 31, y: 66, width: 8, height: 8)), with: .color(Palette.flag))
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .accessibilityHidden(true)
    }
}
