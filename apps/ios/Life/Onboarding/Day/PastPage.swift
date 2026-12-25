import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What Life reads, when nothing is read yet, then how far back. The computer counts what it holds before it says how
/// long a range takes.
struct PastPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    /// The sources he unticked; the rest start ticked.
    @State private var unticked: Set<String> = []
    @State private var hasChosenSources = false
    @State private var range: String?
    @State private var isSaving = false
    @State private var failure: String?

    private var offered: [Integration] { onboarding.walk.offeredSources }
    private var isReadingNothing: Bool { onboarding.walk.isReadingNothing }
    private var choices: [Integration.HowFarBack.Choice] {
        integrations.value?.integration("ai")?.howFarBack?.choices ?? []
    }
    private var chosen: Integration.HowFarBack.Choice? {
        choices.first { $0.from == range } ?? choices.first { $0.pick == true } ?? choices.first
    }

    var body: some View {
        if !isLit, isReadingNothing, !offered.isEmpty, !hasChosenSources { sources } else { howFar }
    }

    private var sources: some View {
        DayPage(
            title: "What may Life read?", lead: "\(onboarding.memoryAI) turns it into your memory,\nnight by night."
        ) {
            VStack(spacing: Metrics.Spacing.s) { ForEach(offered) { row($0) } }
        } middle: {
            SettingsFailure(text: failure)
        } foot: {
            DayButton(title: "Read these", isBusy: isSaving) { turnOn() }
                .disabled(offered.allSatisfy { unticked.contains($0.id) })
        }
    }

    private func row(_ source: Integration) -> some View {
        let isTicked = !unticked.contains(source.id)
        return Button {
            unticked.formSymmetricDifference([source.id])
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                ProductTile(
                    product: KnownProduct(id: source.source), name: source.name, size: Metrics.Settings.waitingIcon,
                    isOn: isTicked, appearance: source.appearance)
                Text(source.name).font(.rowTitle).foregroundStyle(Palette.fg)
                Spacer(minLength: 0)
                Glyph(.tick, size: Metrics.Spacing.xl).foregroundStyle(Palette.fg).opacity(isTicked ? 1 : 0)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: .infinity, minHeight: Metrics.Settings.waitingRow)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .haptic(.selection, trigger: isTicked)
        .accessibilityAddTraits(isTicked ? .isSelected : [])
    }

    private var howFar: some View {
        DayPage(
            title: isLit ? "Reading starts tonight" : "How far back\nshould Life read?",
            lead: isLit
                ? "Newest weeks first. Life gets sharper every morning." : "Each dot is a week of your life."
        ) {
            PastPicture(weeks: weeks)
        } middle: {
            if !isLit, let chosen {
                VStack(spacing: Metrics.Spacing.m) {
                    ChoiceSelector(
                        label: "How far back", choices: choices.map { ($0.from, PastRange.short($0.label)) },
                        selection: chosen.from
                    ) { range = $0 }
                    Text(cost(chosen)).font(.line).foregroundStyle(Palette.muted)
                    SettingsFailure(text: failure)
                }
            }
        } foot: {
            if isLit {
                DayButton(title: "Next") { leave(.next) }
            } else if chosen == nil {
                DayWait(words: "Your computer is counting what it holds")
            } else {
                DayButton(title: "Start reading", isBusy: isSaving) { start() }
            }
        }
        .task(id: choices.isEmpty && !isLit) {
            // The count is minutes at most, and nothing else tells the phone it ended.
            while choices.isEmpty, !isLit, !Task.isCancelled {
                await life.refreshIntegrations()
                do { try await Task.sleep(for: .seconds(4)) } catch { return }
            }
        }
    }

    private var weeks: Int {
        let picked = integrations.value?.integration("ai")?.howFarBack?.picked
        guard let from = isLit ? picked ?? chosen?.from : chosen?.from else { return 0 }
        return PastRange.weeks(since: from, now: .now)
    }

    private func cost(_ choice: Integration.HowFarBack.Choice) -> String {
        PastRange.words(hours: choice.hours, usd: choice.usd)
    }

    private func turnOn() {
        let ids = offered.filter { !unticked.contains($0.id) }.compactMap(\.source)
        save("sources") { setting in
            await life.changeSetting(setting, confirmed: true) { held in
                ids.reduce(held) { $0.with(.string($1), isIn: true) }
            }.refusal
        } then: {
            hasChosenSources = true
        }
    }

    private func start() {
        guard let chosen else { return }
        save("backfillFrom") { setting in
            await life.changeSetting(setting, to: .string(chosen.from), confirmed: true).refusal
        } then: {
        }
    }

    /// Changes the computer's setting `key`, read again first if this phone doesn't hold it. A tap always ends in words
    /// or in the next page.
    private func save(
        _ key: String, _ write: @escaping (Setting) async -> String?, then: @escaping () -> Void
    ) {
        (isSaving, failure) = (true, nil)
        Task {
            if settings.value?.setting(key) == nil { _ = await life.rereadSettings() }
            if let setting = settings.value?.setting(key) {
                failure = await write(setting)
            } else {
                failure = "Your computer didn’t answer. Try again."
            }
            if failure == nil {
                await life.refreshIntegrations()
                Motion.animate(Motion.onboardingStep) { then() }
            }
            isSaving = false
        }
    }
}
