import CoreImage.CIFilterBuiltins
import LifeConnector
import SwiftUI

// The parts an ask is drawn from beyond its answers (owner's lab picks, 26 Nov 2026): Life's sentence, people
// as chips, a box of rows, the payee's QR, an event's slot, a paid run's estimate, a plan as a sentence. Each is a pure
// view; `AskBody` picks them from the card's kind.

/// A sentence of Life's, `**bold**` honoured.
struct AskSentence: View {
    let markdown: String
    var isMuted = false

    var body: some View {
        Text((try? AttributedString(markdown: markdown)) ?? AttributedString(markdown))
            .font(.body15).foregroundStyle(isMuted ? Palette.muted : Palette.fg)
            .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A message an ask rests on, as its chat shows it to him: its words in their bubble, their English under them when
/// in another language (`LineTranslation`), then where and when it was said ("LINE, Thu 8 Oct").
struct SaidMessage: View {
    let text: String
    let line: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(text).font(.body15).foregroundStyle(Palette.fg).textSelection(.enabled)
                LineTranslation(text: text)
            }
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            if let line {
                Text(line).font(.line).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Who a person check is about, as their network shows them: their face, the name it shows, the network and handle,
/// and a chip that opens their chat there when the network has a link for it.
struct NetworkIdentityRow: View {
    let identity: Decision.NetworkIdentity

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
/// answers once: the picked one stays lit while the others fade, and no second tap goes. Disabled (an earlier turn),
/// every tile but the picked one fades.
struct PersonCards: View {
    let people: [Party]
    var pick: (Party) -> Void = { _ in }
    @State private var picked: String?
    @Environment(\.isEnabled) private var isEnabled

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
                    .opacity(picked == party.ref || (picked == nil && isEnabled) ? 1 : Metrics.Opacity.earlier)
                }
                .buttonStyle(.plain).disabled(picked != nil)
                .accessibilityAddTraits(picked == party.ref ? .isSelected : [])
            }
        }
    }
}

/// A box of rows: a glyph, a fact, a copy or open mark when it has one. A copy shows a tick for 2 s: copied.
struct NeedRows: View {
    let rows: [NeedRow]

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(spacing: Metrics.Spacing.m) {
                    Image(systemName: symbol(row.glyph)).font(.line).foregroundStyle(Palette.muted)
                        .frame(width: 20).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 0) {
                        Text(row.text).font(row.isFigure ? .monoTime : .body15)
                        if let detail = row.detail { Text(detail).font(.meta).foregroundStyle(Palette.muted) }
                    }
                    Spacer(minLength: 0)
                    switch row.action {
                    case .copy(let text, let label)?: CopyButton(text: text, label: label)
                    case .open(let url, let label)?:
                        Link(destination: url) {
                            Glyph(.open, size: 16).foregroundStyle(Palette.muted)
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        }
                        .accessibilityLabel(label)
                    case nil: EmptyView()
                    }
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s).frame(
            maxWidth: .infinity, alignment: .leading
        )
        .cardGlass()
    }

    private func symbol(_ glyph: NeedRow.Glyph) -> String {
        switch glyph {
        case .bank: "building.columns"
        case .card: "creditcard"
        case .person: "person"
        case .amount: "eurosign"
        case .link: "link"
        case .note: "text.alignleft"
        }
    }
}

/// The amount to pay, large (the original prototype's payment box).
struct AmountBox: View {
    let text: String
    /// The figure to paste in his bank app ("29606.50"); nil: nothing to copy.
    var copy: String?

    var body: some View {
        // "240 EUR": the number large, its currency small beside it, the copy mark at the end.
        let parts = text.split(separator: " ", maxSplits: 1).map(String.init)
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
            Text(parts.first ?? text).font(.profileName)
            if parts.count > 1 { Text(parts[1]).font(.line).foregroundStyle(Palette.muted) }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity)
        .overlay(alignment: .trailing) {
            if let copy { CopyButton(text: copy, label: "Copy the amount").padding(.trailing, Metrics.Spacing.s) }
        }
        .cardGlass()
    }
}

