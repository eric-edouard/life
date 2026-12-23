import LifeUI
import SwiftUI

/// Messages of his that did not go, back in the composer before the field's own words: one row each, in order, on the
/// field's own tint, so what was several messages goes as several again (the field below holds the last).
struct GivenBackRows: View {
    @Binding var rows: [String]

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            ForEach(rows.indices, id: \.self) { i in
                TextField("Message \(i + 1)", text: row(i), axis: .vertical)
                    .font(.ownerMessage).foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
                    .frame(minHeight: Metrics.tapTarget)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.sheet))
                    .accessibilityLabel("Message \(i + 1) of \(rows.count + 1)")
            }
        }
    }

    /// A row can be drawn once more after the rows went (a draft's edit takes the field): it is empty then, never a crash.
    private func row(_ i: Int) -> Binding<String> {
        Binding(
            get: { rows.indices.contains(i) ? rows[i] : "" },
            set: { if rows.indices.contains(i) { rows[i] = $0 } })
    }
}

#if DEBUG
    #Preview {
        @Previewable @State var rows = ["Bien reçu", "Je signe ce soir"]
        GivenBackRows(rows: $rows).padding().background(Palette.bg)
    }
#endif
