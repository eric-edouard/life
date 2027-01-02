import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How far back Life reads, with live time and cost estimate (`ui-proposals.html` screen 3, Gap 124).
struct HistorySheet: View {
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let setting = settings.value?.setting(SettingsMap.history) {
                HistoryPicker(setting: setting, close: close)
                let askSource = zoomID(zoomScope, "askPrivacy")
                Button {
                    door.open(.settings(.ask(.privacy)), zoom: .from(askSource))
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

/// The bar he drags, preset ranges, any date, live time/cost estimate, and Start reading.
struct HistoryPicker: View {
    private enum EstimateState: Equatable {
        case idle
        case loading
        case loaded(HistoryEstimate)
        case failed
    }

    let setting: Setting
    var close: () -> Void = {}
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    /// Under his finger: gone with the touch, however it ends.
    @GestureState private var dragged: Int?
    /// Picked range waiting for "Start reading".
    @State private var pickedMonths: Int?
    @State private var date = Date.now
    @State private var estimate: EstimateState = .idle
    @State private var estimateGeneration = 0
    @State private var isSaving = false
    @State private var startedLabel: String?
    @State private var failure: String?

    /// The day Life holds; nil when he never chose one, and Life reads its usual days.
    private var day: Date? { HistoryReach.day(stored: setting.value.text) }

    /// The candidate date currently shown on screen.
    private var selectedDate: Date {
        if let pickedMonths {
            return HistoryReach.day(monthsBack: pickedMonths, from: reachability.now())
        }
        return date
    }

    private var hasChangedDate: Bool {
        if let day {
            return !Calendar.current.isDate(selectedDate, inSameDayAs: day)
        }
        return pickedMonths != nil || !Calendar.current.isDate(date, inSameDayAs: reachability.now())
    }

    /// True when the picked date goes further back than what Life already reads.
    private var isGoingOlder: Bool {
        guard hasChangedDate else { return false }
        guard let day else { return true }
        return selectedDate < day
    }

    var body: some View {
        if let startedLabel {
            VStack(spacing: Metrics.Spacing.l) {
                Text("Reading \(startedLabel)")
                    .font(.settingsFigure).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .accessibilityAddTraits(.isHeader)
                Text("Life carries on by itself. New memories show up as it goes.")
                    .font(.titleLight).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Done", action: close).buttonStyle(.pill(.filled))
            }
            .padding(.top, Metrics.Spacing.m)
        } else {
            pickerBody
        }
    }

    private var pickerBody: some View {
        let months =
            dragged
            ?? pickedMonths
            ?? (hasChangedDate
                ? HistoryReach.months(since: selectedDate, now: reachability.now())
                : day.map { HistoryReach.months(since: $0, now: reachability.now()) })
        return VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if setting.isUnavailable {
                Text("Unknown").font(.settingsFigure).foregroundStyle(Palette.fg).frame(maxWidth: .infinity)
            } else {
                Text(months.map(HistoryReach.words(months:)) ?? HistoryReach.usual)
                    .font(.settingsFigure).foregroundStyle(Palette.fg).monospacedDigit()
                    .contentTransition(.numericText()).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity).haptic(.selection, trigger: dragged ?? pickedMonths)
                bar(months)
                ChoiceSelector(
                    label: "How far back", choices: HistoryReach.choices.map { ($0.months, $0.title) },
                    selection: months
                ) { picked in
                    select(months: picked)
                }
                if isGoingOlder {
                    estimateBlock
                } else if hasChangedDate {
                    Text("Life skips older things it hasn’t read yet. What it already knows stays.")
                        .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                    Button(isSaving ? "Saving…" : "Start from here") {
                        Task { await save(selectedDate) }
                    }
                    .buttonStyle(.pill(.filled))
                    .disabled(reachability.isOutOfReach || isSaving)
                } else {
                    Text("How far back Life reads messages, mail and notes. Pick a range to see time and cost.")
                        .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                }
                anyDate
                DefaultLine(word: HistoryReach.usual, differs: day != nil) {
                    Task { await saveDefault() }
                }
            }
            SettingsFailure(text: failure)
        }
        .disabled(reachability.isOutOfReach || isSaving)
        .onAppear { date = day ?? reachability.now() }
        .onChange(of: setting.value) { date = day ?? reachability.now() }
    }

    @ViewBuilder private var estimateBlock: some View {
        switch estimate {
        case .idle, .loading:
            VStack(spacing: Metrics.Spacing.m) {
                Spinner()
                    .padding(.vertical, Metrics.Spacing.xl)
                    .frame(maxWidth: .infinity)
                Button("Start reading") {}
                    .buttonStyle(.pill(.filled))
                    .disabled(true)
                    .opacity(0.35)
            }
        case .failed:
            VStack(spacing: Metrics.Spacing.m) {
                Text("Life couldn’t work out the time and cost.")
                    .font(.body).foregroundStyle(Palette.fg)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(Metrics.Spacing.m)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
                Button("Try again") {
                    loadEstimate(for: selectedDate)
                }
                .buttonStyle(.pill(.filled))
            }
        case .loaded(let est):
            if est.tokens == 0 && est.countingSources.isEmpty {
                VStack(spacing: Metrics.Spacing.m) {
                    Text("Nothing older found in your sources.")
                        .font(.body).foregroundStyle(Palette.fg)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(Metrics.Spacing.m)
                        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
                    Button("Done", action: close).buttonStyle(.pill(.filled))
                }
            } else {
                let dur = est.durationDisplay
                let cost = est.costDisplay
                VStack(spacing: Metrics.Spacing.m) {
                    if est.tokens > 0 {
                        HStack(spacing: Metrics.Spacing.s) {
                            estimateCard(top: dur.prefix, figure: dur.figure, bottom: "On its own")
                            estimateCard(top: cost.prefix, figure: cost.figure, bottom: cost.note)
                        }
                    }
                    if !est.countingSources.isEmpty {
                        let list = est.countingSources.joined(separator: ", ")
                        let verb = est.countingSources.count == 1 ? "is" : "are"
                        Text("\(list) \(verb) still being counted, so it can take longer.")
                            .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button(isSaving ? "Starting…" : "Start reading") {
                        Task { await save(selectedDate) }
                    }
                    .buttonStyle(.pill(.filled))
                    .disabled(isSaving || reachability.isOutOfReach)
                    .accessibilityIdentifier("settings.history.startReading")
                }
            }
        }
    }

    private func estimateCard(top: String, figure: String, bottom: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(top).font(.line).foregroundStyle(Palette.muted)
            Text(figure).font(.settingsFigure).foregroundStyle(Palette.fg).monospacedDigit()
            Text(bottom).font(.line).foregroundStyle(Palette.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block, style: .continuous))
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
        .accessibilityHidden(true)
    }

    private func drag(across width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .updating($dragged) { finger, dragged, _ in dragged = months(under: finger, across: width) }
            .onEnded { finger in
                guard let months = months(under: finger, across: width) else { return }
                select(months: months)
            }
    }

    private func months(under finger: DragGesture.Value, across width: CGFloat) -> Int? {
        width > 0 ? HistoryReach.months(at: 1 - finger.location.x / width) : nil
    }

    private var anyDate: some View {
        DatePicker("Any date", selection: $date, in: ...reachability.now(), displayedComponents: .date)
            .font(.rowTitle).foregroundStyle(Palette.fg).tint(Palette.fg)
            .frame(minHeight: Metrics.tapTarget)
            .onChange(of: date) { _, newDate in
                if let pickedMonths,
                    Calendar.current.isDate(
                        newDate, inSameDayAs: HistoryReach.day(monthsBack: pickedMonths, from: reachability.now()))
                {
                    return
                }
                pickedMonths = nil
                if isGoingOlder {
                    loadEstimate(for: newDate)
                } else {
                    estimate = .idle
                }
            }
    }

    private func select(months: Int) {
        pickedMonths = months
        date = HistoryReach.day(monthsBack: months, from: reachability.now())
        if isGoingOlder {
            loadEstimate(for: date)
        } else {
            estimate = .idle
        }
    }

    private func loadEstimate(for target: Date) {
        estimateGeneration += 1
        let gen = estimateGeneration
        estimate = .loading
        let isoDay = target.formatted(SettingValuePage.dayStyle)
        Task {
            do {
                let result = try await settingsActions.estimateHistory(from: isoDay)
                guard gen == estimateGeneration else { return }
                estimate = .loaded(result)
            } catch {
                guard gen == estimateGeneration else { return }
                estimate = .failed
            }
        }
    }

    private func save(_ from: Date) async {
        isSaving = true
        failure = nil
        let value = SettingValue.string(from.formatted(SettingValuePage.dayStyle))
        let refusal = await settingsActions.changeSetting(setting, to: value, confirmed: true).refusal
        isSaving = false
        if let refusal {
            failure = refusal
        } else {
            let label =
                pickedMonths.map { HistoryReach.words(months: $0).replacingOccurrences(of: " back", with: "") }
                ?? from.formatted(date: .long, time: .omitted)
            startedLabel = label
        }
    }

    private func saveDefault() async {
        isSaving = true
        failure = nil
        let refusal = await settingsActions.changeSetting(setting, to: .null, confirmed: true).refusal
        isSaving = false
        if let refusal {
            failure = refusal
        } else {
            pickedMonths = nil
            estimate = .idle
        }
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
