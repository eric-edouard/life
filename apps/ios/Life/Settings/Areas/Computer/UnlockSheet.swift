import LifeSettingsMeta
import LifeActions
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Unlock's sheet: giving this iPhone the key, managing it, and what only the computer can allow first.
struct UnlockSheet: View {
    private enum Stage: Hashable {
        case setup, change, saving, saved, manage, confirmOff, allowTyping, other
    }

    let close: () -> Void
    @Environment(VaultStore.self) private var vault
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var picked: Stage?
    /// The password as typed: in this view's state alone, emptied on Save, on closing, on leaving entry and when the
    /// app leaves the front. Never persisted or dictated.
    @State private var password = ""
    @State private var failure: String?
    @State private var isAsked = false
    @State private var isMoreShown = false
    @FocusState private var isTyping: Bool

    private var biometryName: String { vault.status?.biometry.name ?? "biometrics" }

    var body: some View {
        let state = vault.unlockStatus(settings.value)
        let stage = picked ?? first(state)
        let isEntry = stage == .setup || stage == .change
        ScrollView {
            VStack(spacing: Metrics.Spacing.l) { content(stage, state) }
                .frame(maxWidth: .infinity)
                .padding(.horizontal, Metrics.gutter)
                .padding(.bottom, Metrics.Spacing.l)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollDismissesKeyboard(.immediately)
        .motion(Motion.standard, value: picked)
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
            if isEntry { passwordComposer }
        }
        .sheetBars { SheetHeader(close: close) }
        .fittedSheet(expands: isEntry)
        .task { await life.refreshSettings() }
        .onChange(of: isEntry) { _, entering in
            if !entering {
                isTyping = false
                password = ""
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { password = "" }
        }
        .onDisappear {
            isTyping = false
            password = ""
            life.unlock.gate = nil
        }
    }

    /// Where the sheet opens, from where Unlock stands.
    private func first(_ state: UnlockState) -> Stage {
        switch (life.unlock.gate, state) {
        case (.allowTyping, _): .allowTyping
        case (_, .ready): .manage
        case (_, .off), (_, .noPassword): .setup
        default: .other
        }
    }

    @ViewBuilder private func content(_ stage: Stage, _ state: UnlockState) -> some View {
        switch stage {
        case .setup, .change: entry(isChange: stage == .change, state: state)
        case .saving:
            UnlockKeyPicture(usesTouchID: vault.status?.biometry.sensor == .touch, teeth: UnlockKeyPicture.longest)
            words("Confirm with \(biometryName)")
        case .saved:
            let isOpen = state.isOpen || settings.value?.hostUnlock?.isLocked == false
            if isOpen {
                Glyph(.unlock, size: Metrics.Settings.roundKey).foregroundStyle(Palette.ok)
                words(
                    "Your computer is unlocked",
                    "Your iPhone has the key. Next time your computer is locked, tap Unlock.")
                Button("Done", action: close).buttonStyle(.pill(.filled))
            } else {
                UnlockKeyPicture(
                    usesTouchID: vault.status?.biometry.sensor == .touch, teeth: UnlockKeyPicture.longest, isKept: true)
                words("Your iPhone has the key", "Not tried yet. The first unlock shows if the password is right.")
                Button("Unlock") {
                    Task { _ = await life.unlockHostOutcome() }
                    close()
                }
                .buttonStyle(.pill(.filled))
            }
        case .manage:
            if state.isOpen {
                Glyph(.unlock, size: Metrics.Settings.roundKey).foregroundStyle(Palette.fg)
                words(
                    "Your computer is unlocked",
                    (state.isUntried ? "Not tried yet. " : "")
                        + "Your computer’s password stays on this iPhone, behind \(biometryName).")
            } else {
                UnlockKeyPicture(
                    usesTouchID: vault.status?.biometry.sensor == .touch, teeth: UnlockKeyPicture.longest, isKept: true)
                words(
                    "Unlock is on",
                    (state.isUntried ? "Not tried yet. " : "")
                        + "Your computer’s password stays on this iPhone, behind \(biometryName).")
                Button("Unlock") {
                    Task { _ = await life.unlockHostOutcome() }
                    close()
                }
                .buttonStyle(.pill(.filled))
            }
            Button("Change the password") { picked = .change }.buttonStyle(.pill(.quiet))
            turnOffChoice(state)
            moreInfo
        case .confirmOff:
            UnlockKeyPicture(
                usesTouchID: vault.status?.biometry.sensor == .touch, teeth: UnlockKeyPicture.longest, isKept: true)
            words("Turn off Unlock?", "This iPhone forgets the password. You can type it again any time.")
            HStack(spacing: Metrics.Spacing.s) {
                Button("Cancel") { picked = nil }.buttonStyle(.pill(.quiet))
                Button("Turn off", action: turnOff).buttonStyle(.pill(.filled))
            }
            SettingsFailure(text: failure)
        case .allowTyping:
            computerStage(
                "Let Life type there", "Allow Life in Accessibility on your computer.",
                does: "Turn on Life in the list",
                step: "permission:accessibility", state: state)
        case .other:
            UnlockSheetLook(state: state, close: close)
            if state == .noBiometry { turnOffChoice(state) }
        }
    }

    /// `width` nil: a lead that fits one line as drawn, never narrowed into two.
    private func words(
        _ title: String, _ lead: String? = nil, width: CGFloat? = Metrics.Settings.unlockWords
    ) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            Text(title).font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            if let lead {
                Text(lead).font(.titleLight).foregroundStyle(Palette.muted)
                    .frame(maxWidth: width)
            }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func entry(isChange: Bool, state: UnlockState) -> some View {
        let again: UnlockMemory.Again? = if case .noPassword(let why) = state { why } else { nil }
        UnlockKeyPicture(usesTouchID: vault.status?.biometry.sensor == .touch, teeth: password.count)
        words(
            isChange ? "Change the password" : again == nil ? "Give this iPhone the key" : "Type it again",
            isChange ? "The new one replaces the old one here." : lead(again),
            width: isChange ? nil : Metrics.Settings.unlockWords)
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            fact(.phone, "Kept only on this iPhone, behind \(biometryName).")
            fact(.computer, "Life uses it for a moment, to type it.")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        moreInfo
        // Changing comes from "Unlock is on", which offers it already.
        if picked != .change { turnOffChoice(state) }
    }

    /// Pinned above the keyboard in the real composer's glass container: secure entry only, no dictation or attachments.
    private var passwordComposer: some View {
        ComposerGlass {
            if let failure {
                ComposerErrorCard {
                    HStack(spacing: Metrics.Spacing.s) {
                        Glyph(.alert, size: Metrics.Spacing.l).foregroundStyle(Palette.flag)
                        Text(failure)
                            .font(.threadCaption)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(.horizontal, Metrics.Spacing.s)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                SecureField(
                    "Your computer’s password",
                    text: $password,
                    prompt: Text("Your computer’s password")
                        .foregroundStyle(Palette.fg.opacity(colorScheme.composerPromptOpacity))
                )
                .textContentType(.password)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit(save)
                .tint(Palette.fg)
                .focused($isTyping)
                .padding(.top, Metrics.Spacing.m)
                .padding(.bottom, Metrics.Spacing.xs)
                .padding(.trailing, Metrics.Spacing.s)
                .frame(minHeight: Metrics.ratingMark, alignment: .center)
                .frame(maxWidth: .infinity, alignment: .leading)
                .preference(key: SecretFieldFocused.self, value: isTyping)
                .accessibilityIdentifier(AID.unlockPassword)
                HStack(spacing: Metrics.Spacing.s) {
                    if !typeSize.isAccessibilitySize { Spacer(minLength: Metrics.Spacing.zero) }
                    Button(action: save) {
                        HStack(spacing: Metrics.Spacing.xs) {
                            biometryGlyph
                            Text("Save with \(biometryName)")
                        }
                    }
                    .buttonStyle(
                        .pill(
                            .filled, size: typeSize.isAccessibilitySize ? .row : .compact,
                            isCompactWidth: !typeSize.isAccessibilitySize)
                    )
                    .disabled(password.isEmpty)
                    .accessibilityIdentifier(AID.unlockSave)
                }
                .padding(.bottom, Metrics.Spacing.s)
            }
            .composerGlassRow()
        }
        .readingWidth()
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
    }

    private var biometryGlyph: some View {
        Glyph(vault.status?.biometry.sensor == .touch ? .touchID : .faceID, size: Metrics.Spacing.l)
    }

    private func lead(_ again: UnlockMemory.Again?) -> String {
        switch again {
        case .faceChanged: "\(biometryName) changed, so this iPhone forgot the password."
        case .wrong: "The last one didn’t work."
        case nil:
            "Type your computer’s password here once. If your computer needs permission, choose Unlock from phone in Life’s menu bar."
        }
    }

    private func fact(_ mark: Glyph.Mark, _ line: String) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(mark, size: Metrics.Settings.nameMark).foregroundStyle(Palette.muted)
            Text(line).font(.body15).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The honest catch, one quiet tap away, the same when setting up and managing (the owner, 23 Dec 2026).
    private var moreInfo: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Button {
                isMoreShown.toggle()
            } label: {
                HStack(spacing: Metrics.Spacing.xs) {
                    Text("More info").font(.bodyStrong)
                    Glyph(.fold, size: Metrics.Spacing.content).rotationEffect(.degrees(isMoreShown ? 0 : 180))
                }
                .foregroundStyle(Palette.muted)
                .frame(minHeight: Metrics.askDisc)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if isMoreShown {
                Text("One catch: a harmful program already on your computer could see it too.")
                    .font(.body15).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .frame(maxWidth: Metrics.Settings.unlockWords)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func computerStage(
        _ title: String, _ lead: String, does: String, step: String, state: UnlockState
    ) -> some View {
        SetupStage(
            title: title, lead: lead,
            lines: [
                FinishLine(
                    isAsked ? "This iPhone asked your computer" : "This iPhone asks your computer",
                    isAsked ? .done : .now),
                FinishLine("Press the button in this window", isAsked ? .now : .next),
                FinishLine(does, .next),
            ],
            failure: failure, button: "Open it on my computer", id: AID.unlockDone,
            act: {
                Task {
                    failure = await life.openMacSetupStep(step)
                    isAsked = failure == nil
                }
            },
            others: isOn(state) ? [SetupChoice(words: "Turn off", act: askToTurnOff)] : []
        ) {
            LaptopPicture(screen: .desktop).frame(width: Metrics.Settings.finishLaptop)
        }
    }

    private func save() {
        guard !password.isEmpty else {
            failure = "Type the password first."
            return
        }
        guard UnlockSeal.fits(password) else {
            failure = "Too long to keep here. Unlock needs a shorter password on your computer."
            return
        }
        failure = nil
        isTyping = false
        let typed = password
        password = ""
        let back = picked
        let retryStage = back ?? .setup
        picked = .saving
        Task {
            let result = await life.unlock.save(typed, turnOn: turnOn)
            // Replacing a missing item need not change Unlock's remembered flag.
            vault.revision += 1
            switch result {
            // A tap on Unlock waits for it, and goes on by itself.
            case .kept: if life.unlock.isAwaitingPassword { close() } else { picked = .saved }
            case .cancelled: picked = back
            case .biometryLocked:
                (failure, picked) = (
                    "\(biometryName) is locked. Lock your iPhone and enter your passcode, then try again.",
                    retryStage
                )
            case .refused(let why): (failure, picked) = (why, retryStage)
            case .notKept: (failure, picked) = ("This iPhone couldn’t keep it. Try again.", retryStage)
            }
        }
    }

    /// Why the computer's switch wouldn't go on, nil once it is.
    private func turnOn() async -> String? {
        if settings.value == nil { await life.refreshSettings() }
        guard let setting = settings.value?.setting(SettingsMap.unlockFromPhone), !setting.isUnavailable else {
            return "Your computer didn’t answer. Try again."
        }
        switch await life.changeSetting(setting, to: .bool(true), confirmed: false) {
        case .saved: return nil
        case .refused(let why): return why
        case .passed: return "Try again."
        }
    }

    private func isOn(_ state: UnlockState) -> Bool {
        state.isReady || settings.value?.setting(SettingsMap.unlockFromPhone)?.value.isOn == true
    }

    /// Offered whenever the switch is on, with a password kept here or not.
    @ViewBuilder private func turnOffChoice(_ state: UnlockState) -> some View {
        if isOn(state) { Button("Turn off", action: askToTurnOff).buttonStyle(.pill(.quiet)) }
    }

    private func askToTurnOff() {
        (failure, picked) = (nil, .confirmOff)
    }

    private func turnOff() {
        Task {
            // The password goes whatever the computer answers.
            life.unlock.forget()
            if settings.value == nil { await life.refreshSettings() }
            guard let setting = settings.value?.setting(SettingsMap.unlockFromPhone) else {
                close()
                return
            }
            failure = await life.changeSetting(setting, to: .bool(false), confirmed: true).refusal
            if failure == nil { close() }
        }
    }
}
