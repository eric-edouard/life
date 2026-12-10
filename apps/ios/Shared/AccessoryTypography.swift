import SwiftUI

/// Native scalable type for targets that deliberately do not link LifeUI.
enum AccessoryType {
    static let title = Font.system(.title3, design: .serif)
    static let headline = Font.system(.largeTitle, design: .serif)
    static let time = Font.footnote.monospaced()
    static let small = Font.caption2.monospaced()
    static let caption = Font.caption.monospaced()
}
