import LifeUI
import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "Mac"
    static let phone = device
    static let setPasscode = "Set a password for your Mac user in System Settings, then try again."
    static let permissionsHolder = "this Mac"
    static let openSettings = "Open System Settings"
    static let settings = "System Settings"
    static let microphoneOff =
        "The microphone is off for Life in System Settings, Privacy & Security, Microphone."
    static let allowMicrophone: String? = "Allow it in System Settings, Privacy & Security, Microphone"
    static let photosOff = "To save it, allow Photos in System Settings, Privacy & Security"
    static let systemDidNotAsk = "macOS didn’t ask. Try again, or allow it in System Settings."
    static let updateInstruction: String? =
        "Choose Check for Updates… or Update available… from Life’s menu bar icon."
    static let vaultDeviceGroup = "In this Mac’s Keychain"
    static let vaultComputerGroup = "Kept by Life on your computer"
    static let vaultCardsAbsenceNote = "Kept on your phone. This Mac keeps logins only."
    static let vaultSyncDeviceNote = " This Mac syncs logins only. Sync cards on your phone."
    static let vaultComputerPasswordAlso = ["Mac password", "Unlock", "Run once", "Administrator"]
}

extension View {
    func pointerRow(selected: Bool = false) -> some View {
        background {
            if selected {
                RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)
                    .fill(Palette.tint)
                    .padding(.horizontal, -Metrics.Spacing.s)
            }
        }
        .hoverEffect(.highlight)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