/// A copy mark: a round clear-glass button; a tap copies `text`, the mark turns to a tick and a "Copied" capsule
/// springs up above it for 2 s, with a tap of the haptics. It stays by the button: nothing draws over the thread.
private struct CopyButton: View {
    let text: String
    let label: String
    @State private var isCopied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            isCopied = true
        } label: {
            Glyph(isCopied ? .tick : .copy, size: 18)
                .foregroundStyle(Palette.fg)
                .frame(width: 40, height: 40)
                .glassEffect(.clear.interactive(), in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.circle)
        }
        .buttonStyle(.plain).accessibilityLabel(isCopied ? "Copied" : label)
        .overlay(alignment: .top) {
            if isCopied {
                Text("Copied").font(.meta).foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs + 2)
                    .floatingGlass()
                    .fixedSize()
                    .offset(y: -Metrics.tapTarget + Metrics.Spacing.xs)
                    .transition(.scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
                    .accessibilityHidden(true)
            }
        }
        .motion(Motion.react, value: isCopied)
        .sensoryFeedback(.success, trigger: isCopied) { _, isCopied in isCopied }
        // One clock for the tick: a second copy restarts it, and a cancelled wait clears nothing.
        .task(id: isCopied) {
            guard isCopied else { return }
            do {
                try await Task.sleep(for: .seconds(2))
                isCopied = false
            } catch {}
        }
    }
}

/// The payee's QR the phone draws: the code large on white, the amount, and where it came from.
struct PayCodeBox: View {
    let code: PayCode

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            QRImage(text: code.payload).frame(width: 168, height: 168).accessibilityLabel("Payment code")
            if let figure = code.figure {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                    Text(figure.number).font(.profileName)
                    if let currency = figure.currency { Text(currency).font(.line).foregroundStyle(Palette.muted) }
                }
            }
            if let payee = code.payee { Text(payee).font(.line).foregroundStyle(Palette.muted) }
            Text(code.source).font(.meta).foregroundStyle(Palette.faint)
            if let invoice = code.invoiceAmount {
                Text("Its invoice says \(invoice)").font(.line).foregroundStyle(Palette.flag)
            }
        }
        .padding(Metrics.Spacing.l).frame(maxWidth: .infinity)
        .cardGlass()
    }
}

struct QRImage: View {
    let text: String

    var body: some View {
        if let image = Self.render(text) {
            Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit()
                .padding(Metrics.Spacing.s).background(Palette.qrPaper, in: .rect(cornerRadius: Metrics.Radius.control))
        }
    }

    private static func render(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let output = filter.outputImage?.transformed(by: .init(scaleX: 8, y: 8)) else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}

/// An event as its slot: the title and when, where, and its reminders as pills.
struct EventBox: View {
    let rows: [NeedRow]

    var body: some View {
        // The need's rows: its title and time, its place, then "Reminders: 1 h before, at 17:30".
        let reminders =
            rows.first { $0.text.hasPrefix("Reminders: ") }
            .map { $0.text.dropFirst("Reminders: ".count).components(separatedBy: ", ") } ?? []
        // Every fact once: a line another line already says (the place in the time line) is not drawn again, and the
        // title carries no raw date.
        let lines = rows.filter { !$0.text.hasPrefix("Reminders: ") }
        let rest = lines.enumerated().filter { i, row in !lines[..<i].contains { $0.text.contains(row.text) } }
            .map { i, row in i == 0 ? NeedRow(glyph: row.glyph, text: row.text.withoutRawDate) : row }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(Array(rest.enumerated()), id: \.offset) { index, row in
                Text(row.text).font(index == 0 ? .rowTitle : .line).foregroundStyle(
                    index == 0 ? Palette.fg : Palette.muted)
            }
            if !reminders.isEmpty {
                FlowLayout(spacing: Metrics.Spacing.s) {
                    ForEach(reminders, id: \.self) { lead in
                        Label(lead, systemImage: "bell").font(.meta).foregroundStyle(Palette.muted)
                            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
                            .background(Palette.tint, in: .capsule)
                    }
                }
            }
        }
        .padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}

/// A paid run's estimate and its cap, as Life words them.
struct SpendLine: View {
    let line: String

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Image(systemName: "magnifyingglass").font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
            Text(line).font(.body15)
        }
        .padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .cardGlass()
    }
}

/// A plan as one sentence: Life's steps in the first person, his own named as his (owner's pick: planned steps C v2).
struct PlanSentence: View {
    let steps: [Decision.PlanStep]

    var body: some View {
        AskSentence(markdown: steps.map(sentence).joined(separator: " "))
    }

    private func sentence(_ step: Decision.PlanStep) -> String {
        let text = step.text.prefix(1).lowercased() + step.text.dropFirst()
        let when = step.when.map { ", \($0)" } ?? ""
        return step.by == .owner ? "Your part: \(text)\(when)." : "I \(text)\(when)."
    }
}
