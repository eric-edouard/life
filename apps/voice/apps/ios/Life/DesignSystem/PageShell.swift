import LifeConnector
import LifeUI
import SwiftUI
import UIKit

extension EnvironmentValues {
    /// The system bar stands on the right (iPhone Duo): the thread and pages end near it, as the ask field does.
    @Entry var hasTrailingSideBar = false
}

/// The scroll of a page pushed over the thread (Asks, Matters, People): full-bleed, so its content glides behind the
/// system's top bar and the persistent `AskField` (`.scrollEdgeEffectStyle(.soft, for: .vertical)`).
struct PageShell<Content: View>: View {
    var trailingLabel: String?
    @ViewBuilder var content: () -> Content
    @State private var position = ScrollPosition()
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar

    init(
        trailingLabel: String? = nil,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.trailingLabel = trailingLabel
        self.content = content
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let trailingLabel, !trailingLabel.isEmpty {
                    Text(trailingLabel)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }
                content()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, hasTrailingSideBar ? Metrics.Spacing.xs : Metrics.Spacing.l)
            .padding(.top, Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.l)
        }
        // Even a short page drags, so a drag down pulls the keyboard away, as on the thread.
        .scrollBounceBehavior(.always, axes: .vertical)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.interactively)
        .scrollPosition($position)
        .scrollsToBottomWithKeyboard($position)
    }
}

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

    let kind: Kind

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            switch kind {
            case .ask:
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("Life's question is opening").font(.profileName)
                    Text("What it asks and why, in a few lines of text, while Life reads it.").font(.threadBody)
                    TintPill(title: "Answer")
                }
                .redacted(reason: .placeholder)
            case .evidence:
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("Opening from your memory").font(.profileName)
                    Text("The details and context for this item are loading from Life right now.").font(.threadBody)
                    Text("A second line of reading context while your Mac answers.").font(.threadBody)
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
        .accessibilityLabel("Opening")
        .padding(.top, Metrics.Spacing.s)
    }
}

/// Shared unreachable or failed notice with a quiet retry button, used across full-screen pages (`Ask`, `Matter`,
/// `Profile`) when a read could not finish.
struct PageLoadNotice: View {
    let title: String
    var message: String? = nil
    var isDisabled = false
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            NoticeBlock(title: title, message: message)
            Button("Try again", action: retry)
                .buttonStyle(.pill(.quiet))
                .disabled(isDisabled)
        }
        .padding(.top, Metrics.Spacing.xl)
    }

    static func unreachable(isDisabled: Bool = false, retry: @escaping () -> Void) -> Self {
        Self(
            title: "Can’t reach your Mac",
            message: "It’ll open once your Mac answers.",
            isDisabled: isDisabled,
            retry: retry
        )
    }

    static func failed(
        _ message: String = "Life didn't open it.", isDisabled: Bool = false, retry: @escaping () -> Void
    )
        -> Self
    {
        Self(title: "Couldn’t open", message: message, isDisabled: isDisabled, retry: retry)
    }
}

extension EnvironmentValues {
    /// Whether this layer (the thread, or one pushed page) is the one on top: the thread and every page stay mounted
    /// together, so a screen-wide event acts only on the top one.
    @Entry var isTopLayer = true
    /// The id of the pushed page this view is drawn in (`OutsideThreadDoor.Shown`): its files live as long as it does
    /// (`PageTempFiles`). Nil in the thread.
    @Entry var pageID: UUID?
    /// Whether this view is drawn in the thread itself, not in a page pushed over it.
    @Entry var isInThread = false
    /// The thread's namespace for the system zoom: a page grows from the row tapped to open it.
    @Entry var pageZoom: Namespace.ID?
}

extension View {
    /// What a page grows from when it opens and shrinks back into (`OutsideThreadDoor.open`'s `zoomFrom`, the same
    /// id); the system draws both. The id is the view's own (`zoomID`), so a ref shown on two layers never clashes.
    func pageZoomSource(_ id: String) -> some View { modifier(PageZoomSource(id: id)) }
}

