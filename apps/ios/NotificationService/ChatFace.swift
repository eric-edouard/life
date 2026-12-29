import LifeWire
import SwiftUI
import UIKit

/// What stands in front of a chat's notification when Life has no picture of it: the app's own picture-less face (its
/// hue, its initial, people for a group), drawn solid since iOS shows one image in light and dark alike.
nonisolated enum ChatFace {
    static func drawn(name: String, isGroup: Bool) -> Data {
        let side = CGFloat(216)
        let light = UITraitCollection(userInterfaceStyle: .light)
        let hue = UIColor(Palette.faceHues[Palette.faceHueIndex(of: name)].color).resolvedColor(with: light)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).pngData { context in
            hue.setFill()
            context.fill(CGRect(x: 0, y: 0, width: side, height: side))
            let initial = SaidWords.initials(name).prefix(1)
            if isGroup || initial.isEmpty {
                let look = UIImage.SymbolConfiguration(pointSize: side * 0.4, weight: .medium)
                guard
                    let symbol = UIImage(
                        systemName: isGroup ? "person.2.fill" : "person.fill", withConfiguration: look)?
                        .withTintColor(.white, renderingMode: .alwaysOriginal)
                else { return }
                symbol.draw(at: CGPoint(x: (side - symbol.size.width) / 2, y: (side - symbol.size.height) / 2))
            } else {
                let letter = NSAttributedString(
                    string: String(initial),
                    attributes: [
                        .font: UIFont.systemFont(ofSize: side * 0.46, weight: .semibold),
                        .foregroundColor: UIColor.white,
                    ])
                let size = letter.size()
                letter.draw(at: CGPoint(x: (side - size.width) / 2, y: (side - size.height) / 2))
            }
        }
    }
}
