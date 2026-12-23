import LifeWire
import LifeUI
import SwiftUI

/// A value pill row outside `read_settings` (a network's draft notifications, a chat mark): the title and its choices
/// as Settings' pills (`ChoicePills`), what the choice does in one muted line under them when it isn't plain from its
/// name, and why Life refused his newest pick, under that.
struct SettingValueRow: View {
    let title: String
    let choices: [String]
    let selection: String
    var isTicked: Bool?
    /// What the chosen value does ("Delivered quietly, with no sound").
    var note: String?
    /// "Not saved: …", while his newest pick shows refused.
    var refusal: String?
    var set: (String) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingTitle(title: title, value: selection, confirmed: isTicked)
            ChoicePills(choices: choices, selection: Binding(get: { selection }, set: { set($0) }))
            if let note {
                // Swapped at once: an old note fading out under the new one would draw both.
                Text(note).font(.line).foregroundStyle(Palette.muted).contentTransition(.identity)
            }
            if let refusal { TapLine(state: .refused(refusal)) }
        }
        .padding(.vertical, Metrics.Spacing.m)
    }
}
