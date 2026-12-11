import LifeAppCore
import LifeAppWire
import SwiftUI

/// The name as a field, in the address's own face: as wide as what he typed, a line under it that turns sage when the
/// name is free and coral when it can't be his.
struct NameField: View {
    let picker: WebAddressPicker
    @FocusState private var focused: Bool

    var body: some View {
        TextField(
            "", text: Binding(get: { picker.name }, set: { picker.type($0) }),
            prompt: Text("your-name").foregroundStyle(Brand.faint)
        )
        .textFieldStyle(.plain)
        .focused($focused)
        .fixedSize()
        .overlay(alignment: .bottom) {
            Brand.pill.fill(rule).frame(height: Brand.Size.underline).offset(y: Brand.Size.underlineOffset).animation(
                Brand.Motion.fast, value: picker.check)
        }
        .accessibilityLabel("Your name for the address")
        .onAppear { focused = true }
        .onExitCommand { picker.keepShown() }
    }

    private var rule: Color {
        switch picker.check {
        case .answered(.free): Brand.ok
        case .answered: Brand.flag
        default: Brand.glass
        }
    }
}
