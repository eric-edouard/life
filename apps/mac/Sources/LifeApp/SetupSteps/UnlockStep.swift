import AppKit
import LifeAppCore
import SwiftUI

/// Mac onboarding step for Unlock from iPhone: enables `host.unlockFromPhone`, registers the embedded root
/// `SMAppService.daemon` (guiding Login Items approval), and grants Accessibility so Life can reveal the hidden
/// Touch ID password field and type the password sent from the owner's iPhone.
struct UnlockStep: View {
    let setup: Setup

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.unlockAnswer,
            isAnswerOn: !setup.isSavingUnlock,
            act: answer
        ) {
            Part(at: 0) { Question("Unlock this Mac from your iPhone?") }
            Part(at: 1) {
                Lead(
                    "One tap with Touch ID or Face ID on your iPhone unlocks this Mac, even when macOS hides the password field."
                )
            }
            Part(at: 2) {
                Tile {
                    VStack(alignment: .leading, spacing: Brand.Spacing.m) {
                        prerequisiteRow(
                            title: "Background unlock helper",
                            done: setup.isUnlockEnabled && !setup.unlockNeedsLoginItemsApproval,
                            waiting: setup.unlockAskedLoginItems && setup.unlockNeedsLoginItemsApproval,
                            detail: setup.unlockNeedsLoginItemsApproval
                                ? "Allow Life in Login Items & Extensions so it can wake the hidden password field."
                                : "Wakes and reveals the Touch ID lock screen password field under Life.app.",
                            actionTitle: setup.unlockNeedsLoginItemsApproval ? "Open Login Items" : nil,
                            action: { setup.openUnlockLoginItems() }
                        )
                        prerequisiteRow(
                            title: "Accessibility",
                            done: setup.isUnlockAccessibilityAllowed,
                            waiting: setup.unlockAskedAccessibility && !setup.isUnlockAccessibilityAllowed,
                            detail: setup.isUnlockAccessibilityAllowed
                                ? "Life can type the password your iPhone sends on the lock screen."
                                : "Lets Life type the password your iPhone sends on the lock screen.",
                            actionTitle: setup.isUnlockEnabled && !setup.isUnlockAccessibilityAllowed
                                ? "Open Accessibility" : nil,
                            action: askAccessibility
                        )
                    }
                }
            }
            Part(at: 3) {
                PrivacyLine(
                    "Your iPhone keeps the password behind Touch ID or Face ID. Nothing of it is stored on this Mac. Save your password in Life on your iPhone after setup."
                )
            }
            if let why = setup.saveWhy {
                Part(at: 4) {
                    Text(why)
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.flag)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .task { await setup.enterUnlock() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            readAccess()
        }
    }

    private func answer() {
        Task { await setup.answerUnlock() }
    }

    private func askAccessibility() {
        Task { await setup.askUnlockAccessibility() }
    }

    private func readAccess() {
        Task { await setup.readUnlockAccess() }
    }

    @ViewBuilder
    private func prerequisiteRow(
        title: String,
        done: Bool,
        waiting: Bool,
        detail: String,
        actionTitle: String?,
        action: @escaping () -> Void
    ) -> some View {
        HStack(alignment: .top, spacing: Brand.Spacing.m) {
            if done {
                Image(systemName: "checkmark")
                    .font(Brand.system(size: Brand.FontSize.statusGlyph, weight: .bold))
                    .foregroundStyle(Brand.on)
                    .frame(width: Brand.Size.statusSymbol, height: Brand.Size.statusSymbol)
                    .background(Brand.ok, in: Circle())
                    .padding(.top, Brand.Spacing.xs)
            } else if waiting {
                Spinner()
                    .padding(.top, Brand.Spacing.xs)
            } else {
                Circle()
                    .fill(Brand.tint)
                    .frame(width: Brand.Size.statusSymbol, height: Brand.Size.statusSymbol)
                    .padding(.top, Brand.Spacing.xs)
            }
            VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                Text(title)
                    .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                Text(detail)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: Brand.Spacing.s)
            if let actionTitle {
                Chip(words: actionTitle, small: true, act: action)
            }
        }
    }
}
