import LifeConnector
import LifeUI
import SwiftUI

/// Editorial section heading used inside full-screen Ask and Matter views.
struct MatterSectionHeading: View {
    let title: String

    init(_ title: String) {
        self.title = title
    }

    var body: some View {
        Text(title)
            .font(.heading)
            .foregroundStyle(Palette.muted)
    }
}

/// Compact breadcrumb link at the top of a full-screen Ask view that opens its full-screen Matter view.
struct MatterBreadcrumbLink: View {
    let title: String
    let open: () -> Void

    var body: some View {
        Button {
            open()
        } label: {
            HStack(spacing: Metrics.Spacing.xs) {
                Text(title)
                    .font(.lineStrong)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(1)
                Glyph(.fold, size: 12)
                    .rotationEffect(.degrees(90))
                    .foregroundStyle(Palette.muted)
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.xs)
            .background(Palette.tint, in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open matter \(title)")
    }
}

/// Who moves next on a matter, with the single tap that hands control between Life and the owner
/// ("I'm handling it" / "Hand back"), on `MatterFullScreenView`.
struct MatterControlBar: View {
    let matterId: String
    let mover: Matter.NextMover
    /// Its line under who moves next: how it closed, else what Life may do on it unasked while Life moves it.
    let detail: String?
    let isOpen: Bool
    let isBusy: Bool
    let isDisabled: Bool
    let failureReason: String?
    let toggleHold: () -> Void

    private var isOwnerHolding: Bool { mover == .owner }

    private var dotColor: Color {
        switch mover {
        case .life: Palette.ok
        case .owner: Palette.fg
        case .waitingOnSomeone, .closed: Palette.muted
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: Metrics.Spacing.s) {
                        Circle()
                            .fill(dotColor)
                            .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                            .accessibilityHidden(true)
                        Text(mover.label)
                            .font(.bodyStrong)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let detail {
                        Text(detail)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.leading, Metrics.flagDot + Metrics.Spacing.s)
                    }
                }
                Spacer(minLength: 0)
                if isOpen {
                    Button(isOwnerHolding ? "Hand back" : "I'm handling it", action: toggleHold)
                        .buttonStyle(.pill(.quiet, size: .compact, isBusy: isBusy))
                        .disabled(isDisabled || isBusy)
                        .identified(AID.matterHold(matterId))
                }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.s)
            .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.block))

            if let failureReason, !failureReason.isEmpty {
                Text(failureReason)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// Calm surface showing what a matter waits for, from whom, and when Life looks again.
struct MatterWaitStrip: View {
    let expects: String
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                Glyph(.clock, size: 14)
                    .foregroundStyle(Palette.muted)
                    .accessibilityHidden(true)
                Text(expects)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !detail.isEmpty {
                Text(detail)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}

/// Coding and worker progress surface for a matter (highlights pi worktree branch, active status,
/// takeover state in Terminal / Claude app, latest notes/outcome, and PR/session link).
struct MatterCodingStrip: View {
    let agent: RegisteredAgent
    /// Its lease on the matter and last turn's outcome (`Matter.work`).
    let work: Matter.Work
    let isOwnerHolding: Bool
    let openLink: ((URL) -> Void)?

    private var statusLine: String {
        if let openIn = agent.sessionOpenIn {
            switch openIn {
            case .terminal: return "Open in Terminal on your computer"
            case .claudeApp: return "Open in Claude app"
            case .claudeCode: return "Open in Claude Code"
            case .unknown: return "Open outside Life"
            }
        }
        if isOwnerHolding { return "Paused while you're handling it" }
        switch work.lease {
        case .running: return "Working now"
        case .parked: return "Stopped"
        case .idle, .unknown: return "Between turns"
        }
    }

    private var isCodingWorktree: Bool {
        agent.runtimeName == .pi && agent.role == nil
    }

    private var detailText: String? {
        let primary = (work.lastResult ?? agent.outcome)?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let primary, !primary.isEmpty { return primary }
        let notes = agent.notes.trimmingCharacters(in: .whitespacesAndNewlines)
        return notes.isEmpty ? nil : notes
    }

    private var externalURL: URL? {
        guard let raw = agent.link, let url = URL(string: raw),
            let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https"
        else { return nil }
        return url
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.s) {
                Circle()
                    .fill(work.lease == .running && !isOwnerHolding ? Palette.ok : Palette.muted)
                    .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                    .accessibilityHidden(true)
                Text(agent.name ?? agent.title)
                    .font(.bodyStrong)
                    .foregroundStyle(Palette.fg)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Text(agent.runtimeName.name)
                    .font(.metaStrong)
                    .foregroundStyle(Palette.muted)
                    .padding(.horizontal, Metrics.Spacing.s)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .background(Palette.tint, in: .capsule)
            }

            Text(statusLine)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)

            if isCodingWorktree {
                Text("life/\(agent.id)")
                    .font(.codeInline)
                    .foregroundStyle(Palette.muted)
                    .padding(.horizontal, Metrics.Spacing.s)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
            }

            if let detailText {
                MarkdownView(text: detailText, paragraph: .body15)
            }

            if let externalURL, let openLink {
                Button {
                    openLink(externalURL)
                } label: {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Text(externalURL.host ?? "Open link")
                            .font(.heading)
                        Glyph(.open, size: 12)
                    }
                    .foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.m)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .background(Palette.tint, in: .capsule)
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}

/// What proved a closed matter's close, Life's own records unfolding in place; none on his word.
struct MatterProof: View {
    let closed: Matter.Closed
    @State private var isShown = false

    var body: some View {
        if closed.proof != .owner, !closed.refs.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                QuietChip(isShown ? "Hide what proved it" : "What proved it") { isShown.toggle() }
                if isShown {
                    ForEach(closed.refs, id: \.ref) { LinkUnfold(ref: $0.ref) }
                }
            }
        }
    }
}

