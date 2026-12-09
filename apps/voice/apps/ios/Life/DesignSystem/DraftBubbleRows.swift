import LifeUI
import SwiftUI

/// A hand edit's bubbles before the field's own text: one row each, in order, on the field's own tint, so a draft of
/// several messages is edited as the messages it sends (the field below holds the last). An emptied row keeps Send off.
struct DraftBubbleRows: View {
    @Binding var rows: [String]
    /// Another answer runs on the same card: nothing is typed until it ends.
    var isBusy = false

    var body: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            ForEach(rows.indices, id: \.self) { i in
                TextField("Message \(i + 1)", text: $rows[i], axis: .vertical)
                    .font(.ownerMessage).foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
                    .frame(minHeight: Metrics.tapTarget)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.sheet))
                    .accessibilityLabel("Message \(i + 1) of \(rows.count + 1)")
                    .disabled(isBusy)
            }
        }
    }
}

#if DEBUG
    #Preview {
        @Previewable @State var rows = ["Bien reçu", "Je signe ce soir"]
        DraftBubbleRows(rows: $rows).padding().background(Palette.bg)
    }
#endif
