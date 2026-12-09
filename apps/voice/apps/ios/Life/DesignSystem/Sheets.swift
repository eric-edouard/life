import LifeUI
import SwiftUI

/// A sheet's top: its name, and its Close.
struct SheetHeader: View {
    /// `nil` for a sheet whose first line names itself (the pendant's big word is the state).
    var title: String?
    var color: Color = Palette.fg
    /// A sheet's heading; a screen shown in a sheet ("Settings") passes `.profileName`.
    var font: TypeStep = .profileName
    let close: () -> Void

    /// One head row inside the sheet: the title at the left, Close at the right. The stack's bar (`sheetStack()`) is
    /// hidden, so nothing sits above it.
    var body: some View {
        HStack {
            if let title { Text(title).font(font).foregroundStyle(color) }
            Spacer(minLength: 0)
            CloseButton(close: close)
        }
        .toolbar(.hidden, for: .navigationBar)
    }
}

extension View {
    /// A sheet on the one-scroll rule (decision 97): this view is the one scroll's content, at the gutter; `head` (its
    /// `SheetHeader`) sits in the top bar and `buttons` in the bottom bar (`sheetBars`), so nothing scrolls inside and
    /// the content's end scrolls clear of the buttons.
    func sheetScroll<Head: View, Buttons: View>(
        @ViewBuilder head: () -> Head, @ViewBuilder buttons: () -> Buttons
    ) -> some View {
        sheetScrolled.sheetBars(head: head, buttons: buttons)
    }

    /// `sheetScroll` with no buttons.
    func sheetScroll<Head: View>(@ViewBuilder head: () -> Head) -> some View {
        sheetScrolled.sheetBars(head: head)
    }

    /// A small sheet sized to what it shows, its scroll's content and bars, never a half-empty detent (UI review, 9 Dec);
    /// the system stops it at full height when it holds more. `.medium` until its first measure.
    func fittedSheet() -> some View { modifier(FittedSheet()) }

    private var sheetScrolled: some View {
        ScrollView {
            padding(.horizontal, Metrics.gutter).padding(.bottom, Metrics.Spacing.l)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    /// Every sheet's shell, the screens' own (decision 96): its head in the top bar and its buttons in the bottom bar,
    /// the scroll under both (this view holds it) softened at both edges by iOS's soft
    /// scroll edge, set on the sheet itself.
    func sheetBars<Head: View, Buttons: View>(
        @ViewBuilder head: () -> Head, @ViewBuilder buttons: () -> Buttons
    ) -> some View {
        let bottom = buttons().padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
        return sheetBars(head: head).safeAreaBar(edge: .bottom, spacing: 0) { bottom }
    }

    /// `sheetBars` with no buttons.
    func sheetBars<Head: View>(@ViewBuilder head: () -> Head) -> some View {
        // On the sheet's own fill, so what scrolls under the title never shows through it.
        let top = head().padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
            .background(Palette.sheet)
        return safeAreaBar(edge: .top, spacing: 0) { top }
            .scrollEdgeEffectStyle(.soft, for: .vertical)
    }
}

/// A sheet's Close: a flat `tile` circle with a thin x, without the system's glass and its rim (no borders).
private struct CloseButton: View {
    let close: () -> Void

    var body: some View {
        Button(role: .close, action: close) {
            Image(systemName: "xmark").font(.system(size: 17, weight: .light)).foregroundStyle(Palette.fg)
                .frame(width: 44, height: 44).background(Palette.tile, in: .circle)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Close")
    }
}

/// Native iOS Liquid Glass close button (`Button(role: .close)`), on iPhone Duo's right-side vertical rail and
/// top-trailing on regular iPhones.
struct CloseItem: ToolbarContent {
    let close: () -> Void

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) { Button(role: .close, action: close) }.prefersVerticalRail()
    }
}

extension ToolbarContent {
    /// On iPhone Duo's right-side vertical rail (`axisBehavior(.verticalPreferred)`, iOS 27.1); elsewhere as it is.
    @ToolbarContentBuilder func prefersVerticalRail() -> some ToolbarContent {
        if #available(iOS 27.1, *) { axisBehavior(.verticalPreferred) } else { self }
    }
}

extension View {
    /// A sheet in its own stack, for what it pushes and its Close (`CloseItem`) in the bar the system draws.
    func sheetStack() -> some View {
        NavigationStack { self }
    }
}

private struct FittedSheet: ViewModifier {
    @State private var height: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentSize.height + geometry.contentInsets.top + geometry.contentInsets.bottom
            } action: { _, height in
                self.height = height
            }
            .presentationDetents(height > 0 ? [.height(height)] : [.medium])
            .presentationDragIndicator(.visible)
            .presentationBackground(Palette.sheet)
    }
}
