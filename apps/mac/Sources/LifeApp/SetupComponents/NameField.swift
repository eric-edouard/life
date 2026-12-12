import LifeAppCore
import LifeAppWire
import SwiftUI

/// The name as a field, in the address's own face: as wide as what he typed, a line under it that turns sage when the
/// name is free and coral when it can't be his.
struct NameField: View {
    let picker: WebAddressPicker
    // A rejected edit must change the editor back even when the checked name stays the same.
    @State private var text = ""
    @FocusState private var focused: Bool

    var body: some View {
        TextField(
            "", text: $text,
            prompt: Text("your-name").foregroundStyle(Brand.faint)
        )
        .textFieldStyle(.plain)
        .onChange(of: text) {
            guard text != picker.name else { return }
            picker.type(text)
            text = picker.name
        }
        .onChange(of: picker.name, initial: true) { text = picker.name }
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
