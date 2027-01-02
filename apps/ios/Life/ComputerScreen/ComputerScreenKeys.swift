import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// Under the screen: the keyboard's button, clipboard menu, and the displays, and Refocus once he left what a card
/// frames; with the keyboard up, the keys an iPhone's has not.
struct ComputerScreenKeys: View {
    let view: ComputerScreenView
    let hands: ComputerScreenHands
    let screen: ComputerScreen.Screen
    let focus: ComputerScreenFocus
    let cardFill: ComputerScreenCardFill
    let savedCards: ComputerScreenSavedCards
    /// The page has a card's own Done: the keyboard goes by a mark, so no second Done stands where that one comes.
    let isForCard: Bool
    @Environment(Toasts.self) private var toasts
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if !screen.canControl { lookOnly }
            if view.isOutOfReach { outOfReach }
            if let why = view.updateNeeded {
                note(why) { RowButton(title: PhoneCopy.openUpdates) { door.openUpdates() } }
                    .appears(Motion.fade)
            }
            if let problem = view.problem {
                note(problem.message) { dismissProblem }.appears(Motion.fade)
            }
            if fillsCard {
                // His card's key takes Refocus's place.
                if isAwayFromFocus { refocus.frame(maxWidth: .infinity, alignment: .leading) }
                ComputerScreenCardParts(view: view, fill: cardFill)
            }
            HStack(spacing: Metrics.Spacing.s) {
                if hands.isTyping {
                    keys
                } else {
                    if fillsCard {
                        ComputerScreenFillCard(view: view, fill: cardFill, savedCards: savedCards)
                    } else if isAwayFromFocus {
                        refocus
                    }
                    Spacer()
                }
                if screen.displays.count > 1 || screen.supportsPhoneScreen { displays }
                clipboard
                if screen.canControl {
                    ComputerScreenKey(label: hands.isTyping ? (isForCard ? "Hide keyboard" : "Done") : "Type") {
                        hands.isTyping.toggle()
                    } mark: {
                        if hands.isTyping, isForCard {
                            Glyph(.fold, size: Metrics.CompactTab.icon).rotationEffect(.degrees(180))
                        } else {
                            Text(hands.isTyping ? "Done" : "Type").font(.bodyStrong).fixedSize()
                                .padding(.horizontal, Metrics.Spacing.m)
                        }
                    }
                    .accessibilityIdentifier(AID.computerScreenKeyboard)
                }
            }
            .motion(Motion.standard, value: focus.isAway)
            // One line of keys: at the largest text sizes they would run off the screen.
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.bottom, Metrics.Spacing.s)
        .motion(Motion.standard, value: view.updateNeeded)
        .onChange(of: view.updateNeeded) { _, why in
            if let why { AccessibilityNotification.Announcement(why).post() }
        }
        .motion(Motion.standard, value: view.problem)
        // Felt and heard each time, the same words again too.
        .haptic(.impact(weight: .light), trigger: view.problem) { _, now in now != nil }
        .onChange(of: view.problem) { _, now in
            if let now { AccessibilityNotification.Announcement(now.message).post() }
        }
        .onChange(of: view.notice) { _, notice in
            guard let notice else { return }
            toasts.post(
                Toast(mark: .computer, isDone: false, title: notice.message),
                about: .notice("computerDisplay"),
                stay: .seconds(4))
        }
    }

    private var fillsCard: Bool { view.canFillCard && PhoneServices.keepsPaymentCards && !hands.isTyping }
    private var isAwayFromFocus: Bool { focus.isAway && focus.target(on: screen) != nil }

    private var refocus: some View {
        ComputerScreenKey(label: "Refocus") {
            focus.reframe?()
        } mark: {
            Text("Refocus").font(.bodyStrong).fixedSize().padding(.horizontal, Metrics.Spacing.m)
        }
        .accessibilityHint("Back to what the card is about")
        .accessibilityIdentifier(AID.computerScreenRefocus)
        .appears(Motion.fade)
    }

    /// Accessibility is off on the computer: he sees it, and why his taps do nothing. Its step opens from here while the
    /// computer says it is still to do; else trying again is what shows a change, for the computer tells it as a view opens.
    private var lookOnly: some View {
        note(
            "To tap and type here, open System Settings on your computer, then Privacy & Security, then Accessibility, and turn on Life."
        ) {
            ZStack {
                // The longer label holds the room, so a late read moves nothing.
                RowButton(title: PhoneCopy.tryAgain) {}.hidden()
                if let step = settings.value?.accessibilityStepToDo {
                    RowButton(title: "Set up") { setUp(step) }
                } else {
                    RowButton(title: PhoneCopy.tryAgain) { view.open() }
                }
            }
        }
        .task { await settingsActions.refreshSettings() }
    }

    private func setUp(_ step: MacStep) {
        door.open(.setupStep(.init(id: step.id, isRepair: step.status == .broken)), zoom: .system) {
            Task { await settingsActions.refreshSettings() }
        }
    }

    private var outOfReach: some View {
        note("What’s in front runs as administrator. Windows lets it be used only at the computer itself.") {
            EmptyView()
        }
    }

    private var dismissProblem: some View {
        Button {
            view.say(nil)
        } label: {
            Glyph(.close, size: Metrics.CompactTab.icon).foregroundStyle(Palette.muted)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Dismiss")
    }

    private func note(_ words: String, @ViewBuilder action: () -> some View) -> some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        return layout {
            Text(words).font(.line).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
            action()
        }
        // A phone on its side has no room for more, as for the keys below.
        .dynamicTypeSize(...(height == .compact ? DynamicTypeSize.accessibility1 : .accessibility5))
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
            view.say("iPhone clipboard is empty")
            return
        }
        Task {
            switch await view.pasteToComputer(text) {
            case .pasted: done("Pasted to computer")
            case .copiedOnly: done("Copied to computer")
            case .empty: view.say("iPhone clipboard is empty")
            case .tooLarge: view.say("Clipboard text is too large (64 KB max)")
            case .needsUpdate: break  // Said above the keys, with Open Updates.
            case .failed(let why): view.say(why)
            }
        }
    }

    private func copyFromComputer() {
        Task {
            switch await view.copyFromComputer() {
            case .text(let text):
                UIPasteboard.general.string = text
                done("Copied to iPhone")
            case .empty: view.say("Computer clipboard is empty")
            case .image: view.say("Computer clipboard has an image, not text")
            case .tooLarge: view.say("Computer clipboard is too large (64 KB max)")
            case .needsUpdate: break  // Said above the keys, with Open Updates.
            case .failed(let why): view.say(why)
            }
        }
    }

    private func done(_ title: String) {
        view.say(nil)
        toasts.post(
            Toast(mark: .tick, isDone: true, title: title),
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
