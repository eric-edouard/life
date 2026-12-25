import LifeSettingsCore
import LifeWire
import SwiftUI

/// The sizes and type each app draws today's screen with, from its own tokens.
public struct ScreenTodayLook {
    public var line, strong, caption: Font
    public var tight, small, medium, large: CGFloat
    public var control, icon, titleIcon: CGFloat
    /// The app's own spinner, drawn in the colour around it.
    public var spinner: AnyView

    public init(
        line: Font, strong: Font, caption: Font, tight: CGFloat, small: CGFloat, medium: CGFloat, large: CGFloat,
        control: CGFloat, icon: CGFloat, titleIcon: CGFloat, spinner: some View
    ) {
        (self.line, self.strong, self.caption) = (line, strong, caption)
        (self.tight, self.small, self.medium, self.large) = (tight, small, medium, large)
        (self.control, self.icon, self.titleIcon) = (control, icon, titleIcon)
        self.spinner = AnyView(spinner)
    }
}

/// Today on his computer's screen: each window a mark on his day, a time to forget, and the apps Life reads. The Mac's
/// panel and the phone's page draw this one, each under its own title and switch.
public struct ScreenTodayView<Icon: View>: View {
    private let store: ScreenTodayStore
    private let look: ScreenTodayLook
    private let computer: String
    private let isWindows: Bool
    /// Life isn't reading now: what is there stays, quieter.
    private let isQuiet: Bool
    /// He can't reach his computer: what he sees stays, and nothing can be asked of it.
    private let isOff: Bool
    private let excludeOther: () -> Void
    private let icon: (_ app: String, _ name: String, _ size: CGFloat) -> Icon
    @Environment(\.settingsTheme) private var theme
    @Environment(\.accessibilityReduceMotion) private var isStill
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showsAll = false

    /// `computer` is what this app calls it. `isWindows`: it has no Safari to warn about.
    public init(
        store: ScreenTodayStore, look: ScreenTodayLook, computer: String, isWindows: Bool = false,
        isQuiet: Bool = false, isOff: Bool = false,
        excludeOther: @escaping () -> Void,
        @ViewBuilder icon: @escaping (_ app: String, _ name: String, _ size: CGFloat) -> Icon
    ) {
        (self.store, self.look, self.computer, self.isWindows) = (store, look, computer, isWindows)
        (self.isQuiet, self.isOff, self.excludeOther, self.icon) = (isQuiet, isOff, excludeOther, icon)
    }