/// A zoom source's id: the view's own scope (a `@State` UUID) and what it opens.
func zoomID(_ scope: UUID, _ what: String = "") -> String {
    "\(scope)/\(what)"
}

private struct PageZoomSource: ViewModifier {
    let id: String
    @Environment(\.pageZoom) private var namespace

    func body(content: Content) -> some View {
        if let namespace { content.matchedTransitionSource(id: id, in: namespace) } else { content }
    }
}

extension View {
    /// When the keyboard opens while he reads the end, the top layer's end (the newest lines, a page's buttons) rides
    /// up with it; scrolled back to earlier lines, nothing moves.
    func scrollsToBottomWithKeyboard(_ position: Binding<ScrollPosition>) -> some View {
        modifier(ScrollsToBottomWithKeyboard(position: position))
    }

}

/// The scroll's bottom edge: its visible height, the offset that shows the end, and whether he reads it.
private struct ScrollBottom: Equatable {
    var height: CGFloat
    var end: CGFloat
    var isNear: Bool
}

private struct ScrollsToBottomWithKeyboard: ViewModifier {
    @Binding var position: ScrollPosition
    @Environment(\.isTopLayer) private var isTopLayer
    /// Whether he was reading the end before the keyboard came.
    @State private var isNear = true
    /// While the keyboard opens over the end he was reading: the end rides up with it.
    @State private var isFollowing = false
    /// The end the ride is headed to, once it has started.
    @State private var ride: CGFloat?

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: ScrollBottom.self) { geometry in
                // `scrollTo(y:)` counts from the content's top; `contentOffset` from above the top inset.
                let end = max(0, geometry.contentSize.height - geometry.containerSize.height)
                return ScrollBottom(
                    height: geometry.containerSize.height, end: end,
                    isNear: geometry.contentOffset.y + geometry.contentInsets.top >= end - geometry.containerSize.height
                        / 4)
            } action: { old, new in
                // The keyboard's part of the inset lands in one step the system animates: one ride on its curve. The
                // composer's part comes frame by frame; retargeting each frame would stall it, so it joins at the end.
                if isFollowing {
                    if ride == nil { Motion.animate(Motion.keyboard) { position.scrollTo(y: new.end) } }
                    ride = new.end
                } else if new.height >= old.height {
                    // Not as the height shrinks: the keyboard shrinks it a frame before its notice and the inset come.
                    isNear = new.isNear
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                isFollowing = isTopLayer && isNear
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                if let ride { Motion.animate(Motion.standard) { position.scrollTo(y: ride) } }
                (isFollowing, ride) = (false, nil)
            }
            // Gone before it finished showing: no ride left to finish.
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                (isFollowing, ride) = (false, nil)
            }
    }
}

/// The chat list's first load: a plain disc and two bars a row, each row's bars their own length so they read as
/// loading, not as a list of the same chat. A slow shimmer runs down them; under Reduce Motion they stay still.
private struct ChatListSkeleton: View {
    /// Each row's title and preview bar, as a share of the text column: 6 rows fit above the tab bar on any iPhone.
    private static let rows: [(title: CGFloat, preview: CGFloat)] = [
        (0.42, 0.86), (0.58, 0.64), (0.34, 0.92), (0.5, 0.72), (0.38, 0.8), (0.54, 0.6),
    ]
    /// One pass of the shimmer down the rows, in seconds.
    private static let period = 1.6
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(Array(Self.rows.enumerated()), id: \.offset) { i, row in
                    let wave = reduceMotion ? 0 : (sin(t * 2 * .pi / Self.period - Double(i) * 0.6) + 1) / 2
                    // The shimmer only lightens: the shapes never drop under the placeholder's contrast.
                    shapes(row).foregroundStyle(Palette.placeholder)
                        .overlay { shapes(row).foregroundStyle(Palette.tint).opacity(wave) }
                        .padding(.vertical, Metrics.Spacing.s)
                }
            }
        }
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
        Capsule().frame(height: Metrics.Spacing.m)
            .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in width * share * 0.7 }
    }
}
