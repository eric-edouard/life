import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The most Life may be charged in a month, over what the month cost so far.
struct SpendingLimitPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door
    @State private var spending: ModelSpending?
    @State private var hasRead: Bool
    @State private var pending: SettingValue?
    @State private var failure: String?

    /// What the page has before its own read: nothing, or a preview's.
    init(spending: ModelSpending? = nil) {
        _spending = State(initialValue: spending)
        _hasRead = State(initialValue: spending != nil)
    }

    var body: some View {
        let view = settingsRead.value
        let setting = view?.setting(SettingsMap.spendingLimit)
        let limit = setting?.isUnavailable == true ? nil : pending ?? setting?.value
        PicturePage(
            title: setting?.label ?? "Spending limit", subtitle: "How much can Life spend each month?"
        ) {
            if let setting {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ChoiceSelector(
                        label: setting.label,
                        choices: SpendingLimits.amounts(with: limit?.amount).map {
                            (SettingValue.number($0), ModelSpending.Amount.dollars($0).short)
                        } + [(.null, "No limit")],
                        selection: limit
                    ) { choose($0, setting) }
                    .disabled(pending != nil || life.isOutOfReach)
                    AmountField(
                        title: "Any amount",
                        now: limit?.amount, unit: "$",
                        range: setting.numbers
                    ) { choose(.number($0), setting) }
                    .disabled(pending != nil || life.isOutOfReach)
                    SettingsFailure(text: failure)
                }
            } else {
                ReadWait(state: settingsRead[""])
            }
        } picture: {
            if setting != nil { picture(limit: limit?.amount) }
        } choices: {
            SettingsNoteLine(
                text: view?.isSpendingCounted(spending) == false
                    ? "Your plans have a fixed price, so Life spends nothing extra. This limit applies when you pay as you go."
                    : "At the limit, background work pauses and Life asks you.")
        }
        .task {
            async let settings: Void = life.refreshSettings()
            if let read = await life.readSpending() { spending = read }
            hasRead = true
            await settings
        }
    }

    @ViewBuilder private func picture(limit: Double?) -> some View {
        let month = Date.now.formatted(.dateTime.month(.wide))
        if let spent = MonthSpending(spending, now: .now) {
            let cap = limit.map { "Limit: \(ModelSpending.Amount.dollars($0).short)." } ?? ""
            ExampleFigure(
                caption: month, figure: spent.words, side: spent.endWords,
                spoken: "\(spent.words)\(spent.endWords.map { ", \($0)" } ?? ""). \(cap)"
            ) {
                SpendingPicture(spending: spent, limit: limit)
            }
        } else if hasRead {
            ExampleFigure(caption: month, spoken: "Spending so far is unknown.") {
                Text("Spending so far is unknown").font(.titleLight).foregroundStyle(Palette.muted)
            }
        } else {
            Spinner().frame(maxWidth: .infinity)
        }
    }

    private func choose(_ value: SettingValue, _ setting: Setting) {
        guard pending == nil, value != setting.value || setting.isUnavailable else { return }
        Optional(door).change(setting, to: value) { confirmed in
            guard pending == nil else { return }
            (pending, failure) = (value, nil)
            Task {
                failure = await life.changeSetting(setting, to: value, confirmed: confirmed).refusal
                pending = nil
            }
        }
    }
}

/// The number held now, typed over in place: kept when he taps Done or leaves the field.
struct AmountField: View {
    let title: String
    let now: Double?
    /// Before the number ("$").
    var unit: String?
    let range: ClosedRange<Double>?
    let send: (Double) -> Void
    @State private var text = ""
    @State private var refusal: String?
    @FocusState private var isTyping: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Metrics.Spacing.m) {
                    name.fixedSize()
                    Spacer(minLength: Metrics.Spacing.s)
                    field.frame(width: Metrics.Settings.amount)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    name
                    field
                }
            }
            SettingsFailure(text: refusal)
        }
        .onChange(of: text) { refusal = nil }
        // A newer value wins over the one being typed over, so leaving the field never undoes it.
        .onChange(of: now, initial: true) { show() }
        .onChange(of: isTyping) { if !isTyping { submit() } }
    }

    private var name: some View { Text(title).font(.rowTitle).foregroundStyle(Palette.fg) }

    private var field: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if let unit { Text(unit).accessibilityHidden(true) }
            TextField("", text: $text).focused($isTyping).keyboardType(.decimalPad).tint(Palette.fg)
                .accessibilityLabel(title)
                .toolbar {
                    ToolbarItemGroup(placement: .keyboard) {
                        Spacer()
                        Button("Done") { isTyping = false }
                    }
                }
        }
        .font(.rowTitle).foregroundStyle(Palette.fg)
        .padding(.horizontal, Metrics.Spacing.l)
        .frame(minHeight: Metrics.tapTarget)
        .background {
            // A tap beside the number types in it too.
            Button {
                isTyping = true
            } label: {
                Capsule().fill(Palette.tint)
            }
            .buttonStyle(.plain).accessibilityHidden(true)
        }
    }

    private var shown: String { now?.formatted(.number.grouping(.never)) ?? "" }

    private func show() { text = shown }

    private func submit() {
        guard text != shown else { return }
        if text.trimmingCharacters(in: .whitespaces).isEmpty {
            show()
            return
        }
        guard let amount = SpendingLimits.typed(text) else {
            refusal = "Type a number."
            return
        }
        if let range, !range.contains(amount) {
            refusal = "Between \(range.lowerBound.formatted()) and \(range.upperBound.formatted())."
            return
        }
        if amount != now { send(amount) }
    }
}

#if DEBUG
    #Preview("Normal") { AIPreview.page(.normal) { SpendingLimitPage(spending: AIPreview.spending) } }
    #Preview("Spending limit, Duo sideways", traits: .fixedLayout(width: 852, height: 786)) {
        AIPreview.page(.normal) { SpendingLimitPage(spending: AIPreview.spending) }
    }
    #Preview("Unknown") { AIPreview.page(.unknown) { SpendingLimitPage() } }
    #Preview("Not read yet") { AIPreview.page(.empty) { SpendingLimitPage() } }
#endif