    public var body: some View {
        Group {
            if let today = store.today {
                VStack(alignment: .leading, spacing: look.large) {
                    day(today)
                    if !today.marks.isEmpty || store.forgetting == .done { forget(today) }
                    apps(today)
                    kept
                }
            } else if store.isAway || isOff {
                VStack(alignment: .leading, spacing: look.tight) {
                    Text("Your \(computer) isn’t answering").font(look.strong).foregroundStyle(theme.fg)
                    Text("This page fills in by itself when it’s back.").font(look.line).foregroundStyle(theme.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                look.spinner.foregroundStyle(theme.muted).frame(maxWidth: .infinity).padding(look.large)
                    .accessibilityLabel("Loading")
            }
        }
        .animation(isStill ? nil : .smooth(duration: 0.3), value: store.start)
        .animation(isStill ? nil : .smooth(duration: 0.3), value: store.forgetting)
        .animation(isStill ? nil : .smooth(duration: 0.3), value: store.today)
        .onChange(of: store.span) { showsAll = false }
    }

    // MARK: - His day

    @ViewBuilder private func day(_ today: ScreenToday) -> some View {
        let strip = today.strip(now: store.time)
        VStack(alignment: .leading, spacing: look.small) {
            ScreenDayStrip(
                strip: strip, marks: today.marks, start: store.forgetting == .done ? nil : store.start, look: look,
                isQuiet: isQuiet)
            if today.marks.isEmpty {
                Text("Each window you use leaves a mark here.").font(look.line).foregroundStyle(theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: - Forgetting

    private func forget(_ today: ScreenToday) -> some View {
        VStack(alignment: .leading, spacing: look.medium) {
            title("Forget recent screen")
            HStack(spacing: 0) {
                ForEach(ScreenToday.Span.allCases, id: \.self) { span in
                    let isPicked = store.span == span
                    Button {
                        store.choose(span)
                    } label: {
                        Text(span.words).font(look.strong).foregroundStyle(isPicked ? theme.bg : theme.fg)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity, minHeight: look.control)
                            .background(isPicked ? theme.fg : .clear, in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isPicked ? .isSelected : [])
                }
            }
            .padding(look.tight)
            .background(theme.tint, in: Capsule())
            .disabled(store.forgetting == .running)
            if let span = store.span { chosen(span) }
        }
    }

    @ViewBuilder private func chosen(_ span: ScreenToday.Span) -> some View {
        let going = store.chosen
        if store.forgetting == .done {
            Label("Forgotten", systemImage: "checkmark").font(look.strong).foregroundStyle(theme.ok)
                .frame(maxWidth: .infinity, minHeight: look.control)
        } else if going.isEmpty {
            Text(span.nothingWords).font(look.line).foregroundStyle(theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            VStack(alignment: .leading, spacing: look.small) {
                ForEach(Array(going.prefix(showsAll ? going.count : Self.shown).enumerated()), id: \.offset) {
                    _, mark in
                    HStack(spacing: look.medium) {
                        icon(mark.app, mark.appName, look.titleIcon)
                        Text(mark.title.isEmpty ? mark.appName : mark.title).lineLimit(titleLines)
                            .foregroundStyle(theme.fg)
                        Spacer(minLength: 0)
                        Text(mark.at, format: .dateTime.hour().minute()).monospacedDigit().foregroundStyle(theme.muted)
                            .fixedSize()
                    }
                    .font(look.line)
                    .accessibilityElement(children: .combine)
                }
                if !showsAll, going.count > Self.shown {
                    Button("Show all \(going.count)") { showsAll = true }
                        .buttonStyle(.plain).font(look.strong).foregroundStyle(theme.muted)
                        .frame(minHeight: look.control)
                }
            }
            if store.forgetting == .unsure {
                Text("Your \(computer) didn’t answer, so Life can’t tell if they’re gone. Trying again is safe.")
                    .font(look.line).foregroundStyle(theme.flag).fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: look.small) {
                Button {
                    Task { await store.forget() }
                } label: {
                    HStack(spacing: look.small) {
                        if store.forgetting == .running { look.spinner }
                        Text(forgetWords(going.count))
                    }
                    .font(look.strong).foregroundStyle(store.forgetting == .running ? theme.fg : theme.bg)
                    .frame(maxWidth: .infinity, minHeight: look.control + look.small)
                    .background(store.forgetting == .running ? theme.tint : theme.fg, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain).disabled(store.forgetting == .running || isOff)
                .accessibilityIdentifier("screenToday.forget")
                Text("You can’t undo this.").font(look.caption).foregroundStyle(theme.muted)
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func forgetWords(_ count: Int) -> String {
        switch store.forgetting {
        case .running: "Forgetting…"
        case .unsure: "Try again"
        case .idle, .done: "Forget \(ScreenToday.windows(count))"
        }
    }

    /// A list of windows and a grid of apps keep their shape at ordinary sizes, and give large text its room.
    private var titleLines: Int { typeSize.isAccessibilitySize ? 3 : 1 }
    private var nameLines: Int { typeSize.isAccessibilitySize ? 2 : 1 }

    /// Titles listed before "Show all": enough to recognise what goes, with the button still in view.
    private static var shown: Int { 6 }

    // MARK: - Apps

    private func apps(_ today: ScreenToday) -> some View {
        VStack(alignment: .leading, spacing: look.medium) {
            title("Apps Life reads")
            LazyVGrid(
                columns: Array(
                    repeating: GridItem(.flexible(), spacing: look.tight, alignment: .top),
                    count: typeSize.isAccessibilitySize ? 2 : 4),
                spacing: look.medium
            ) {
                ForEach(today.apps) { app in
                    tile(name: app.name, state: app.isExcluded ? "Excluded" : nil) {
                        Task { await store.toggle(app) }
                    } picture: {
                        icon(app.app, app.name, look.icon).opacity(app.isExcluded ? 0.35 : 1)
                            .overlay(alignment: .topTrailing) {
                                if app.isExcluded {
                                    Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                                        .foregroundStyle(theme.bg, theme.fg)
                                        .accessibilityHidden(true)
                                }
                            }
                            .opacity(store.saving == app.id ? 0.5 : 1)
                    }
                    .accessibilityHint(app.isExcluded ? "Life reads it again" : "Life stops reading it")
                }
                tile(name: "Other app", state: nil, act: excludeOther) {
                    Image(systemName: "plus").accessibilityHidden(true).font(look.strong).foregroundStyle(theme.fg)
                        .frame(width: look.icon, height: look.icon)
                        .background(
                            theme.tint, in: RoundedRectangle(cornerRadius: look.icon * 0.27, style: .continuous))
                }
            }
            .disabled(store.saving != nil || isOff)
            if let problem = store.problem {
                Text(problem).font(look.line).foregroundStyle(theme.flag).fixedSize(horizontal: false, vertical: true)
            }
            Text("Tap an app to exclude it.").font(look.caption).foregroundStyle(theme.muted)
        }
    }

    private func tile(
        name: String, state: String?, act: @escaping () -> Void, @ViewBuilder picture: () -> some View
    ) -> some View {
        Button(action: act) {
            VStack(spacing: look.tight) {
                picture().padding(.bottom, look.tight)
                Text(name).font(look.caption).foregroundStyle(state == nil ? theme.fg : theme.muted)
                    .lineLimit(nameLines)
                if let state { Text(state).font(look.caption).foregroundStyle(theme.muted) }
            }
            .frame(maxWidth: .infinity, alignment: .top)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    // MARK: - What is never kept

    private var kept: some View {
        VStack(alignment: .leading, spacing: look.medium) {
            VStack(alignment: .leading, spacing: look.tight) {
                title("Always skipped")
                Text(
                    "Password managers and private windows."
                        + (isWindows
                            ? "" : " Safari’s private windows can slip through: exclude Safari to be sure.")
                )
                .font(look.line).foregroundStyle(theme.muted)
            }
            Text(
                "Words only, never pictures. They stay on your \(computer). Only your AI reads them, to answer you."
            )
            .font(look.caption).foregroundStyle(theme.muted)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func title(_ words: String) -> some View {
        Text(words).font(look.strong).foregroundStyle(theme.fg).accessibilityAddTraits(.isHeader)
    }
}

/// His day so far: a mark for each window, those he would forget shrunk under a band.
private struct ScreenDayStrip: View {
    let strip: ScreenStrip
    let marks: [ScreenToday.Mark]
    /// Where what he forgets starts; nil while he chose no time.
    let start: Date?
    let look: ScreenTodayLook
    let isQuiet: Bool
    @Environment(\.settingsTheme) private var theme

    /// One mark's room on the narrowest page: windows closer than that share one.
    private static let places = 56
    private static let height: CGFloat = 74
    private static let line: CGFloat = 4
    private static let mark = CGSize(width: 6, height: 56)

    private struct Drawn: Identifiable {
        let id: Int
        let isGoing: Bool
    }

    private var drawn: [Drawn] {
        // Newest first: the last one written over a place is its oldest, so a place is only shrunk when all of it goes.
        var places: [Int: Bool] = [:]
        for one in marks {
            places[Int((strip.place(of: one.at) * Double(Self.places)).rounded(.down))] =
                start.map { one.at >= $0 } ?? false
        }
        return places.sorted { $0.key < $1.key }.map { Drawn(id: $0.key, isGoing: $0.value) }
    }

    var body: some View {
        VStack(spacing: look.tight) {
            GeometryReader { space in
                let width = space.size.width - Self.mark.width
                ZStack(alignment: .leading) {
                    Capsule().fill(theme.tint).frame(height: Self.line)
                    if let start {
                        let from = strip.place(of: start) * width
                        RoundedRectangle(cornerRadius: look.medium, style: .continuous).fill(theme.tint)
                            .frame(width: max(Self.mark.width, space.size.width - from), height: Self.height)
                            .offset(x: from)
                            .transition(.opacity)
                    }
                    ForEach(drawn) { one in
                        Capsule().fill(theme.fg)
                            .frame(width: Self.mark.width, height: Self.mark.height)
                            .scaleEffect(y: one.isGoing ? 0.6 : 1)
                            .opacity(one.isGoing ? 0.35 : isQuiet ? 0.3 : 1)
                            .offset(x: Double(one.id) / Double(Self.places) * width)
                            .transition(.scale(scale: 0.01).combined(with: .opacity))
                    }
                }
                .frame(height: Self.height)
            }
            .frame(height: Self.height)
            GeometryReader { space in
                let width = space.size.width
                ZStack(alignment: .topLeading) {
                    ForEach(strip.hours(), id: \.self) { hour in
                        Text(hour, format: .dateTime.hour()).fixedSize()
                            .alignmentGuide(.leading) { $0.width / 2 - strip.place(of: hour) * width }
                    }
                    Text("Now").frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .font(look.caption).foregroundStyle(theme.muted).monospacedDigit()
            .frame(height: look.large)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            marks.isEmpty
                ? "Nothing read yet today"
                : "\(ScreenToday.windows(marks.count)) today, from \(strip.start.formatted(.dateTime.hour().minute())) to now"
        )
    }
}
