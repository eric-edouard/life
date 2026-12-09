import LifeConnector
import LifeUI
import SwiftUI

// Settings' controls, one per kind `read_settings` names (`SettingControl`), shared by the Settings screen and Ask
// Life's settings block. No setting's key or words live here: every label, caption, choice and "i" comes from the read.
// Lifted from the approved mock (9 Dec 2026, `docs/design/2026-12-09-settings-mock/`).

/// One setting: its name and "i", its control, "Default: X" under it, and Reset when it differs. `value` is what to
/// show (his change at once, before Life's read confirms it); `change` sends a new one (null: the default); `open`
/// opens its own page, for a value typed or with parts.
struct SettingRow: View {
    let setting: Setting
    let value: SettingValue
    var failure: String?
    let change: (SettingValue) -> Void
    var showInfo: (Setting.Info) -> Void = { _ in }
    var open: () -> Void = {}

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if setting.isUnavailable {
                HStack {
                    heading()
                    Text("Unavailable").font(.line).foregroundStyle(Palette.muted)
                }
            } else {
                control
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)  // the row's id stays on the row, its controls keep theirs
        .accessibilityIdentifier(AID.settingsRow(setting.key))
    }

    private var differs: Bool { !setting.isUnavailable && setting.differs(value) }

    @ViewBuilder private var control: some View {
        switch setting.control {
        case .pills:
            let choices = setting.choices ?? []
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                heading(showsCaption: false)
                ChoicePills(
                    choices: choices.map(\.label),
                    selection: Binding(
                        get: { setting.words(value) ?? "" },
                        set: { label in
                            if let choice = choices.first(where: { $0.label == label }) { change(choice.value) }
                        })
                )
                caption
            }
        case .switch:
            HStack(spacing: Metrics.Spacing.m) {
                heading()
                RowSwitch(title: setting.label, isOn: value.isOn) { change(.bool($0)) }
            }
        case .stepper(let min, let max):
            HStack(spacing: Metrics.Spacing.m) {
                heading()
                SettingStepper(
                    value: Binding(get: { value.number ?? 0 }, set: { change(.number(Double($0))) }),
                    range: (min ?? 0)...(max ?? 999), unit: setting.unit)
            }
        case .number, .text, .date, .list, .multi, .page, .unknown:
            Button(action: open) {
                HStack(spacing: Metrics.Spacing.m) {
                    heading()
                    RowValue(text: setting.words(value) ?? SettingRow.notSet)
                }
                .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        }
    }

    @ViewBuilder private var caption: some View {
        if let caption = setting.caption {
            Text(caption).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The name, its caption when it sits under the name, then the default and Reset.
    private func heading(showsCaption: Bool = true) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            SettingName(title: setting.label, info: setting.info, showInfo: showInfo)
            if showsCaption { caption }
            DefaultLine(word: setting.words(setting.default) ?? Self.notSet, differs: differs) { change(.null) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A value that is not set, in words.
    static let notSet = "Not set"
}

/// A setting's name, with its quiet "i" on the name's baseline when the setting has words about it.
struct SettingName: View {
    let title: String
    var info: Setting.Info?
    var showInfo: (Setting.Info) -> Void = { _ in }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
            if let info { InfoButton { showInfo(info) } }
        }
    }
}

/// The "i": Life's info mark, faint, a 44 point tap.
private struct InfoButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Glyph(.info, size: 16).foregroundStyle(Palette.faint)
                .padding(Metrics.Spacing.m).contentShape(.rect).padding(-Metrics.Spacing.m)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("About this setting")
    }
}

