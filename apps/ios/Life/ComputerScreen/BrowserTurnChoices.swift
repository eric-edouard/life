import LifeTransport
import LifeUI
import SwiftUI

/// The page's own list (`<select>`), as the phone draws one: titled, the chosen one ticked, and one tap chooses and
/// shuts it. Drawn on the page's cover, whose one way to open anything else is `OutsideThread`.
struct BrowserTurnList: View {
    let list: BrowserTurn.Select
    let choose: (Int) -> Void
    let close: () -> Void
    @State private var query = ""
    @FocusState private var isSearching: Bool

    private static let searchFrom = 12
    private static let tallest: CGFloat = 360

    var body: some View {
        BrowserTurnPanel(edge: .bottom, leave: close) {
            VStack(spacing: Metrics.Spacing.s) {
                HStack(spacing: Metrics.Spacing.s) {
                    Text(list.label.isEmpty ? "Choose" : list.label).font(.rowTitle).foregroundStyle(Palette.fg)
                        .accessibleLineLimit(2).accessibilityAddTraits(.isHeader)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button(GlanceCopy.close, action: close)
                        .buttonStyle(.pill(.quiet, size: .compact, isCompactWidth: true))
                        .keyboardShortcut(.cancelAction)
                }
                if list.options.count > Self.searchFrom {
                    TextField("Search", text: $query).font(.line).foregroundStyle(Palette.fg).focused($isSearching)
                        .autocorrectionDisabled()
                        .padding(.horizontal, Metrics.Spacing.m).frame(minHeight: Metrics.tapTarget)
                        .background(Palette.tint, in: .capsule)
                        .onTapGesture { isSearching = true }
                }
                ViewThatFits(in: .vertical) {
                    if options.count <= Self.searchFrom { VStack(spacing: 0) { rows } }
                    ScrollViewReader { scroll in
                        ScrollView { LazyVStack(spacing: 0) { rows } }
                            .onAppear { scroll.scrollTo(list.options.first(where: \.isSelected)?.id, anchor: .center) }
                    }
                }
                .frame(maxHeight: Self.tallest, alignment: .top)
            }
        }
        .accessibilityIdentifier(AID.browserTurnList)
    }

    private var options: [BrowserTurn.SelectOption] {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return words.isEmpty ? list.options : list.options.filter { $0.label.localizedCaseInsensitiveContains(words) }
    }

    private var rows: some View {
        ForEach(options) { option in
            Button {
                choose(option.index)
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    Text(option.label).font(option.isSelected ? .lineStrong : .line)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if option.isSelected { Glyph(.tick, size: Metrics.CompactTab.icon) }
                }
                .foregroundStyle(option.isDisabled ? Palette.muted : Palette.fg)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(option.isDisabled)
            .accessibilityAddTraits(option.isSelected ? .isSelected : [])
        }
    }
}

/// The page asks something before it goes on (`alert`, `confirm`, `prompt`, leaving it): its words, and his answer.
struct BrowserTurnDialog: View {
    let dialog: BrowserTurn.Dialog
    /// Who asks: the page's address.
    let site: String
    let answer: (_ accept: Bool, _ words: String?) -> Void
    @State private var words: String
    @FocusState private var isTyping: Bool

    init(
        dialog: BrowserTurn.Dialog, site: String, answer: @escaping (_ accept: Bool, _ words: String?) -> Void
    ) {
        (self.dialog, self.site, self.answer) = (dialog, site, answer)
        _words = State(initialValue: dialog.defaultPrompt ?? "")
    }

    private var isPrompt: Bool { dialog.type == "prompt" }
    private var isLeaving: Bool { dialog.type == "beforeunload" }

    var body: some View {
        BrowserTurnPanel(edge: .center, leave: nil) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                Text(site).font(.line).foregroundStyle(Palette.muted)
                ViewThatFits(in: .vertical) {
                    message
                    ScrollView { message }
                }
                if isPrompt {
                    TextField("", text: $words).font(.line).foregroundStyle(Palette.fg).focused($isTyping)
                        .padding(.horizontal, Metrics.Spacing.m).frame(minHeight: Metrics.tapTarget)
                        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
                        .onAppear { isTyping = true }
                }
                HStack(spacing: Metrics.Spacing.s) {
                    if dialog.type != "alert" {
                        Button(isLeaving ? "Stay" : PhoneCopy.cancel) { answer(false, nil) }
                            .buttonStyle(.pill(.quiet, size: .row))
                    }
                    Button(isLeaving ? "Leave" : "OK") { answer(true, isPrompt ? words : nil) }
                        .buttonStyle(.pill(.filled, size: .row))
                }
            }
        }
        .accessibilityIdentifier(AID.browserTurnDialog)
    }

    private var message: some View {
        Text(isLeaving ? "Leave this page?" : dialog.message).font(.lineStrong).foregroundStyle(Palette.fg)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// What the page asks over itself: a panel on a veil, which a tap beside it leaves when he may (`leave`).
private struct BrowserTurnPanel<Content: View>: View {
    let edge: Alignment
    let leave: (() -> Void)?
    @ViewBuilder let content: Content

    var body: some View {
        ZStack(alignment: edge) {
            Palette.bg.opacity(Metrics.Opacity.pageDim).ignoresSafeArea()
                .onTapGesture { leave?() }
                .accessibilityHidden(true)
            content.padding(Metrics.Spacing.l)
                .frame(maxWidth: BrowserTurnPage.widest)
                .background(Palette.sheet, in: .rect(cornerRadius: Metrics.Radius.pill, style: .continuous))
                .padding(Metrics.Spacing.s)
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .transition(.opacity)
    }
}