/// Owner's messages in a matter's durable conversation (`matter.told`), rendered as calm right-aligned chat bubbles
/// matching the main thread's visual grammar.
struct MatterConversationList: View {
    let entries: [Matter.Told]
    let formatTime: (Date) -> String

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            ForEach(entries.indices, id: \.self) { i in
                let entry = entries[i]
                VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                    Text(entry.words)
                        .font(.body15)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, Metrics.Spacing.m)
                        .padding(.vertical, Metrics.Spacing.s)
                        .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.block))
                    let tag = entry.kind == "redraft" ? "Redraft · \(formatTime(entry.at))" : formatTime(entry.at)
                    Text(tag)
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }
}

/// One step in a matter's history: settled checkmark or quiet bullet, plain text, date + person, optional quote.
struct MatterStepRow: View {
    let step: MatterStep

    private var isDone: Bool { step.ending != nil }

    private var metaLine: String {
        let parts = [step.day, step.with?.name, step.when].compactMap { value -> String? in
            guard let value, !value.isEmpty else { return nil }
            return value
        }
        return parts.joined(separator: " · ")
    }

    private var quoteLine: String? {
        let q = step.quote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, q != step.text.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        return q
    }

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.s) {
            if isDone {
                Glyph(.tick, size: 13)
                    .foregroundStyle(Palette.ok)
                    .padding(.top, Metrics.Spacing.xs)
                    .accessibilityLabel("Done")
            } else {
                Circle()
                    .fill(Palette.fg)
                    .frame(width: 5, height: 5)
                    .padding(.top, Metrics.Spacing.s)
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(step.text)
                    .font(.body15)
                    .foregroundStyle(isDone ? Palette.muted : Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                if let quoteLine {
                    Text("“\(quoteLine)”")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !metaLine.isEmpty {
                    Text(metaLine)
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One piece of cited evidence on a matter: verbatim quote with quiet vertical bar, channel, and timestamp.
struct MatterEvidenceRow: View {
    let source: Matter.EvidenceSource
    let formatTime: (Date) -> String

    private var sourceMeta: String {
        let channel = source.channel.map { $0.capitalized }
        return [channel, formatTime(source.at)].compactMap(\.self).joined(separator: " · ")
    }

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            Capsule()
                .fill(Palette.muted)
                .frame(width: 2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if let quote = source.quote?.trimmingCharacters(in: .whitespacesAndNewlines), !quote.isEmpty {
                    Text("“\(quote)”")
                        .font(.body15)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text(source.sourceRef)
                        .font(.codeInline)
                        .foregroundStyle(Palette.fg)
                }
                if !sourceMeta.isEmpty {
                    Text(sourceMeta)
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
