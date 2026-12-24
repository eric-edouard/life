import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Unlock's sheet: giving this iPhone the key, managing it, and what only the computer can allow first.
struct UnlockSheet: View {
    private enum Stage: Hashable {
        case setup, change, saving, saved, manage, confirmOff, allowTyping, removeOld, other
    }

    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.scenePhase) private var scenePhase
    @State private var picked: Stage?
    /// The password as typed: in this view's state alone, emptied on Save, on closing and when the app leaves the front.
    @State private var password = ""
    @State private var failure: String?
    @State private var isAsked = false
    @State private var isMoreShown = false

    var body: some View {
        let state = life.unlock.state(settings.value)
        VStack(spacing: Metrics.Spacing.l) { content(picked ?? first(state), state) }
            .motion(Motion.standard, value: picked)
            .sheetScroll { SheetHeader(close: close) }
            .fittedSheet()
            .task { await life.refreshSettings() }
            .onChange(of: scenePhase) { _, phase in
                if phase != .active { password = "" }
            }
            .onDisappear {
                password = ""
                life.unlock.gate = nil
            }
    }

    /// Where the sheet opens, from where Unlock stands.
    private func first(_ state: UnlockState) -> Stage {
        switch (life.unlock.gate, state) {
        case (.allowTyping, _): .allowTyping
        case (.removeOldUnlock, _), (_, .oldUnlockThere): .removeOld
        case (_, .ready): .manage
        case (_, .off), (_, .noPassword): .setup
        default: .other
        }
    }

    @ViewBuilder private func content(_ stage: Stage, _ state: UnlockState) -> some View {
        switch stage {
        case .setup, .change: entry(isChange: stage == .change, state: state)
        case .saving:
            UnlockKeyPicture(teeth: UnlockKeyPicture.longest)
            words("Look at your iPhone")
        case .saved:
            UnlockKeyPicture(teeth: UnlockKeyPicture.longest, isKept: true)
            words("Your iPhone has the key", "Not tried yet. The first unlock shows if the password is right.")
            let isOpen = settings.value?.hostUnlock?.isLocked == false
            Button(isOpen ? "Done" : "Unlock now") {
                if !isOpen { Task { _ = await life.unlockHostOutcome() } }
                close()
            }
            .buttonStyle(.pill(.filled))
        case .manage:
            UnlockKeyPicture(teeth: UnlockKeyPicture.longest, isKept: true)
            words(
                "Unlock is on",
                (state.note == "Not tried yet" ? "Not tried yet. " : "")
                    + "Your computer’s password stays on this iPhone, behind Face ID.")
            Button("Change the password") { picked = .change }.buttonStyle(.pill(.quiet))
            Button("Turn off") { picked = .confirmOff }.buttonStyle(.pill(.quiet))
            moreInfo
        case .confirmOff:
            UnlockKeyPicture(teeth: UnlockKeyPicture.longest, isKept: true)
            words("Turn off Unlock?", "This iPhone forgets the password. You can type it again any time.")
            HStack(spacing: Metrics.Spacing.s) {
                Button("Cancel") { picked = .manage }.buttonStyle(.pill(.quiet))
                Button("Turn off", action: turnOff).buttonStyle(.pill(.filled))
            }
            SettingsFailure(text: failure)
        case .allowTyping:
            computerStage(
                "Let Life type there", "Your computer has to allow it once.", does: "Turn on Life in the list",
                step: "permission:accessibility")
        case .removeOld:
            let isUnsafe = settings.value?.hostUnlock?.isUnsafe == true
            computerStage(
                isUnsafe ? "Remove the rest of the old Unlock" : "Remove the old Unlock first",
                isUnsafe ? "Until then, your computer could open without a password." : "Then the new one can work.",
                does: "Enter your computer’s password", step: "unlock")
        case .other:
            UnlockSheetLook(state: state, close: close)
        }
    }

    private func words(_ title: String, _ lead: String? = nil) -> some View {
        VStack(spacing: Metrics.Spacing.s) {
            Text(title).font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            if let lead { Text(lead).font(.body15).foregroundStyle(Palette.muted) }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func entry(isChange: Bool, state: UnlockState) -> some View {
        let again: UnlockMemory.Again? = if case .noPassword(let why) = state { why } else { nil }
        UnlockKeyPicture(teeth: password.count)
        words(
            isChange ? "Change the password" : again == nil ? "Give this iPhone the key" : "Type it again",
            isChange ? "The new one replaces the old one here." : lead(again))
        SignInField(prompt: "Your computer’s password", text: $password, content: .password, isSecret: true)
        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag).multilineTextAlignment(.center) }
        Button("Save with Face ID", action: save).buttonStyle(.pill(.filled))
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            fact(.phone, "Kept only on this iPhone, behind Face ID.")
            fact(.computer, "Life uses it for a moment, to type it.")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        moreInfo
    }

    private func lead(_ again: UnlockMemory.Again?) -> String {
        switch again {
        case .faceChanged: "Face ID changed, so this iPhone forgot the password."
        case .wrong: "The last one didn’t work."
        case nil: "Type your computer’s password once. It becomes the key."
        }
    }

    private func fact(_ mark: Glyph.Mark, _ line: String) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(mark, size: 16).foregroundStyle(Palette.muted)
            Text(line).font(.line).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// The honest catch, one quiet tap away, the same when setting up and managing (the owner, 23 Dec 2026).
    private var moreInfo: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Button {
                isMoreShown.toggle()
            } label: {
                HStack(spacing: Metrics.Spacing.xs) {
                    Text("More info").font(.lineStrong)
                    Glyph(.fold, size: 14).rotationEffect(.degrees(isMoreShown ? 0 : 180))
                }
                .foregroundStyle(Palette.muted)
                .frame(minHeight: Metrics.askDisc)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if isMoreShown {
                Text("One catch: a harmful program already on your computer could see it too.")
                    .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func computerStage(_ title: String, _ lead: String, does: String, step: String) -> some View {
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
            }
        ) {
            LaptopPicture(screen: .blank).frame(width: Metrics.Settings.sleepLaptop)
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
        let typed = password
        password = ""
        let back = picked
        picked = .saving
        Task {
            guard await life.unlock.save(typed) else {
                picked = back
                return
            }
            if let setting = settings.value?.setting(SettingsMap.unlockFromPhone), !setting.value.isOn {
                if let why = await life.changeSetting(setting, to: .bool(true), confirmed: false).refusal {
                    failure = why
                    picked = .setup
                    return
                }
            }
            picked = .saved
        }
    }

    private func turnOff() {
        guard let setting = settings.value?.setting(SettingsMap.unlockFromPhone) else { return }
        Task {
            // The password goes whatever the computer answers.
            life.unlock.forget()
            failure = await life.changeSetting(setting, to: .bool(false), confirmed: true).refusal
            if failure == nil { close() }
        }
    }
}
