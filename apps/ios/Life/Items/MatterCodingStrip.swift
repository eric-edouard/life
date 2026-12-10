import LifeWire
import LifeUI
import SwiftUI

struct MatterCodingStrip: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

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
        if isOwnerHolding { return "Paused while you’re handling it" }
        switch work.lease {
        case .running: return "Working now"
        case .parked: return GlanceCopy.stopped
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
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                Spacer(minLength: 0)
                Text(agent.runtimeName.name)
                    .font(.metaStrong)
                    .foregroundStyle(Palette.muted)
                    .padding(.horizontal, Metrics.Spacing.s)
                    .padding(.vertical, Metrics.Spacing.xs)
                    .pillFill(Palette.tint)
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
                    .pillFill(Palette.tint)
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .card(Palette.paper)
    }
}
