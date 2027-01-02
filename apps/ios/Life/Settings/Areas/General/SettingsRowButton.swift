import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One row that opens something: its name, what it is now, a chevron. It spans the page, its words on the gutter.
struct SettingsRowButton: View {
    let title: String
    var detail: String?
    /// What it is now needs him.
    var isFlagged = false
    var detailColor: Color?
    var tile: ProductTile?
    var mark: Glyph.Mark?
    var id: String?
    private let zoomKey: String?
    private let open: (String?) -> Void
    @State private var zoomScope = UUID()

    init(
        title: String, detail: String? = nil, isFlagged: Bool = false, tile: ProductTile? = nil,
        mark: Glyph.Mark? = nil, id: String? = nil,
        open: @escaping () -> Void
    ) {
        (self.title, self.detail, self.isFlagged, self.tile, self.mark, self.id, self.zoomKey) =
            (title, detail, isFlagged, tile, mark, id, nil)
        self.open = { _ in open() }
    }

    /// A row that opens a pushed page or sheet with native source zoom: registers its own unique `pageZoomSource` and
    /// passes that source ID to `open`.
    init(
        title: String, detail: String? = nil, isFlagged: Bool = false, tile: ProductTile? = nil,
        mark: Glyph.Mark? = nil, id: String? = nil,
        detailColor: Color? = nil, zooming open: @escaping (_ zoomFrom: String) -> Void
    ) {
        (self.title, self.detail, self.isFlagged, self.tile, self.mark, self.id, self.zoomKey) =
            (title, detail, isFlagged, tile, mark, id, id ?? title)
        self.detailColor = detailColor
        self.open = { if let source = $0 { open(source) } }
    }

    var body: some View {
        let source = zoomKey.map { zoomID(zoomScope, $0) }
        Button {
            open(source)
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                tile
                if let mark {
                    Glyph(mark, size: 22).foregroundStyle(Palette.fg).frame(width: Metrics.Settings.rowTile)
                        .accessibilityHidden(true)
                }
                SettingsRowWords(title: title, detail: detail, isFlagged: isFlagged, detailColor: detailColor)
                    .frame(maxWidth: .infinity, alignment: .leading)
                RowValue()
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .identified(id)
        .pageZoomSource(source)
    }
}

/// A group's name over its rows.
struct SettingsGroupTitle: View {
    let title: String
    /// Right under the page's own title, which already leaves the room.
    var isFirst = false

    var body: some View {
        Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            .frame(maxWidth: .infinity, minHeight: isFirst ? nil : Metrics.tapTarget, alignment: .bottomLeading)
            .padding(.top, isFirst ? Metrics.Spacing.zero : Metrics.Spacing.s)
            .padding(.bottom, Metrics.Spacing.xs)
            .accessibilityAddTraits(.isHeader)
    }
}

/// What a page has to say once, centred and quiet.
struct SettingsAside: View {
    let text: String

    var body: some View {
        SettingsNoteLine(text: text).padding(.vertical, Metrics.Spacing.l)
    }
}

/// A quiet centred line inside a page.
struct SettingsNoteLine: View {
    let text: String

    var body: some View {
        Balanced {
            Text(text).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }
}

/// Over what the computer last said, while it can't be reached: old facts never read as now.
struct LastKnownLine: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        if reachability.isOutOfReach, settings.value != nil {
            SettingsNoteLine(text: "Last known, from before the connection was lost.")
                .padding(.bottom, Metrics.Spacing.m)
        }
    }
}

/// A centred caption's lines made even: the narrowest width that takes no more lines, so no word sits alone.
struct Balanced: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let text = subviews.first else { return .zero }
        return text.sizeThatFits(.init(width: width(of: text, in: proposal.width), height: nil))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(
            at: CGPoint(x: bounds.midX, y: bounds.minY), anchor: .top,
            proposal: .init(width: bounds.width, height: nil))
    }

    private func width(of text: LayoutSubview, in offered: CGFloat?) -> CGFloat? {
        guard let offered, offered.isFinite else { return offered }
        let height = text.sizeThatFits(.init(width: offered, height: nil)).height
        var (narrow, wide): (CGFloat, CGFloat) = (0, offered)
        while wide - narrow > 1 {
            let middle = (narrow + wide) / 2
            if text.sizeThatFits(.init(width: middle, height: nil)).height > height {
                narrow = middle
            } else {
                wide = middle
            }
        }
        return wide
    }
}
