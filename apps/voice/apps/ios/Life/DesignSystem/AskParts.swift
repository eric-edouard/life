import LifeConnector
import SwiftUI

// App-only ask parts (`NetworkIdentityRow`, `AskFoot`, `PersonChips`, `PersonPickList`, `PersonCards`).
// Extension-safe blocks (`AskSentence`, `SaidMessage`, `NeedRows`, `AmountBox`, `PayCodeBox`, `EventBox`, `SpendLine`,
// `PlanSentence`) live in `CardBlocks.swift` so the app and notification extension share one renderer.

/// Who a person check is about, as their network shows them: their face, the name it shows, the network and handle,
/// and a chip that opens their chat there when the network has a link for it.
struct NetworkIdentityRow: View {
    let identity: Check.NetworkIdentity

    @Environment(\.openURL) private var openURL
    /// The system took no app for the chat's link: said under the row.
    @State private var isUnopened = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.m) {
                if let party = identity.party {
                    Face(party: party, size: Metrics.disc)
                } else if identity.shownName == nil, let network = identity.network {
                    NetworkMark(network: network.lowercased(), size: 22).frame(
                        width: Metrics.disc, height: Metrics.disc
                    )
                    .background(Palette.tint, in: .circle)
                } else {
                    Text(SaidWords.initials(name)).font(.rowTitle).foregroundStyle(Palette.muted)
                        .frame(width: Metrics.disc, height: Metrics.disc).background(Palette.tint, in: .circle)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).textSelection(.enabled)
                    if let line { Text(line).font(.line).foregroundStyle(Palette.muted).textSelection(.enabled) }
                }
                Spacer(minLength: 0)
            }
            if let url = identity.openUrl {
                QuietChip(UICopy.openChat(identity.network ?? "chat"), symbol: "arrow.up.right") {
                    isUnopened = false
                    openURL(url) { isUnopened = !$0 }
                }
            }
            if isUnopened { Text("Couldn't open the chat.").font(.line).foregroundStyle(Palette.flag) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .motion(Motion.standard, value: isUnopened)
    }

    private var name: String { identity.shownName ?? identity.party?.name ?? "No name shown" }
    /// The network, then the handle (Life sends only one he can read).
    private var line: String? {
        [identity.network, identity.handle].compactMap(\.self).joined(separator: " · ").nilIfEmpty
    }
}

/// What a tap on a pill leads to, one muted line ("Yes: I list her under Fernway.").
struct AskFoot: View {
    let text: String
    var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The people a voice or a card may be, as chips with their faces; a tap names one.
struct PersonChips: View {
    let people: [Party]
    var pick: (Party) -> Void = { _ in }

    var body: some View {
        FlowLayout(spacing: Metrics.Spacing.s) {
            ForEach(people, id: \.ref) { party in
                Button {
                    pick(party)
                } label: {
                    HStack(spacing: Metrics.Spacing.s) {
                        Face(party: party, size: 24)
                        Text(party.isOwner ? "It’s me" : party.name).font(.lineStrong).lineLimit(1)
                    }
                    .padding(.vertical, Metrics.Spacing.xs).padding(.leading, Metrics.Spacing.xs)
                    .padding(.trailing, Metrics.Spacing.m)
                    .background(Palette.tint, in: .capsule)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// Who an ask may be about, to pick, under the Ask Life field that searches it: the words he typed as a new person when
/// no one has that name, Life's suggestions, then everyone else he knows. A tap picks one.
struct PersonPickList: View {
    var suggested: [Party]
    var others: [Party]
    /// What he typed, when no one listed has that name: offered as a new person.
    var newName: String?
    let pick: (Party) -> Void
    let create: (String) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    // ponytail: the first 60 of everyone; his typing narrows the rest. A lazy list if a long scroll is ever wanted.
    private static let most = 60

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let newName {
                row(newName, id: "new", face: Glyph(.person, size: 18), note: "new person") { create(newName) }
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
        row(party.name, id: party.ref, face: Face(party: party, size: Metrics.disc), note: party.line) { pick(party) }
    }

    private func row(
        _ name: String, id: String, face: some View, note: String? = nil, tap: @escaping () -> Void
    ) -> some View {
        Button(action: tap) {
            HStack(spacing: Metrics.Spacing.m) {
                face
                    .frame(width: Metrics.disc, height: Metrics.disc)
                    .background(Palette.fg.opacity(Metrics.Opacity.wash), in: .circle)
                Text(name).font(.bodyStrong).fontWeight(.semibold).lineLimit(typeSize > .large ? nil : 1)
                Spacer(minLength: 0)
                if let note { Text(note).font(.line).foregroundStyle(Palette.muted).lineLimit(1) }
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

/// The people an answer may be, as face tiles side by side (v3's `.a-jfaces`): a face, the name, their line; a tap
/// answers once: the picked one stays lit while the others fade, and no second tap goes.
struct PersonCards: View {
    let people: [Party]
    var pick: (Party) -> Void = { _ in }
    @State private var picked: String?

    var body: some View {
        HStack(spacing: Metrics.Spacing.s + 2) {
            ForEach(people, id: \.ref) { party in
                Button {
                    guard picked == nil else { return }
                    Motion.animate { picked = party.ref }
                    pick(party)
                } label: {
                    VStack(spacing: Metrics.Spacing.xs + 2) {
                        Face(party: party, size: Metrics.disc)
                        // Wraps rather than cuts a name (a narrow card, larger text).
                        Text(party.name).font(.rowTitle).multilineTextAlignment(.center)
                        if let line = party.line {
                            Text(line).font(.meta).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Metrics.Spacing.m).padding(.horizontal, Metrics.Spacing.xs + 2)
                    .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
                    .opacity(picked == nil || picked == party.ref ? 1 : Metrics.Opacity.earlier)
                }
                .buttonStyle(.plain).disabled(picked != nil)
                .accessibilityAddTraits(picked == party.ref ? .isSelected : [])
            }
        }
    }
}
