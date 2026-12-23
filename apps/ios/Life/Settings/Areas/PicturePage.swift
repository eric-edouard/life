import LifeNavigation
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// What this page's "Ask for any change" is about (`SettingsPageView` sets it); nil: Settings as a whole.
    @Entry var settingsAsk: SettingsAsk?
    /// How many tiles stand beside each other on a Settings page: four across the Duo's side with no picture there.
    @Entry var settingsTileColumns = 2
}

/// How much larger a page's picture stands beside its choices than above them.
enum PicturePageZoom: CGFloat {
    case scene = 1.12
    /// One narrow thing, drawn whole (the pendant, the phone).
    case object = 1.42
}

/// A Settings page led by a picture. iPhone, and the Duo closed or upright: the picture above the choices. The Duo open
/// on its side: the title and the picture at the left, larger, the choices at the right, and the picture stays while
/// longer choices scroll. At accessibility sizes always one column.
///
/// A `lead` (the page's one selector) stands above the picture in one column, and over the choices beside it. A picture
/// draws at the size it has on an iPhone; the page alone makes it larger. While there is nothing to draw, the choices
/// take the whole width (`SettingsPageBody`).
struct PicturePage<Lead: View, Picture: View, Choices: View>: View {
    let title: String
    let subtitle: String?
    let zoom: PicturePageZoom
    private let lead: Lead
    private let picture: Picture
    private let choices: Choices
    @Environment(\.settingsAsk) private var ask

    init(
        title: String, subtitle: String? = nil, zoom: PicturePageZoom = .scene, @ViewBuilder lead: () -> Lead,
        @ViewBuilder picture: () -> Picture, @ViewBuilder choices: () -> Choices
    ) {
        (self.title, self.subtitle, self.zoom) = (title, subtitle, zoom)
        (self.lead, self.picture, self.choices) = (lead(), picture(), choices())
    }

    init(
        title: String, subtitle: String? = nil, zoom: PicturePageZoom = .scene, @ViewBuilder picture: () -> Picture,
        @ViewBuilder choices: () -> Choices
    ) where Lead == EmptyView {
        self.init(
            title: title, subtitle: subtitle, zoom: zoom, lead: { EmptyView() }, picture: picture, choices: choices)
    }

    var body: some View {
        SettingsPageBody(
            header: SettingsPageHeader(title: title, question: subtitle), ask: ask ?? .home, zoom: zoom.rawValue,
            lead: lead, picture: picture, choices: choices)
    }
}

/// The one body of every Settings page, with a picture or without. One view tree in every pose, so opening or turning
/// the Duo resets nothing.
struct SettingsPageBody<Lead: View, Picture: View, Choices: View>: View {
    let header: SettingsPageHeader
    var bar: String?
    let ask: SettingsAsk?
    var zoom: CGFloat = 1
    let lead: Lead
    let picture: Picture
    let choices: Choices

    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.dynamicTypeSize) private var size
    /// What the page shows at once, above the ask field, and the whole window, which the keyboard never changes.
    @State private var room = PageRoom()
    /// What the title and the picture measure, the picture before its zoom: sizes, which scrolling never changes.
    @State private var headerHeight: CGFloat = 0
    @State private var pictureHeight: CGFloat = 0

    /// The Duo open on its side.
    private var isSideways: Bool {
        !size.isAccessibilitySize
            && DuoCardLayout.isSplit(
                width: Double(room.window.width), height: Double(room.window.height),
                minWidth: Double(Metrics.duoSplitMinWidth), minHeight: Double(Metrics.duoSplitMinHeight))
    }

    private var hasPicture: Bool { Picture.self != EmptyView.self }
    /// A picture with nothing to choose beside it keeps one column, a wider one.
    private var isPictureAlone: Bool { hasPicture && Lead.self == EmptyView.self && Choices.self == EmptyView.self }
    private var hasColumns: Bool { isSideways && !isPictureAlone }

    private var trailing: CGFloat { isSideways && hasTrailingSideBar ? Metrics.Spacing.xs : Metrics.gutter }
    private var top: CGFloat { isSideways ? Metrics.Spacing.l : Metrics.Spacing.zero }
    private var bottom: CGFloat { isSideways ? Metrics.Spacing.l : Metrics.Spacing.xl }

    /// The ask field stands in the choices' column on every page, so it never jumps from one to the next.
    private var askColumn: AskColumn? {
        guard isSideways else { return nil }
        let width: CGFloat = room.shown.width - Metrics.gutter - trailing
        return AskColumn(width: PicturePageColumns.widths(in: width).choices, trailing: trailing)
    }

    var body: some View {
        let height: CGFloat = room.shown.height - top - bottom
        let staysInView =
            hasColumns
            && PicturePageColumns.isPictureStaying(
                header: headerHeight + Metrics.Spacing.l, picture: pictureHeight * zoom, in: height)
        ScrollView {
            SettingsPageLayout(
                hasColumns: hasColumns, height: height, column: isSideways ? 700 : 540 - 2 * Metrics.gutter,
                zoom: zoom, spacing: Metrics.Spacing.l, leadGap: Metrics.Spacing.xl, row: Metrics.Settings.row
            ) {
                header
                    .onGeometryChange(for: CGFloat.self, of: \.size.height) { headerHeight = $0 }
                    .staysInView(staysInView)
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { lead }
                    .frame(maxWidth: .infinity, alignment: .leading)
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { picture }
                    .onGeometryChange(for: CGFloat.self, of: \.size.height) { pictureHeight = $0 }
                    .scaleEffect(hasColumns ? zoom : 1, anchor: .topLeading)
                    .staysInView(staysInView)
                SettingsRows { choices }
                    .environment(\.settingsTileColumns, hasColumns && !hasPicture ? 4 : 2)
            }
            .coordinateSpace(.named("settingsPageContent"))
            .padding(.leading, Metrics.gutter)
            .padding(.trailing, trailing)
            .padding(.top, top)
            .padding(.bottom, bottom)
        }
        .scrollBounceBehavior(isSideways ? .basedOnSize : .automatic, axes: .vertical)
        .coordinateSpace(.named("settingsPage"))
        .onGeometryChange(for: PageRoom.self) { proxy in
            let insets = proxy.safeAreaInsets
            return PageRoom(
                shown: proxy.size,
                window: CGSize(
                    width: proxy.size.width + insets.leading + insets.trailing,
                    height: proxy.size.height + insets.top + insets.bottom))
        } action: {
            room = $0
        }
        .settingsPageChrome(
            title: header.title, bar: bar, ask: ask, askColumn: askColumn, titleStays: staysInView)
    }
}

