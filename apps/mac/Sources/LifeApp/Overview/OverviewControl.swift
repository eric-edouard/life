import LifeAppWire
import SwiftUI

/// One setting on the panel of what it changes, drawn by the look the host gives it.
struct OverviewControl: View {
    let control: OverviewState.Control
    /// A choice being saved on this panel, whichever control's it is.
    let chosen: OverviewState.Action?
    let act: (OverviewState.Press) -> Void
    let choose: (OverviewState.Control.Choice) -> Void
    /// Opens what is one level under it; nil when there is nothing.
    var open: (() -> Void)?
    /// Its name is the page's title: the row says how it is instead.
    var isUnderItsName = false

    private var now: String? {
        if case .choose(let saving, let choice)? = chosen, saving == control.id { return choice }
        return control.now
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            switch control.look {
            case .switch where open != nil || isUnderItsName:
                HStack(spacing: Brand.Spacing.row) {
                    if let open {
                        Button(action: open) {
                            HStack(spacing: Brand.Spacing.compact) {
                                Text(control.label)
                                Image(systemName: "chevron.right").font(Brand.system(size: 10, weight: .semibold))
                                    .foregroundStyle(Brand.muted)
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityHint("Shows today and the apps Life reads")
                    } else {
                        Text(control.detail ?? (now == "on" ? "On" : "Off")).foregroundStyle(Brand.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    Toggle(control.label, isOn: isOn).labelsHidden().toggleStyle(LifeSwitchStyle(hidesLabel: true))
                        .fixedSize().accessibilityLabel(control.label)
                }
            case .switch:
                Toggle(control.label, isOn: isOn)
                    .toggleStyle(LifeSwitchStyle())
            case .menu:
                row {
                    Picker(control.label, selection: Binding(get: { now }, set: { pick($0) })) {
                        if now == nil { Text("Choose").tag(String?.none) }
                        ForEach(control.choices) { Text($0.label).tag(Optional($0.id)) }
                    }
                    .labelsHidden().pickerStyle(.menu).fixedSize()
                }
            case .button:
                row {
                    ForEach(control.choices) { choice in
                        Chip(words: choice.label, small: true) { choose(choice) }
                            .accessibilityLabel("\(choice.label) \(control.label)")
                    }
                }
            case .pills:
                Text(control.label)
                pills
            }
            if (control.detail != nil && !isUnderItsName) || control.fix != nil {
                HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.m) {
                    Text(isUnderItsName ? "" : control.detail ?? "").font(Brand.sans(Brand.FontSize.caption))
                        .foregroundStyle(Brand.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    if let fix = control.fix { Chip(words: fix.words, small: true) { act(fix) } }
                }
            }
        }
        .font(Brand.sans(Brand.TextSize.line))
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var isOn: Binding<Bool> { Binding(get: { now == "on" }, set: { pick($0 ? "on" : "off") }) }

    private func row(@ViewBuilder _ content: () -> some View) -> some View {
        HStack(spacing: Brand.Spacing.m) {
            Text(control.label)
            Spacer(minLength: 0)
            content()
        }
    }

    private var pills: some View {
        HStack(spacing: 0) {
            ForEach(control.choices) { choice in
                Button {
                    pick(choice.id)
                } label: {
                    Text(choice.label).font(Brand.sans(Brand.FontSize.small, Brand.Weight.semibold))
                        .foregroundStyle(now == choice.id ? Brand.on : Brand.fg)
                        .frame(maxWidth: .infinity).frame(height: Brand.Size.compactControlHeight)
                        .background(now == choice.id ? Brand.fg : .clear, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(now == choice.id ? .isSelected : [])
            }
        }
        .padding(Brand.Spacing.tight)
        .background(Brand.tint, in: Capsule())
    }

    /// The one saved now is not pressed again.
    private func pick(_ id: String?) {
        guard id != control.now, let choice = control.choices.first(where: { $0.id == id }) else { return }
        choose(choice)
    }
}