/// One choice of a few: a single capsule track when they fit on one line; four that don't, two by two; else chips that
/// wrap. The chosen one is cream (`fg`) and slides between choices.
struct ChoicePills: View {
    let choices: [String]
    @Binding var selection: String
    @Namespace private var chosen

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 0) { pills(choices, wraps: false) }
                .padding(Metrics.Spacing.xs)
                .background(Palette.wash, in: .capsule)
                .fixedSize()
            if choices.count == 4 {
                Grid(horizontalSpacing: Metrics.Spacing.s, verticalSpacing: Metrics.Spacing.s) {
                    GridRow { pills(Array(choices.prefix(2)), wraps: true, fills: true) }
                    GridRow { pills(Array(choices.suffix(2)), wraps: true, fills: true) }
                }
            }
            FlowLayout(spacing: Metrics.Spacing.s) { pills(choices, wraps: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .sensoryFeedback(.selection, trigger: selection)
    }

    private func pills(_ shown: [String], wraps: Bool, fills: Bool = false) -> some View {
        ForEach(shown, id: \.self) { choice in
            let isChosen = choice == selection
            Button {
                Motion.animate(Motion.rise) { selection = choice }
            } label: {
                Text(choice).font(.lineStrong).lineLimit(1)
                    .foregroundStyle(isChosen ? Palette.on : Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.l).frame(minHeight: Metrics.chip)
                    .frame(maxWidth: fills ? .infinity : nil)
                    .background {
                        if isChosen {
                            Capsule().fill(Palette.fg).matchedGeometryEffect(id: "chosen", in: chosen)
                        } else if wraps {
                            Capsule().fill(Palette.wash)
                        }
                    }
                    .contentShape(.capsule)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.96))
            .frame(minHeight: Metrics.tapTarget)
            .fixedSize(horizontal: !fills, vertical: false)
            .accessibilityAddTraits(isChosen ? .isSelected : [])
        }
    }
}

/// A whole number, and one capsule holding less and more, by `step`.
struct SettingStepper: View {
    @Binding var value: Int
    let range: ClosedRange<Int>
    var step = 1
    /// Life's word for the number; none: the bare number.
    var unit: Setting.Unit?

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Text(unit?.words("\(value)") ?? "\(value)").font(.bodyStrong).monospacedDigit()
                .contentTransition(.numericText(value: Double(value)))
                .foregroundStyle(Palette.fg)
            HStack(spacing: 0) {
                step(-step, mark: .minus, label: "Less")
                step(step, mark: .plus, label: "More")
            }
            .background(Palette.wash, in: .capsule)
        }
        .sensoryFeedback(.selection, trigger: value)
    }

    private func step(_ by: Int, mark: Glyph.Mark, label: String) -> some View {
        let next = value + by
        return Button {
            Motion.animate { value = next }
        } label: {
            Glyph(mark, size: 14).foregroundStyle(Palette.fg)
                .frame(width: Metrics.askDisc, height: Metrics.chip).contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .frame(minHeight: Metrics.tapTarget)
        .disabled(!range.contains(next))
        .opacity(range.contains(next) ? 1 : Metrics.Opacity.faded)
        .accessibilityLabel(label)
    }
}

/// "Default: X", and Reset beside it when the value differs, on one line that never changes height.
struct DefaultLine: View {
    let word: String
    var differs = false
    var reset: () -> Void = {}

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text("Default: \(word)").font(.line).foregroundStyle(Palette.muted).lineLimit(1)
            if differs {
                Button {
                    Motion.animate { reset() }
                } label: {
                    Text("Reset").font(.metaStrong)
                        .foregroundStyle(Palette.fg)
                        .padding(.horizontal, Metrics.Spacing.s).frame(height: Metrics.reactionMark)
                        .background(Palette.tint, in: .capsule)
                        .padding(Metrics.Spacing.m).contentShape(.rect).padding(-Metrics.Spacing.m)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.96))
                .transition(.opacity.combined(with: .scale(scale: 0.85, anchor: .leading)))
            }
        }
        .frame(height: Metrics.reactionMark, alignment: .leading)
        .motion(Motion.standard, value: differs)
    }
}

/// What one setting is, in one layout for every setting: its name, what it is, what changes, its default, a note.
struct SettingInfoSheet: View {
    let info: Setting.Info

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text(info.title).font(.profileName).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, Metrics.Spacing.xl)
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    block("What it is", info.what)
                    block("What changes", info.effect)
                    block("Default", info.default)
                }
                if let note = info.note {
                    HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                        Glyph(.info, size: 13)
                        Text(note).font(.line).fixedSize(horizontal: false, vertical: true)
                    }
                    .foregroundStyle(Palette.muted)
                    .padding(Metrics.Spacing.m)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.wash, in: .rect(cornerRadius: Metrics.Radius.control))
                    .padding(.top, Metrics.Spacing.xl)
                }
            }
            .padding(.horizontal, Metrics.gutter + Metrics.Spacing.xs)
            .padding(.top, Metrics.Spacing.xl + Metrics.Spacing.xs)
            .padding(.bottom, Metrics.Spacing.xl)
        }
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .presentationDetents([.medium])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.sheet)
    }

    private func block(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Caps(label)
            Text(text).font(.body15).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        }
    }
}