nonisolated private struct PageRoom: Equatable, Sendable {
    var shown = CGSize.zero
    var window = CGSize.zero
}

extension View {
    /// Beside choices longer than the screen, this stays where it is while they scroll.
    fileprivate func staysInView(_ stays: Bool) -> some View {
        visualEffect { content, proxy in
            let page = proxy.frame(in: .named("settingsPage")).minY
            let own = proxy.frame(in: .named("settingsPageContent")).minY
            // How far the content's top has scrolled over the page's.
            return content.offset(y: stays ? max(0, own - page) : 0)
        }
    }
}

/// The title, the lead, the picture and the choices: one under the other, in two columns, or with no picture across the
/// page (`PicturePageColumns`), without ever changing which view is which.
private struct SettingsPageLayout: Layout {
    /// The Duo is on its side and there is something to choose.
    let hasColumns: Bool
    /// What the screen shows at once.
    let height: CGFloat
    /// One column's reading width.
    let column: CGFloat
    /// The picture's, beside the choices.
    let zoom: CGFloat
    /// Between the parts, and under the lead.
    let spacing: CGFloat
    let leadGap: CGFloat
    let row: CGFloat

    private struct Part {
        let origin: CGPoint
        let size: ProposedViewSize
    }

    private struct Page {
        var parts: [Part] = []
        var height: CGFloat = 0

        mutating func add(x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
            parts.append(Part(origin: CGPoint(x: x, y: y), size: ProposedViewSize(width: width, height: height)))
        }
    }

    private func page(in width: CGFloat, _ subviews: Subviews) -> Page {
        guard subviews.count == 4 else { return Page() }
        guard hasColumns else { return oneColumn(in: width, subviews) }
        let columns = PicturePageColumns.widths(in: width)
        let pictureWidth: CGFloat = columns.picture / zoom
        let picture: CGFloat = natural(subviews[2], pictureWidth)
        guard picture > 0 else { return withoutPicture(in: width, subviews) }

        let header: CGFloat = natural(subviews[0], columns.picture)
        let lead: CGFloat = natural(subviews[1], columns.choices)
        let choices: CGFloat = natural(subviews[3], columns.choices)
        let under: CGFloat = lead > 0 ? lead + leadGap : 0
        let tops = PicturePageColumns.tops(
            header: header + spacing, picture: picture * zoom, choices: under + choices, row: row, in: height)
        let right: CGFloat = width - columns.choices
        var page = Page(height: tops.height)
        page.add(x: 0, y: 0, width: columns.picture, height: header)
        page.add(x: right, y: tops.choices, width: columns.choices, height: lead)
        // At its own size: the page's `scaleEffect` draws it larger from this corner.
        page.add(x: 0, y: tops.picture, width: pictureWidth, height: picture)
        page.add(x: right, y: tops.choices + under, width: columns.choices, height: choices)
        return page
    }

    private func oneColumn(in width: CGFloat, _ subviews: Subviews) -> Page {
        let column: CGFloat = min(width, self.column)
        let left: CGFloat = (width - column) / 2
        var page = Page()
        var top: CGFloat = 0
        for (index, subview) in subviews.enumerated() {
            let height: CGFloat = natural(subview, column)
            page.add(x: left, y: top, width: column, height: height)
            // A part with nothing in it leaves no gap.
            guard height > 0 else { continue }
            page.height = top + height
            top = page.height + (index == 1 ? leadGap : spacing)
        }
        return page
    }

