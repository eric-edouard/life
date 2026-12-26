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
            clearClose(close)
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
    /// the system stops it at full height when it holds more. `.medium` until its first measure. Pass `expands: true`
    /// while a keyboard-driven stage is active so the sheet uses `.large` instead of a cramped fixed height.
    func fittedSheet(expands: Bool = false) -> some View { modifier(FittedSheet(expands: expands)) }

    private var sheetScrolled: some View {
        ScrollView {
            padding(.horizontal, Metrics.gutter).padding(.bottom, Metrics.Spacing.l)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.interactively)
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
        let top = head().padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
        return safeAreaBar(edge: .top, spacing: 0) { top }
            .scrollEdgeEffectStyle(.soft, for: .vertical)
    }
}

/// A bar's Close: a clear `clearClose` top-trailing on regular iPhones; on iPhone Duo's right-side vertical rail the system's
/// own (`Button(role: .close)`), which the rail sizes itself.
struct CloseItem: ToolbarContent {
    let close: () -> Void
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar

    /// Outermost, whatever a page adds beside it.
    private static var last: ToolbarItemPlacement {
        if #available(iOS 27.0, *) { .topBarPinnedTrailing } else { .topBarTrailing }
    }

    var body: some ToolbarContent {
        if hasTrailingSideBar {
            ToolbarItem(placement: Self.last) { Button(role: .close, action: close) }.prefersVerticalRail()
        } else {
            ToolbarItem(placement: Self.last) {
                clearClose(close)
            }
            .sharedBackgroundVisibility(.hidden)
        }
    }
}

extension ToolbarContent {
    /// On iPhone Duo's right-side vertical rail (`axisBehavior(.verticalPreferred)`, iOS 27.1); elsewhere as it is.
    @ToolbarContentBuilder func prefersVerticalRail() -> some ToolbarContent {
        if #available(iOS 27.1, *) { axisBehavior(.verticalPreferred) } else { self }
    }
}

extension View {
    /// Keeps the native navigation bar stationary and visible across scroll direction changes on iOS 27+.
    @ViewBuilder func stationaryNavigationBar() -> some View {
        if #available(iOS 27.0, *) {
            toolbarMinimizationBehavior(.never, for: .navigationBar)
        } else {
            self
        }
    }
}

private struct FittedSheet: ViewModifier {
    var expands = false
    @State private var height: CGFloat = 0
    @State private var isKeyboardShown = false

    private static var homeIndicator: CGFloat {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets
            .bottom ?? 0
    }

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                geometry.contentSize.height + geometry.contentInsets.top + geometry.contentInsets.bottom
            } action: { _, height in
                // A detent's height stops above the home indicator, which iOS adds itself: counted once.
                self.height = height - Self.homeIndicator
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                isKeyboardShown = true
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                isKeyboardShown = false
            }
            .presentationDetents(expands || isKeyboardShown ? [.large] : height > 0 ? [.height(height)] : [.medium])
            .presentationDragIndicator(.visible)
            .presentationBackground(Palette.raised)
    }
}

/// A sheet's round Close in the bars' clear glass (`Glass.bar`): the system draws its own frosted, with no way to change it
/// (owner, 17 Dec 2026).
/// The ✕'s size in its circle.
private let clearCloseMark: CGFloat = 24

private func clearClose(_ close: @escaping () -> Void) -> some View {
    Button(action: close) {
        Glyph(.close, size: clearCloseMark)
            .foregroundStyle(Palette.fg)
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .glassEffect(.bar.interactive(), in: .circle)
            .contentShape(.circle)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(GlanceCopy.close)
    .accessibilityShowsLargeContentViewer {
        Label {
            Text(GlanceCopy.close)
        } icon: {
            Glyph(.close)
        }
    }
}
