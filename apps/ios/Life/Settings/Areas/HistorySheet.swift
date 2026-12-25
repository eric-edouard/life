import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How far back Life reads, over Data sources.
struct HistorySheet: View {
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let setting = settings.value?.setting(SettingsMap.history) {
                HistoryPicker(setting: setting)
                let askSource = zoomID(zoomScope, "askPrivacy")
                Button {
                    door.open(.settingsAsk(.privacy), zoom: .from(askSource))
                } label: {
                    Text("Or just ask Life").font(.line).underline().foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget).contentShape(.rect)
                }
                .buttonStyle(.plain)
                .pageZoomSource(askSource)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .sheetScroll { SheetHeader(title: "History", close: close) }
        .fittedSheet()
    }
}

/// The bar he drags, the ranges one tap away, any date, and the default. Nothing changes before he says yes.
struct HistoryPicker: View {
    let setting: Setting
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// Under his finger: gone with the touch, however it ends.
    @GestureState private var dragged: Int?
    /// Waiting for his yes.
    @State private var asked: Int?
    @State private var date = Date.now
    @State private var isSaving = false
    @State private var failure: String?

    /// The day Life holds; nil when he never chose one, and Life reads its usual days.
    private var day: Date? { HistoryReach.day(stored: setting.value.text) }

    var body: some View {
        let months = dragged ?? asked ?? day.map { HistoryReach.months(since: $0, now: reachability.now()) }
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if setting.isUnavailable {
                Text("Unknown").font(.settingsFigure).foregroundStyle(Palette.fg).frame(maxWidth: .infinity)
            } else {
                Text(months.map(HistoryReach.words(months:)) ?? HistoryReach.usual)
                    .font(.settingsFigure).foregroundStyle(Palette.fg).monospacedDigit()
                    .contentTransition(.numericText()).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity).haptic(.selection, trigger: dragged ?? asked)
                bar(months)
            }
            Text(
                "How far back Life reads messages, mail and notes. Going further back uses more AI, so Life asks before it starts."
            )
            .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            if !setting.isUnavailable {
                ChoiceSelector(
                    label: "How far back", choices: HistoryReach.choices.map { ($0.months, $0.title) },
                    selection: months
                ) { picked in
                    asked = picked
                    ask(picked)
                }
                anyDate
                DefaultLine(word: HistoryReach.usual, differs: day != nil) { askDefault() }
            }
            SettingsFailure(text: failure)
        }
        .disabled(reachability.isOutOfReach || isSaving)
        .onAppear { date = day ?? reachability.now() }
        .onChange(of: setting.value) { date = day ?? reachability.now() }
    }

    private func bar(_ months: Int?) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            GeometryReader { space in
                let width: CGFloat = space.size.width
                let least: CGFloat = Metrics.Settings.historyBar / 2
                let read: CGFloat = width * CGFloat(months.map(HistoryReach.share(of:)) ?? 0)
                let shown: CGFloat = min(width, max(least, read))
                Rectangle().fill(Palette.ai).frame(width: shown)
                    .overlay(alignment: .leading) {
                        Capsule().fill(Palette.bg)
                            .frame(width: Metrics.Settings.historyHandle)
                            .padding(.vertical, Metrics.Spacing.row).padding(.leading, Metrics.Spacing.s)
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .contentShape(.rect)
                    .gesture(drag(across: width))
            }
            .frame(height: Metrics.Settings.historyBar)
            .background(Palette.tint)
            .clipShape(.capsule)
            HStack {
                Text("Older")
                Spacer()
                Text("Today")
            }
            .font(.line).foregroundStyle(Palette.muted)
        }
        // The ranges and the date under it say and change the same thing.
        .accessibilityHidden(true)
    }

    private func drag(across width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .updating($dragged) { finger, dragged, _ in dragged = months(under: finger, across: width) }
            .onEnded { finger in
                guard let months = months(under: finger, across: width) else { return }
                asked = months
                ask(months)
            }
    }

    private func months(under finger: DragGesture.Value, across width: CGFloat) -> Int? {
        width > 0 ? HistoryReach.months(at: 1 - finger.location.x / width) : nil
    }

    private var anyDate: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            DatePicker("Any date", selection: $date, in: ...reachability.now(), displayedComponents: .date)
                .font(.rowTitle).foregroundStyle(Palette.fg).tint(Palette.fg)
                .frame(minHeight: Metrics.tapTarget)
            if !Calendar.current.isDate(date, inSameDayAs: day ?? reachability.now()) {
                Button("Read from this date") { ask(date) }.buttonStyle(.pill(.quiet))
            }
        }
    }

    // MARK: Writing

    private func ask(_ months: Int) { ask(HistoryReach.day(monthsBack: months, from: reachability.now())) }

    private func ask(_ from: Date) {
        let shown = from.formatted(date: .long, time: .omitted)
        // Dragged or tapped back to where it was: nothing to ask.
        if let day, Calendar.current.isDate(from, inSameDayAs: day) {
            asked = nil
            return
        }
        let isShorter = day.map { from > $0 } ?? false
        confirm(
            title: isShorter ? "Start from \(shown)?" : "Read back to \(shown)?",
            message: isShorter
                ? "Life skips older things it hasn’t read yet. What it already knows stays."
                : "Life starts reading your older messages, mail and notes, and uses more AI until it is done.",
            action: isShorter ? "Start from there" : "Start reading",
            value: .string(from.formatted(SettingValuePage.dayStyle)))
    }

    private func askDefault() {
        confirm(
            title: "Read only the last \(HistoryReach.usualDays) days?",
            message: "Life stops reading older things. What it already knows stays.", action: "Use default",
            value: .null)
    }

    /// His no puts the bar back where Life holds it.
    private func confirm(title: String, message: String, action: String, value: SettingValue) {
        let back = { Motion.animate { asked = nil } }
        door?.open(
            .confirm(
                .init(title: title, message: message, action: action, cancelled: back) {
                    (isSaving, failure) = (true, nil)
                    Task {
                        failure = await settingsActions.changeSetting(setting, to: value, confirmed: true).refusal
                        isSaving = false
                        asked = nil
                    }
                }), zoom: .system)
    }
}

#if DEBUG
    #Preview("History") { PrivacyPreview { HistorySheet { /* made up */  } } }
    #Preview("History, never chosen, dark") {
        PrivacyPreview(.long) { HistorySheet { /* made up */  } }.preferredColorScheme(.dark)
    }
    #Preview("History, large text") {
        PrivacyPreview { HistorySheet { /* made up */  } }.dynamicTypeSize(.accessibility3)
    }
    #Preview("History, unknown") { PrivacyPreview(.unknown) { HistorySheet { /* made up */  } } }
#endif