    private func withoutPicture(in width: CGFloat, _ subviews: Subviews) -> Page {
        let header: CGFloat = natural(subviews[0], width)
        let lead: CGFloat = natural(subviews[1], width)
        let choices: CGFloat = natural(subviews[3], width)
        let under: CGFloat = lead > 0 ? lead + leadGap : 0
        let top = PicturePageColumns.topWithoutPicture(
            header: header + spacing, choices: under + choices, row: row, in: height)
        var page = Page(height: max(height, top + under + choices))
        page.add(x: 0, y: 0, width: width, height: header)
        page.add(x: 0, y: top, width: width, height: lead)
        page.add(x: 0, y: top, width: PicturePageColumns.widths(in: width).picture / zoom, height: 0)
        page.add(x: 0, y: top + under, width: width, height: choices)
        return page
    }

    private func natural(_ subview: LayoutSubview, _ width: CGFloat) -> CGFloat {
        subview.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = max(0, proposal.width ?? column)
        return CGSize(width: width, height: page(in: width, subviews).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, part) in zip(subviews, page(in: bounds.width, subviews).parts) {
            subview.place(
                at: CGPoint(x: bounds.minX + part.origin.x, y: bounds.minY + part.origin.y), anchor: .topLeading,
                proposal: part.size)
        }
    }
}

extension View {
    /// A row or a card: where the page has the width for two, the next one stands beside it.
    func standsInPair() -> some View { layoutValue(key: StandsInPair.self, value: true) }
}

nonisolated private struct StandsInPair: LayoutValueKey {
    static let defaultValue = false
}

/// A page's choices, one under the other; across the Duo's side the rows (`standsInPair`) go two beside each other and
/// anything else keeps the whole width.
private struct SettingsRows: Layout {
    static var layoutProperties: LayoutProperties {
        var properties = LayoutProperties()
        properties.stackOrientation = .vertical
        return properties
    }

    private func frames(in width: CGFloat, _ subviews: Subviews) -> (frames: [CGRect], height: CGFloat) {
        let pair = PicturePageColumns.pairWidth(in: width)
        var frames: [CGRect] = []
        var top: CGFloat = 0
        /// The row waiting for one beside it: its height.
        var waiting: CGFloat?
        for subview in subviews {
            guard let pair, subview[StandsInPair.self] else {
                top += waiting ?? 0
                waiting = nil
                let height: CGFloat = subview.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
                frames.append(CGRect(x: 0, y: top, width: width, height: height))
                top += height
                continue
            }
            let height: CGFloat = subview.sizeThatFits(ProposedViewSize(width: pair, height: nil)).height
            if let first = waiting {
                frames.append(
                    CGRect(x: pair + PicturePageColumns.pairGap, y: top, width: pair, height: height))
                top += max(first, height)
                waiting = nil
            } else {
                frames.append(CGRect(x: 0, y: top, width: pair, height: height))
                waiting = height
            }
        }
        return (frames, top + (waiting ?? 0))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = max(0, proposal.width ?? 0)
        return CGSize(width: width, height: frames(in: width, subviews).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, frame) in zip(subviews, frames(in: bounds.width, subviews).frames) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), anchor: .topLeading,
                proposal: ProposedViewSize(frame.size))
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

    private struct PicturePageLeadSample: View {
        @State private var picked = 1

        var body: some View {
            PicturePage(title: "Picture page", subtitle: "What does it look like?") {
                ChoiceSelector(label: "Example", choices: [(1, "One"), (2, "Two")], selection: picked) { picked = $0 }
            } picture: {
                RoundedRectangle(cornerRadius: Metrics.Settings.tileRadius).fill(Palette.tint)
                    .aspectRatio(CGFloat(picked), contentMode: .fit)
            } choices: {
                SettingsRowButton(title: "A choice", detail: "What it is now") {}
                SettingsNoteLine(text: "The selector never moves as the picture changes.")
            }
            .inPreviewStack()
            .environment(OutsideThreadDoor())
        }
    }

    /// No picture: rows two beside each other across the Duo's side.
    private struct PlainPageSample: View {
        var rows = 5

        var body: some View {
            SettingsPageScaffold(title: "Plain page", question: "What is on it?", ask: .home) {
                ForEach(1...rows, id: \.self) { SettingsRowButton(title: "Choice \($0)", detail: "What it is now") {} }
                SettingsNoteLine(text: "A line across the page.")
            }
            .inPreviewStack()
            .environment(OutsideThreadDoor())
        }
    }

    #Preview("Plain page") { PlainPageSample() }
    #Preview("Plain page, Duo sideways", traits: .fixedLayout(width: 852, height: 786)) { PlainPageSample() }
    #Preview("Plain page, Duo sideways, long", traits: .fixedLayout(width: 852, height: 786)) {
        PlainPageSample(rows: 30)
    }
    #Preview("Picture page, selector") { PicturePageLeadSample() }
    #Preview("Picture page, selector, Duo sideways", traits: .fixedLayout(width: 852, height: 786)) {
        PicturePageLeadSample()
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
