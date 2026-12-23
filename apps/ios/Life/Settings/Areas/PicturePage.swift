import LifeNavigation
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// What this page's "Ask for any change" is about (`SettingsPageView` sets it); nil: Settings as a whole.
    @Entry var settingsAsk: SettingsAsk?
}

/// A Settings page led by a picture. iPhone, and the Duo closed or upright: the picture above the choices. The Duo open
/// on its side: the picture at the left, wider, the choices at the right, both around one middle, and the picture stays
/// while longer choices scroll. At accessibility sizes always one column. One view tree in every pose, so opening or
/// turning the Duo resets nothing.
///
/// A picture that can grow (an `aspectRatio`, a `maxHeight` of infinity) gets the whole room under the title beside its
/// choices; above them it draws at its natural height. A page with no choices (`EmptyView`) keeps one column.
struct PicturePage<Picture: View, Choices: View>: View {
    let title: String
    let subtitle: String?
    private let picture: Picture
    private let choices: Choices

    @Environment(\.settingsAsk) private var ask
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.dynamicTypeSize) private var size
    /// What the page shows at once, above the ask field, and the whole window, which the keyboard never changes.
    @State private var shown = CGSize.zero
    @State private var window = CGSize.zero
    @State private var pictureEnd: CGFloat = 0

    init(
        title: String, subtitle: String? = nil, @ViewBuilder picture: () -> Picture,
        @ViewBuilder choices: () -> Choices
    ) {
        (self.title, self.subtitle) = (title, subtitle)
        (self.picture, self.choices) = (picture(), choices())
    }

    private var isSplit: Bool {
        Choices.self != EmptyView.self && !size.isAccessibilitySize
            && DuoCardLayout.isSplit(
                width: Double(window.width), height: Double(window.height),
                minWidth: Double(Metrics.duoSplitMinWidth), minHeight: Double(Metrics.duoSplitMinHeight))
    }

    private var trailing: CGFloat { isSplit && hasTrailingSideBar ? Metrics.Spacing.xs : Metrics.gutter }
    private var top: CGFloat { isSplit ? Metrics.Spacing.l : Metrics.Spacing.zero }
    private var bottom: CGFloat { isSplit ? Metrics.Spacing.l : Metrics.Spacing.xl }

    private var choicesWidth: CGFloat? {
        guard isSplit else { return nil }
        return PicturePageColumns.widths(
            in: shown.width - Metrics.gutter - trailing, gap: Metrics.Spacing.xl,
            choicesMin: Metrics.Settings.choiceRoom
        ).choices
    }

    var body: some View {
        let height: CGFloat = shown.height - top - bottom
        let staysInView = isSplit && pictureEnd <= height
        ScrollView {
            PicturePageLayout(
                isSplit: isSplit, height: height, column: 540 - 2 * Metrics.gutter, spacing: Metrics.Spacing.l,
                gap: Metrics.Spacing.xl, choicesMin: Metrics.Settings.choiceRoom
            ) {
                SettingsPageHeader(title: title, question: subtitle)
                    .staysInView(staysInView)
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { picture }
                    .onGeometryChange(for: CGFloat.self) {
                        $0.frame(in: .named("picturePageContent")).maxY
                    } action: {
                        pictureEnd = $0
                    }
                    .staysInView(staysInView)
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { choices }
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .coordinateSpace(.named("picturePageContent"))
            .padding(.leading, Metrics.gutter)
            .padding(.trailing, trailing)
            .padding(.top, top)
            .padding(.bottom, bottom)
        }
        .scrollBounceBehavior(isSplit ? .basedOnSize : .automatic, axes: .vertical)
        .coordinateSpace(.named("picturePage"))
        .onGeometryChange(for: PageRoom.self) { proxy in
            let insets = proxy.safeAreaInsets
            return PageRoom(
                shown: proxy.size,
                window: CGSize(
                    width: proxy.size.width + insets.leading + insets.trailing,
                    height: proxy.size.height + insets.top + insets.bottom))
        } action: { room in
            (shown, window) = (room.shown, room.window)
        }
        .settingsPageChrome(
            title: title, ask: ask ?? .home, askColumn: choicesWidth.map { AskColumn(width: $0, trailing: trailing) },
            titleStays: staysInView)
    }
}

nonisolated private struct PageRoom: Equatable, Sendable {
    let shown: CGSize
    let window: CGSize
}

extension View {
    /// Beside choices longer than the screen, this stays where it is while they scroll.
    fileprivate func staysInView(_ stays: Bool) -> some View {
        visualEffect { content, proxy in
            let page = proxy.frame(in: .named("picturePage")).minY
            let own = proxy.frame(in: .named("picturePageContent")).minY
            // How far the content's top has scrolled over the page's.
            return content.offset(y: stays ? max(0, own - page) : 0)
        }
    }
}

