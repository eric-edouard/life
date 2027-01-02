import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How much background and agent work may use: every limit dragged where it stands, its name opening the exact number.
struct AILimitsPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        SettingsPageScaffold(title: "Limits", question: "How much may Life’s own work use?", ask: .aiUsage) {
            if let view = settings.value {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    ForEach(SettingsMap.limits.compactMap { view.setting($0) }) { AILimitRow(setting: $0) }
                }
                .disabled(reachability.isOutOfReach)
            } else {
                ReadWait(state: settings[""])
            }
        }
    }
}

private struct AILimitRow: View {
    let setting: Setting
    @State private var writer = AILimitWriter()
    @State private var dragged: Double?
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        let value = writer.shown(of: setting)
        let rowID = zoomID(zoomScope, setting.key)
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Button {
                open(zoom: .from(rowID))
            } label: {
                HStack(spacing: Metrics.Spacing.m) {
                    Text(setting.label).font(.rowTitle).multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Text((dragged ?? value).map { WorkLimit.words($0, of: setting) } ?? "Unknown")
                        .font(.settingsFigure).monospacedDigit().layoutPriority(1)
                }
                .foregroundStyle(Palette.fg)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            .pageZoomSource(rowID)
            .accessibilityIdentifier(AID.settingsRow(setting.key))
            if let value, let range = setting.numbers {
                DragBar(
                    setting: setting, value: value, range: range, dragged: $dragged, open: { open(zoom: .from(rowID)) }
                ) {
                    writer.set(.number($0), of: setting, settingsActions: settingsActions)
                }
            }
            SettingsFailure(text: writer.failure)
        }
    }

    private func open(zoom: ZoomOrigin) { door.open(.settings(.aiSheet(.limit(setting.key))), zoom: zoom) }
}

/// Writes a limit's number once he lets go: one write at a time, the last number he left always sent, even once the
/// sheet is gone.
@Observable final class AILimitWriter {
    /// The number he sees before Life has it; null: the default.
    private(set) var pending: SettingValue?
    private(set) var failure: String?
    private var isWriting = false

    /// The number now; nil when Life couldn't read it.
    func shown(of setting: Setting) -> Double? {
        guard !setting.isUnavailable else { return nil }
        let stored = pending ?? setting.value
        return (stored == .null ? setting.default : stored).amount
    }

    func set(_ value: SettingValue, of setting: Setting, settingsActions: LifeSettingsActions) {
        (pending, failure) = (value, nil)
        guard !isWriting else { return }
        isWriting = true
        Task {
            var sent: SettingValue?
            while let next = pending, next != sent, failure == nil {
                sent = next
                failure = await settingsActions.changeSetting(setting, to: next, confirmed: false).refusal
            }
            (pending, isWriting) = (nil, false)
        }
    }
}

/// One limit: what it does, its number to drag, move or type, what it means in money, and its default.
struct AILimitSheet: View {
    let key: String
    let close: () -> Void
    @State private var writer = AILimitWriter()
    @State private var dragged: Double?
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope = UUID()

    var body: some View {
        let view = settings.value
        let setting = view?.setting(key)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let view, let setting {
                if let what = setting.info?.what {
                    Text(what).font(.titleLight).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let value = writer.shown(of: setting), let range = setting.numbers {
                    let isOwn = writer.pending.map { $0 != .null && $0 != setting.default } ?? setting.isChanged
                    Text(isOwn ? "Set by you" : "Life’s usual limit").font(.rowTitle).foregroundStyle(Palette.fg)
                    DragBar(
                        setting: setting, value: value, range: range, height: Metrics.Settings.dragBarInSheet,
                        ground: Palette.raised, dragged: $dragged
                    ) { writer.set(.number($0), of: setting, settingsActions: settingsActions) }
                    dial(dragged ?? value, in: range, of: setting)
                    if let money = WorkLimit.money(dragged ?? value, of: key, in: view) {
                        SettingsNoteLine(text: money)
                    }
                    AmountField(title: "Any number", now: value, range: range) {
                        writer.set(.number($0), of: setting, settingsActions: settingsActions)
                    }
                    DefaultLine(
                        word: setting.default.amount.map { WorkLimit.words($0, of: setting) } ?? SettingRow.notSet,
                        differs: isOwn
                    ) { writer.set(.null, of: setting, settingsActions: settingsActions) }
                } else {
                    Text("Unknown").font(.rowTitle).foregroundStyle(Palette.fg)
                }
                SettingsFailure(text: writer.failure)
                let askSource = zoomID(zoomScope, "askAIUsage")
                Button {
                    door.open(.settings(.ask(.aiUsage)), zoom: .from(askSource))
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
        .disabled(reachability.isOutOfReach)
        .sheetScroll { SheetHeader(title: setting?.label ?? "Limit", close: close) }
        .fittedSheet()
    }

    private func dial(_ value: Double, in range: ClosedRange<Double>, of setting: Setting) -> some View {
        HStack {
            step(.minus, "Less", from: value, up: false, in: range, of: setting)
            Text(WorkLimit.words(value, of: setting)).font(.settingsTitle).monospacedDigit()
                .foregroundStyle(Palette.fg).contentTransition(.numericText(value: value))
                .accessibleLineLimit().minimumScaleFactor(0.5).frame(maxWidth: .infinity)
            step(.plus, "More", from: value, up: true, in: range, of: setting)
        }
        .frame(maxWidth: .infinity)
    }

    private func step(
        _ mark: Glyph.Mark, _ name: String, from value: Double, up: Bool, in range: ClosedRange<Double>,
        of setting: Setting
    ) -> some View {
        let next = SpendingLimits.step(value, up: up, in: range)
        let isAtEnd = next == value
        return Button {
            Motion.animate { writer.set(.number(next), of: setting, settingsActions: settingsActions) }
        } label: {
            Glyph(mark, size: 18).foregroundStyle(Palette.fg)
                // Dimmed inside the glass: a faded glass loses its material.
                .opacity(isAtEnd ? Metrics.Opacity.dim : 1)
                .frame(width: Metrics.askDisc, height: Metrics.askDisc).contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.control.interactive(!isAtEnd), in: .circle)
        .disabled(isAtEnd)
        .accessibilityLabel("\(name), \(setting.label)")
    }
}

#if DEBUG
    #Preview("Limits") { AIPreview.page(.normal) { AILimitsPage() } }
    #Preview("Limits, dark") { AIPreview.page(.normal) { AILimitsPage() }.preferredColorScheme(.dark) }
    #Preview("Limits, largest text") { AIPreview.page(.normal) { AILimitsPage() }.dynamicTypeSize(.accessibility5) }
    #Preview("Limits, unknown") { AIPreview.page(.unknown) { AILimitsPage() } }
    #Preview("Limits, not read yet") { AIPreview.page(.empty) { AILimitsPage() } }
    #Preview("Limit") {
        AIPreview.showing(.normal) {
            AILimitSheet(key: "preferences.workSpendingStopPercent", close: { /* made up */  })
        }
    }
    #Preview("Limit, counted") {
        AIPreview.showing(.normal) {
            AILimitSheet(key: "preferences.importantWorkStopTimes", close: { /* made up */  })
        }
    }
    #Preview("Limit, unknown") {
        AIPreview.showing(.unknown) {
            AILimitSheet(key: "preferences.workSpendingStopPercent", close: { /* made up */  })
        }
    }
#endif
