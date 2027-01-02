import AppKit
import LifeAppCore
import SwiftUI

struct UnlockStep: View {
    let setup: Setup

    private func answer() {
        Task { await setup.answerUnlock() }
    }

    var body: some View {
        SetupPage(
            setup: setup,
            answer: setup.unlockAnswer,
            isAnswerOn: !setup.unlock.isSaving,
            act: answer
        ) {
            Part(at: 0) { Question("Unlock this Mac from your phone?") }
            Part(at: 1) {
                Lead("Approve each unlock on your phone with your face or fingerprint.")
            }
            Part(at: 2) {
                Tile {
                    HStack(alignment: .top, spacing: Brand.Spacing.m) {
                        Circle()
                            .fill(Brand.tint)
                            .frame(width: Brand.Size.statusSymbol, height: Brand.Size.statusSymbol)
                            .padding(.top, Brand.Spacing.xs)
                        VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                            Text(row.title)
                                .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                            Text(row.detail)
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: Brand.Spacing.s)
                    }
                }
            }
            Part(at: 3) {
                PrivacyLine(
                    "Once set up, your phone sends the password for each unlock. Life never saves it on this Mac."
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
            refresh()
        }
    }

    private func refresh() {
        Task {
            await setup.refresh()
        }
    }

    private var row: (title: String, detail: String) {
        switch setup.unlock.action {
        case .pair:
            ("Pair your phone first", "After pairing, choose Unlock from phone in Life’s Mac menu.")
        case .register:
            ("Background unlock helper", "Allow Life to wake the password field while this Mac is locked.")
        case .loginItems:
            ("Allow Life in the background", "Turn on Life in Login Items & Extensions, then come back here.")
        case .accessibility:
            (
                PermissionID.accessibility.title(macOSMajor: setup.macOSMajorVersion),
                "Allow Life to type the password your phone sends on the lock screen."
            )
        case .enable:
            ("Mac permissions granted", "Turn on unlock here, then finish on your phone.")
        case .finish:
            ("Finish on your phone", "In Life, open Settings and choose Computer to check or save your Mac password.")
        case .retry:
            ("Can’t confirm access", "Life needs to check this Mac and your paired phone before continuing.")
        }
    }
}
