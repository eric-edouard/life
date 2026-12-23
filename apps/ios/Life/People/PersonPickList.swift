import LifeWire
import LifeUI
import SwiftUI

struct PersonPickList: View {
    var suggested: [Party]
    var others: [Party]
    /// What he typed, when no one listed has that name: offered as a new person.
    var newName: String?
    let pick: (Party) -> Void
    let create: (String) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    // ponytail: the first 60 of everyone; his typing narrows the rest. A lazy list if a long scroll is ever wanted.
    private static let most = 60

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let newName {
                row(newName, id: "new", kind: nil, face: Glyph(.person, size: 18), note: "new person") {
                    create(newName)
                }
            }
            if !suggested.isEmpty { label("Suggested") }
            ForEach(suggested, id: \.ref) { party in row(party) }
            if !suggested.isEmpty, !others.isEmpty { label("Everyone") }
            ForEach(others.prefix(Self.most), id: \.ref) { party in row(party) }
        }
    }

    private func label(_ text: String) -> some View {
        Text(text).font(.meta).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.xs)
    }

    private func row(_ party: Party) -> some View {
        row(
            party.name, id: party.ref, kind: party.kind, face: Face(party: party, size: Metrics.disc), note: party.line
        ) { pick(party) }
    }

    private func row(
        _ name: String, id: String, kind: Party.Kind?, face: some View, note: String? = nil, tap: @escaping () -> Void
    ) -> some View {
        Button(action: tap) {
            HStack(spacing: Metrics.Spacing.m) {
                face
                    .frame(width: Metrics.disc, height: Metrics.disc)
                    .background(
                        Palette.fg.opacity(Metrics.Opacity.wash), in: Face.outline(kind, size: Metrics.disc))
                Text(name).font(.bodyStrong).fontWeight(.semibold).lineLimit(typeSize > .large ? nil : 1)
                Spacer(minLength: 0)
                if let note {
                    Text(note).font(.line).foregroundStyle(Palette.muted).accessibleLineLimit()
                }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.xs)
            .frame(minHeight: Metrics.tapTarget)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.pill))
            .contentShape(.rect(cornerRadius: Metrics.Radius.pill))
        }
        .buttonStyle(.plain)
        .identified(AID.personPick(id))
    }
}
