import LifeTransport
import LifeUI
import SwiftUI
import UIKit

/// Under the screen: the keyboard's button, clipboard menu, and the displays; with the keyboard up, the keys an iPhone's
/// has not.
struct ComputerScreenKeys: View {
    let view: ComputerScreenView
    let hands: ComputerScreenHands
    let screen: ComputerScreen.Screen
    @Environment(Toasts.self) private var toasts

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if !screen.canControl { lookOnly }
            if view.isOutOfReach { outOfReach }
            HStack(spacing: Metrics.Spacing.s) {
                if hands.isTyping { keys } else { Spacer() }
                if screen.displays.count > 1 || screen.supportsPhoneScreen { displays }
                clipboard
                if screen.canControl {
                    ComputerScreenKey(label: hands.isTyping ? "Done" : "Type") {
                        hands.isTyping.toggle()
                    } mark: {
                        Text(hands.isTyping ? "Done" : "Type").font(.bodyStrong).fixedSize()
                            .padding(.horizontal, Metrics.Spacing.m)
                    }
                    .accessibilityIdentifier(AID.computerScreenKeyboard)
                }
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.bottom, Metrics.Spacing.s)
        .onChange(of: view.notice) { _, notice in
            guard let notice else { return }
            toasts.post(
                Toast(mark: .computer, isDone: false, title: notice.message),
                about: .notice("computerDisplay"),
                stay: .seconds(4))
        }
    }

    /// Accessibility is off on the computer: he sees it, and why his taps do nothing.
    private var lookOnly: some View {
        note(
            "To tap and type here, open System Settings on your computer, then Privacy & Security, then Accessibility, and turn on Life."
        ) { RowButton(title: PhoneCopy.tryAgain) { view.open() } }
    }

    private var outOfReach: some View {
        note("What’s in front runs as administrator. Windows lets it be used only at the computer itself.") {
            EmptyView()
        }
    }

    private func note(_ words: String, @ViewBuilder action: () -> some View) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Text(words).font(.line).foregroundStyle(Palette.fg)
            action()
        }
        .padding(Metrics.Spacing.m)
        .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
        .frame(maxWidth: Metrics.cardReadingWidth)
    }

    private var displays: some View {
        Menu {
            ForEach(screen.displays) { each in
                Button {
                    view.show(display: each.id)
                } label: {
                    if !screen.isPhoneScreen, each.id == screen.display {
                        Label {
                            Text(each.name)
                        } icon: {
                            Glyph.image(.tick)
                        }
                    } else {
                        Text(each.name)
                    }
                }
            }
            if screen.supportsPhoneScreen {
                Divider()
                Button {
                    let bounds = Self.phoneLogicalSize
                    view.showPhoneScreen(width: bounds.width, height: bounds.height)
                } label: {
                    Text("Phone screen")
                    Text("Fits your iPhone, closes when you leave")
                }
            }
        } label: {
            Glyph(screen.isPhoneScreen ? .phone : .computer, size: Metrics.CompactTab.icon).foregroundStyle(Palette.fg)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .glassEffect(.bar.interactive(), in: .circle)
        }
        .accessibilityLabel(screen.isPhoneScreen ? "Phone screen" : "Display")
        .accessibilityIdentifier(AID.computerScreenDisplays)
    }

    private static var phoneLogicalSize: CGSize {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        return scene?.screen.bounds.size ?? CGSize(width: 390, height: 844)
    }

    private var clipboard: some View {
        Menu {
            Section(clipboardHeader) {
                Button {
                    pasteToComputer()
                } label: {
                    Text("Paste to computer")
                    Text("Sends your iPhone clipboard")
                }
                Button {
                    copyFromComputer()
                } label: {
                    Text("Copy from computer")
                    Text("Puts it on this iPhone")
                }
            }
        } label: {
            Glyph(.copy, size: Metrics.CompactTab.icon).foregroundStyle(Palette.fg)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .glassEffect(.bar.interactive(), in: .circle)
        }
        .accessibilityLabel("Clipboard")
        .accessibilityIdentifier(AID.computerScreenClipboard)
    }

    private var clipboardHeader: String {
        switch view.clipboardPreview?.kind {
        case .text:
            if let preview = view.clipboardPreview?.preview, !preview.isEmpty {
                "On computer: \(preview)"
            } else {
                "Computer clipboard is empty"
            }
        case .image: "On computer: image"
        case .tooLarge: "On computer: text over 64 KB"
        case .empty: "Computer clipboard is empty"
        case nil: "Computer clipboard"
        }
    }

    /// Reads `UIPasteboard.general.string` ONLY on explicit tap. Never logs clipboard contents.
    private func pasteToComputer() {
        guard let text = UIPasteboard.general.string, !text.isEmpty else {
            postToast("iPhone clipboard is empty", isDone: false)
            return
        }
        Task {
            switch await view.pasteToComputer(text) {
            case .pasted: postToast("Pasted to computer", isDone: true)
            case .copiedOnly: postToast("Copied to computer", isDone: true)
            case .empty: postToast("iPhone clipboard is empty", isDone: false)
            case .tooLarge: postToast("Clipboard text is too large (64 KB max)", isDone: false)
            case .failed(let why): postToast(why, isDone: false)
            }
        }
    }

    private func copyFromComputer() {
        Task {
            switch await view.copyFromComputer() {
            case .text(let text):
                UIPasteboard.general.string = text
                postToast("Copied to iPhone", isDone: true)
            case .empty: postToast("Computer clipboard is empty", isDone: false)
            case .image: postToast("Computer clipboard has an image, not text", isDone: false)
            case .tooLarge: postToast("Computer clipboard is too large (64 KB max)", isDone: false)
            case .failed(let why): postToast(why, isDone: false)
            }
        }
    }

    private func postToast(_ title: String, isDone: Bool) {
        toasts.post(
            Toast(mark: isDone ? .tick : .copy, isDone: isDone, title: title),
            about: .notice("computerClipboard"),
            stay: .seconds(3))
    }

    private struct Key: Identifiable {
        let id: String
        let mark: String
        let label: String
    }
    private static let named = [
        Key(id: "escape", mark: "esc", label: "Escape"), Key(id: "tab", mark: "tab", label: "Tab"),
        Key(id: "left", mark: "←", label: "Left"), Key(id: "down", mark: "↓", label: "Down"),
        Key(id: "up", mark: "↑", label: "Up"), Key(id: "right", mark: "→", label: "Right"),
    ]
    private static let held: [(ComputerScreen.Modifier, String, String)] = [
        (.command, "⌘", "Command"), (.option, "⌥", "Option"), (.control, "⌃", "Control"), (.shift, "⇧", "Shift"),
    ]
    private static let heldOnWindows: [(ComputerScreen.Modifier, String, String)] = [
        (.control, "Ctrl", "Control"), (.option, "Alt", "Alt"), (.shift, "Shift", "Shift"),
        (.command, "⊞", "Windows"),
    ]

    private var keys: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.zero) {
                key("Paste", "Paste from iPhone", isHeld: false) { pasteToComputer() }
                    .accessibilityIdentifier(AID.computerScreenPaste)
                ForEach(screen.isWindows ? Self.heldOnWindows : Self.held, id: \.0) { modifier, mark, label in
                    let isHeld = hands.modifiers.contains(modifier)
                    key(mark, label, isHeld: isHeld) { hands.toggle(modifier) }
                        .accessibilityAddTraits(isHeld ? .isSelected : [])
                }
                ForEach(Self.named) { each in
                    key(each.mark, each.label, isHeld: false) { hands.press(each.id) }
                }
            }
            .padding(.horizontal, Metrics.Spacing.s)
        }
        .scrollIndicators(.hidden)
        .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
        .clipShape(.rect(cornerRadius: Metrics.Radius.pill))
    }

    private func key(_ mark: String, _ label: String, isHeld: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(mark).font(.bodyStrong).foregroundStyle(isHeld ? Palette.on : Palette.fg)
                .frame(minWidth: Metrics.chip, minHeight: Metrics.chip)
                .padding(.horizontal, Metrics.Spacing.xs)
                .background(isHeld ? Palette.fg : .clear, in: .rect(cornerRadius: Metrics.Radius.control))
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}
