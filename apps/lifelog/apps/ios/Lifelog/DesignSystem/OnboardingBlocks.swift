import Incidents
import LifeConnector
import SwiftUI

/// His own answer in the thread: what he tapped, in a bubble at the right edge, its words on the design's tint.
struct HisAnswer: View {
    let words: String
    /// The design's 300: his words wrap there, never across the whole thread.
    private static let maxWidth: CGFloat = 300

    var body: some View {
        Text(words).font(.bodyStrong)
            .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.sheet))
            // Limited after the fill: the bubble hugs his words, up to the design's width.
            .frame(maxWidth: Self.maxWidth, alignment: .trailing)
            .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// The pendant pairing in the thread: its disc, its name and how it is going, live.
struct PendantPairingBox: View {
    let name: String
    let pairing: PendantPairing
    /// The pendant's battery, once it gave one.
    let battery: Int?
    private static let disc: CGFloat = 56

    private var isPaired: Bool { pairing == .paired }

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            // The disc lights when the pendant answers, and breathes while it is held.
            ZStack {
                Circle().fill(Palette.glass)
                StateDot(color: Palette.fg, isLit: isPaired)
            }
            .frame(width: Self.disc, height: Self.disc)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(name).font(.rowTitle)
                line
            }
            Spacer(minLength: 0)
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    @ViewBuilder private var line: some View {
        switch pairing {
        case .looking, .pairing:
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small)
                Text(pairing == .looking ? "Looking…" : "Found it, pairing…")
            }
            .font(.line).foregroundStyle(Palette.muted)
        case .paired:
            HStack(spacing: Metrics.Spacing.xs) {
                Text("Paired").foregroundStyle(Palette.ok)
                if let battery { Text("· battery \(battery)%") }
            }
            .font(.line).foregroundStyle(Palette.muted)
        case .failed(let reason):
            Text(reason).font(.line).foregroundStyle(Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// The apps he can connect for messaging: one row to tick each, then the privacy line and one button.
struct AppsBox: View {
    /// One app: its mark, its name, the note under it, and where it stands.
    struct Row: Identifiable {
        enum State { case pick, busy, on, off(String) }

        let network: String
        let name: String
        var note: String?
        var isTicked: Bool
        var state: State

        var id: String { network }
    }

    let rows: [Row]
    /// What its button says: "Later" while nothing is ticked, then "Connect"; none once he answered.
    let buttonTitle: String?
    var onTick: (String) -> Void = { _ in }
    var onButton: () -> Void = {}

    private static let tick: CGFloat = 22
    private static let mark: CGFloat = 34

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ForEach(rows) { row in
                Button {
                    onTick(row.id)
                } label: {
                    HStack(spacing: Metrics.Spacing.m) {
                        tickSquare(row.isTicked)
                        NetworkMark(network: row.network, size: Self.mark)
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                            Text(row.name).font(.rowTitle)
                            if let note = row.note {
                                Text(note).font(.line).foregroundStyle(Palette.muted)
                                    .lineLimit(1).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 0)
                        state(row.state)
                    }
                    .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(row.name)
                .accessibilityAddTraits(row.isTicked ? .isSelected : [])
            }
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                Image(systemName: "lock").font(.meta)
                Text(Onboarding.sendNever).font(.line)
            }
            .foregroundStyle(Palette.muted)
            if let buttonTitle {
                // The pills' id scheme, so end-to-end flows tap it by id: the label "Later" also matches his bubbles.
                Button(buttonTitle, action: onButton)
                    .buttonStyle(.pill(.filled))
                    .accessibilityIdentifier("onboarding-\(buttonTitle)")
            }
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    /// A tick square: filled with a check once he ticked it, the design's tint before.
    private func tickSquare(_ isTicked: Bool) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: Metrics.Radius.control * 0.6)
                .fill(isTicked ? Palette.fg : Palette.tint)
            if isTicked {
                Image(systemName: "checkmark").font(.metaStrong).foregroundStyle(Palette.on)
            }
        }
        .frame(width: Self.tick, height: Self.tick)
        .accessibilityHidden(true)
    }

    @ViewBuilder private func state(_ state: Row.State) -> some View {
        switch state {
        case .pick: EmptyView()
        case .busy: Spinner(size: .small)
        case .on: Image(systemName: "checkmark").font(.lineStrong).foregroundStyle(Palette.ok)
        case .off(let why): Text(why).font(.line).foregroundStyle(Palette.muted)
        }
    }
}
