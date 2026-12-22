import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// The one loading skeleton: full-screen Ask, Evidence, Matter and Profile pages and the Messaging tab's chat list while
/// their first read runs. It shows any already-known title or party at once, with redacted placeholders under it.
struct PageLoadingSkeleton: View {
    enum Kind {
        case ask, evidence
        /// The chat list's first load: plain rows' shapes (spec §10.2), as many as fit above the tab bar.
        case chatList
        case matter(title: String?)
        case profile(title: String?, party: Party?)
    }

    private static let statusDelay: Duration = .seconds(0.25)

    let kind: Kind
    var status: String? = nil
    @State private var showStatus = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let status, showStatus {
                HStack(spacing: Metrics.Spacing.xs) {
                    Spinner(size: .small)
                    Text(status)
                        .font(.threadCaption)
                        .foregroundStyle(Palette.muted)
                }
            }
            switch kind {
            case .ask:
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("Life’s question is opening").font(.profileName)
                    Text("What it asks and why, in a few lines of text, while Life reads it.").font(.threadBody)
                    TintPill(title: "Answer")
                }
                .redacted(reason: .placeholder)
            case .evidence:
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("Opening from your memory").font(.profileName)
                    Text("The details and context for this item are loading from Life right now.").font(.threadBody)
                    Text("A second line of reading context while your computer answers.").font(.threadBody)
                }
                .redacted(reason: .placeholder)
            case .chatList:
                ChatListSkeleton()
            case .matter(let title):
                if let title, !title.isEmpty {
                    Text(title)
                        .font(.profileName)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    Text("Opening this matter")
                        .font(.profileName)
                        .redacted(reason: .placeholder)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    Text("Who moves next and where things stand").font(.line)
                    Text("What this matter is about, its goal, and the latest steps from Life.").font(.threadBody)
                    Text("Loading recent context and open items.").font(.threadBody)
                }
                .redacted(reason: .placeholder)
            case .profile(let title, let party):
                VStack(spacing: Metrics.Spacing.s) {
                    if let party {
                        Face(party: party, size: Metrics.profileFace)
                        Text(party.name).font(.profileName).multilineTextAlignment(.center)
                        if let line = party.line {
                            Text(line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                        }
                    } else {
                        Circle()
                            .fill(Palette.tint)
                            .frame(width: Metrics.profileFace, height: Metrics.profileFace)
                        if let title, !title.isEmpty {
                            Text(title).font(.profileName).multilineTextAlignment(.center)
                        } else {
                            Text("Person Name")
                                .font(.profileName)
                                .redacted(reason: .placeholder)
                        }
                    }
                }
                .frame(maxWidth: .infinity)
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    Text("Where things stand with them and recent exchanges.").font(.threadBody)
                    Text("Open matters, details, and how to reach them.").font(.threadBody)
                }
                .redacted(reason: .placeholder)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(status ?? "Opening")
        .padding(.top, Metrics.Spacing.s)
        .task(id: status) { await revealStatus() }
    }

    private func revealStatus() async {
        showStatus = false
        guard status != nil else { return }
        do {
            try await Task.sleep(for: Self.statusDelay)
        } catch {
            return
        }
        guard !Task.isCancelled else { return }
        showStatus = true
    }
}

/// The chat list's first load: a plain disc and two bars a row, each row's bars their own length so they read as
/// loading, not as a list of the same chat. Every row the same quiet fill (`tint`, as the app's other quiet surfaces);
/// the whole list breathes slowly so a long load never looks frozen; under Reduce Motion it stays still.
private struct ChatListSkeleton: View {
    /// Each row's title and preview bar, as a share of the text column: 6 rows fit above the tab bar on any iPhone.
    private static let rows: [(title: CGFloat, preview: CGFloat)] = [
        (0.42, 0.86), (0.58, 0.64), (0.34, 0.92), (0.5, 0.72), (0.38, 0.8), (0.54, 0.6),
    ]
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isDim = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ForEach(Array(Self.rows.enumerated()), id: \.offset) { _, row in
                shapes(row).foregroundStyle(Palette.tint).padding(.vertical, Metrics.Spacing.s)
            }
        }
        .opacity(isDim && !reduceMotion ? 0.6 : 1)
        .animation(reduceMotion ? nil : Motion.breath, value: isDim)
        .onAppear { isDim = true }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading your chats")
    }

    private func shapes(_ row: (title: CGFloat, preview: CGFloat)) -> some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            Circle().frame(width: Metrics.Chat.rowFace, height: Metrics.Chat.rowFace)
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                bar(row.title)
                bar(row.preview)
            }
            .padding(.top, Metrics.Spacing.xs)
        }
    }

    private func bar(_ share: CGFloat) -> some View {
        Color.clear.pillFill(.foreground).frame(height: Metrics.Spacing.m)
            .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in width * share * 0.7 }
    }
}
