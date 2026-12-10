import LifeConnector
import LifeUI
import SwiftUI

/// A tapped row of a grouped inset list: its label in `groupedRow`, the whole row the tap.
struct GroupedRowStyle: ButtonStyle {
    var isChosen = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.groupedRow(isChosen: isChosen, isPressed: configuration.isPressed)
    }
}

extension ButtonStyle where Self == GroupedRowStyle {
    static func groupedRow(isChosen: Bool = false) -> GroupedRowStyle { GroupedRowStyle(isChosen: isChosen) }
}
