import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Where Life puts his to-dos: two tiles (Reminders and Google Tasks), one tap to switch, truthful status underneath.
struct TodoListPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates: HostUpdates?
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isPickingGoogle = false
    @State private var googleAccount = ""
    @State private var isSaving = false
    @State private var failure: String?

    private var setting: Setting? { settings.value?.setting(TodoApp.key) }
    private var isWindows: Bool { hostUpdates?.status?.platform == .windows }

    private var currentBackend: String? {
        if case .record(let parts) = setting?.value { return parts["backend"]?.text }
        return nil
    }

    private var currentGoogleAccount: String? {
        if case .record(let parts) = setting?.value { return parts["account"]?.text }
        return nil
    }

    /// A Google account already configured on appointmentsCalendar, offered as a one-tap shortcut.
    private var knownGoogleAccount: String? {
        if case .record(let parts) = settings.value?.setting("appointmentsCalendar")?.value {
            return parts["account"]?.text?.nilIfEmpty
        }
        return nil
    }

    var body: some View {
        SettingsPageScaffold(title: "To-do list", question: "Where Life puts your to-dos", ask: .automation) {
            if let setting {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    HStack(spacing: Metrics.Spacing.row) {
                        choiceTile(
                            title: "Reminders",
                            subtitle: currentBackend == "reminders"
                                ? "Used now" : isWindows ? "Not on Windows" : "On your computer",
                            isSelected: currentBackend == "reminders",
                            isDisabled: isWindows || isSaving || reachability.isOutOfReach
                        ) {
                            RemindersMark()
                        } action: {
                            isPickingGoogle = false
                            write(.record(["backend": .string("reminders")]), setting: setting)
                        }
                        choiceTile(
                            title: "Google Tasks",
                            subtitle: currentBackend == "google"
                                ? (currentGoogleAccount ?? "Used now") : "Pick an account",
                            isSelected: currentBackend == "google",
                            isDisabled: isSaving || reachability.isOutOfReach
                        ) {
                            ProductMark(product: .google, name: "Google Tasks", size: Metrics.Settings.placeMark)
                        } action: {
                            googleAccount = currentGoogleAccount ?? knownGoogleAccount ?? ""
                            Motion.animate { isPickingGoogle = true }
                        }
                    }
                    if isPickingGoogle {
                        googlePicker(setting: setting)
                    }
                    if currentBackend != nil {
                        accessRow(setting: setting)
                        SettingsRowButton(title: "Turn off", detail: "Life stops adding or ticking off to-dos") {
                            isPickingGoogle = false
                            write(.null, setting: setting)
                        }
                    }
                    SettingsFailure(text: failure)
                    SkipSetupStep(place: .page(.value(TodoApp.key)))
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
        .task { await settingsActions.refreshSettings() }
    }

    private func choiceTile<Mark: View>(
        title: String, subtitle: String, isSelected: Bool, isDisabled: Bool,
        @ViewBuilder mark: () -> Mark, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: Metrics.Spacing.zero) {
                mark()
                    .frame(height: Metrics.Settings.todoChoiceMark)
                    .padding(.bottom, Metrics.Spacing.l)
                Text(title).font(.rowTitle).foregroundStyle(isSelected ? Palette.bg : Palette.fg)
                Text(subtitle).font(.line)
                    .foregroundStyle(isSelected ? Palette.bg.opacity(Metrics.Opacity.notSent) : Palette.muted)
                    .lineLimit(1).minimumScaleFactor(0.8)
                    .padding(.top, Metrics.Spacing.optical)
            }
            .padding(.top, Metrics.Settings.todoChoiceTop)
            .padding(.bottom, Metrics.Spacing.l)
            .padding(.horizontal, Metrics.Spacing.s)
            .frame(maxWidth: .infinity)
            .background(
                isSelected ? Palette.fg : Palette.tile,
                in: .rect(cornerRadius: Metrics.Settings.tileRadius, style: .continuous)
            )
            .opacity(isDisabled && !isSelected ? Metrics.Opacity.dim : 1)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .disabled(isDisabled)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func googlePicker(setting: Setting) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text("Google account").font(.rowTitle).foregroundStyle(Palette.fg)
            if let known = knownGoogleAccount, known != googleAccount {
                Button("Use \(known)") {
                    googleAccount = known
                    saveGoogle(known, setting: setting)
                }
                .buttonStyle(.pill(.quiet))
            }
            Field(prompt: "Google account email", text: $googleAccount) {
                saveGoogle(googleAccount, setting: setting)
            }
            Button("Use Google Tasks") { saveGoogle(googleAccount, setting: setting) }
                .buttonStyle(.pill(.filled, isBusy: isSaving))
                .disabled(googleAccount.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSaving)
        }
        .padding(.top, Metrics.Spacing.s)
    }

    @ViewBuilder private func accessRow(setting: Setting) -> some View {
        let caption = setting.caption ?? ""
        let isDenied =
            caption.localizedCaseInsensitiveContains("denied") || caption.localizedCaseInsensitiveContains("No list")
        let isWriteVerified = caption.localizedCaseInsensitiveContains("allows edits")
        let isReadOnlyChecked = caption.localizedCaseInsensitiveContains("Lists readable")
        if isDenied {
            SettingsFactRow(title: "Life can’t add to it", detail: caption, isFlagged: true) {
                StateGlyph.flag
            }
        } else if isWriteVerified {
            SettingsFactRow(title: "Life can add to it", detail: "Verified", isFlagged: false) {
                Glyph(.tick, size: Metrics.Settings.nameMark).foregroundStyle(Palette.ok)
            }
        } else if isReadOnlyChecked {
            SettingsFactRow(title: "Lists readable", detail: "Write access not checked", isFlagged: false) {
                EmptyView()
            }
        } else {
            SettingsFactRow(title: "To-do list access", detail: "Not checked yet", isFlagged: false) {
                EmptyView()
            }
        }
    }

    private func saveGoogle(_ raw: String, setting: Setting) {
        let account = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !account.isEmpty else { return }
        write(.record(["account": .string(account), "backend": .string("google")]), setting: setting) {
            Motion.animate { isPickingGoogle = false }
        }
    }

    private func write(_ value: SettingValue, setting: Setting, done: @escaping () -> Void = {}) {
        guard value != setting.value else {
            done()
            return
        }
        Optional(door).change(setting, to: value) { confirmed in
            (isSaving, failure) = (true, nil)
            Task {
                let save = await settingsActions.changeSetting(setting, to: value, confirmed: confirmed)
                (isSaving, failure) = (false, save.refusal)
                if save == .saved { done() }
            }
        }
    }
}

/// Drawn Reminders mark: white rounded tile with three dots and lines, matching the approved design.
private struct RemindersMark: View {
    private static let box = CGSize(width: 44, height: 44)

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width / Self.box.width, size.height / Self.box.height)
            context.translateBy(
                x: (size.width - Self.box.width * scale) / 2, y: (size.height - Self.box.height * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            context.block(CGRect(x: 0, y: 0, width: 44, height: 44), radius: 10, Palette.qrPaper)
            let rows: [(CGFloat, Color)] = [(13, Palette.ai), (22, Palette.warn), (31, Palette.critical)]
            for (y, color) in rows {
                context.fill(Path(ellipseIn: CGRect(x: 9.4, y: y - 2.6, width: 5.2, height: 5.2)), with: .color(color))
                context.line([CGPoint(x: 19, y: y), CGPoint(x: 34, y: y)], width: 2.6, Palette.frame)
            }
        }
        .frame(width: Metrics.Settings.todoChoiceMark, height: Metrics.Settings.todoChoiceMark)
        .accessibilityHidden(true)
    }
}