/// The title, the picture and the choices, one under the other or in two columns (`PicturePageColumns`), without ever
/// changing which view is which.
private struct PicturePageLayout: Layout {
    let isSplit: Bool
    /// What the screen shows at once.
    let height: CGFloat
    /// One column's reading width, and the gap between its parts.
    let column: CGFloat
    let spacing: CGFloat
    /// Between the two columns, and the narrowest the choices go.
    let gap: CGFloat
    let choicesMin: CGFloat

    private struct Part {
        let origin: CGPoint
        let size: ProposedViewSize
    }

    private func parts(in width: CGFloat, _ subviews: Subviews) -> (parts: [Part], height: CGFloat) {
        guard subviews.count == 3 else { return ([], 0) }
        return isSplit ? split(in: width, subviews) : stacked(in: width, subviews)
    }

    private func stacked(in width: CGFloat, _ subviews: Subviews) -> (parts: [Part], height: CGFloat) {
        let column: CGFloat = min(width, self.column)
        let left: CGFloat = (width - column) / 2
        var top: CGFloat = 0
        var parts: [Part] = []
        for subview in subviews {
            let height = subview.sizeThatFits(ProposedViewSize(width: column, height: nil)).height
            parts.append(Part(origin: CGPoint(x: left, y: top), size: ProposedViewSize(width: column, height: height)))
            top += height + spacing
        }
        return (parts, top - spacing)
    }

    private func split(in width: CGFloat, _ subviews: Subviews) -> (parts: [Part], height: CGFloat) {
        let columns = PicturePageColumns.widths(in: width, gap: gap, choicesMin: choicesMin)
        let natural = ProposedViewSize(width: columns.picture, height: nil)
        let header: CGFloat = subviews[0].sizeThatFits(natural).height
        let under: CGFloat = header + spacing
        // Never less than its natural height: a picture taller than the room scrolls, it is not squeezed.
        let room: CGFloat = max(
            subviews[1].sizeThatFits(natural).height, PicturePageColumns.pictureRoom(under: under, in: height))
        let picture: CGFloat = subviews[1].sizeThatFits(ProposedViewSize(width: columns.picture, height: room)).height
        let choices: CGFloat = subviews[2].sizeThatFits(ProposedViewSize(width: columns.choices, height: nil)).height
        let tops = PicturePageColumns.tops(header: under, picture: picture, choices: choices, in: height)
        return (
            [
                Part(origin: .zero, size: ProposedViewSize(width: columns.picture, height: header)),
                Part(
                    origin: CGPoint(x: 0, y: tops.picture),
                    size: ProposedViewSize(width: columns.picture, height: room)),
                Part(
                    origin: CGPoint(x: width - columns.choices, y: tops.choices),
                    size: ProposedViewSize(width: columns.choices, height: choices)),
            ], tops.height
        )
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = max(0, proposal.width ?? column)
        return CGSize(width: width, height: parts(in: width, subviews).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, part) in zip(subviews, parts(in: bounds.width, subviews).parts) {
            subview.place(
                at: CGPoint(x: bounds.minX + part.origin.x, y: bounds.minY + part.origin.y), anchor: .topLeading,
                proposal: part.size)
        }
    }
}

#if DEBUG
    /// Plain blocks where a picture and its choices go; the switch and the counter show what a turn of the Duo keeps.
    private struct PicturePageSample: View {
        var rows = 4
        @State private var isOn = true
        @State private var taps = 0

        var body: some View {
            PicturePage(title: "Picture page", subtitle: "What does it look like?") {
                RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius).fill(Palette.tint)
                    .aspectRatio(1, contentMode: .fit)
                    .overlay { Text("Picture").font(.rowTitle).foregroundStyle(Palette.muted) }
            } choices: {
                RowSwitch(title: "Stays on", isOn: isOn) { isOn = $0 }
                ForEach(1...rows, id: \.self) { row in
                    SettingsRowButton(title: "Choice \(row)", detail: "Tapped \(taps) times") { taps += 1 }
                }
            }
            .inPreviewStack()
            .environment(OutsideThreadDoor())
        }
    }

    #Preview("Picture page") { PicturePageSample() }
    #Preview("Picture page, dark, long") { PicturePageSample(rows: 14).preferredColorScheme(.dark) }
    #Preview("Picture page, largest text") { PicturePageSample().dynamicTypeSize(.accessibility5) }
    #Preview("Picture page, Duo sideways", traits: .fixedLayout(width: 852, height: 786)) { PicturePageSample() }
    #Preview("Picture page, Duo sideways, long", traits: .fixedLayout(width: 852, height: 786)) {
        PicturePageSample(rows: 14)
    }
    #Preview("Picture page, Duo sideways, largest text", traits: .fixedLayout(width: 852, height: 786)) {
        PicturePageSample().dynamicTypeSize(.accessibility5)
    }
#endif
