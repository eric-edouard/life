import Carbon
import CoreGraphics
import Foundation
import ScreenRules

/// Puts his phone's touches on the computer, as its own mouse and keyboard would (Accessibility).
@MainActor enum Hands {
    private static let source = CGEventSource(stateID: .hidSystemState)

    static func perform(_ act: ScreenAct) {
        switch act {
        case .moved(let place): mouse(.mouseMoved, place, .left)
        case .dragged(let button, let place):
            mouse(button == .left ? .leftMouseDragged : .rightMouseDragged, place, button)
        case .button(let button, let isDown, let place, let clicks, let modifiers):
            mouse(type(of: button, isDown: isDown), place, button, clicks: clicks, modifiers)
            // Every release, whatever it carries: a drag begun with a modifier ends on a release that names none.
            if !isDown { leaveNoModifierDown() }
        case .scrolled(let dx, let dy):
            let event = CGEvent(
                scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(dy), wheel2: Int32(dx),
                wheel3: 0)
            event?.flags = []
            event?.post(tap: .cghidEventTap)
        case .typed(let text): type(text)
        case .pressed(let key, let modifiers): press(key, modifiers)
        }
    }

    /// `life-screen release`: after one was killed, any button or modifier the computer still counts as down.
    static func letGoOfWhatIsLeftDown() {
        let place = CGEvent(source: nil)?.location ?? .zero
        for button in ScreenButton.allCases
        where CGEventSource.buttonState(.combinedSessionState, button: button.cg) {
            mouse(type(of: button, isDown: false), place, button, clicks: 1)
        }
        leaveNoModifierDown()
    }

    private static func type(of button: ScreenButton, isDown: Bool) -> CGEventType {
        switch (button, isDown) {
        case (.left, true): .leftMouseDown
        case (.left, false): .leftMouseUp
        case (.right, true): .rightMouseDown
        case (.right, false): .rightMouseUp
        }
    }

    private static func mouse(
        _ type: CGEventType, _ place: CGPoint, _ button: ScreenButton, clicks: Int = 0,
        _ modifiers: [ScreenModifier] = []
    ) {
        let event = CGEvent(
            mouseEventSource: source, mouseType: type, mouseCursorPosition: place, mouseButton: button.cg)
        event?.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
        event?.flags = flags(modifiers)
        event?.post(tap: .cghidEventTap)
    }

    /// Words as they are, whatever the keyboard's layout; an event carries at most 20 UTF-16 units.
    private static func type(_ text: String) {
        var piece: [UInt16] = []
        func post() {
            guard !piece.isEmpty else { return }
            for isDown in [true, false] {
                let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: isDown)
                event?.flags = []
                event?.keyboardSetUnicodeString(stringLength: piece.count, unicodeString: piece)
                event?.post(tap: .cghidEventTap)
            }
            piece = []
        }
        for character in text {
            // Return and Tab are keys, not characters, to most fields.
            if character == "\n" || character == "\t" {
                post()
                press(character == "\n" ? "return" : "tab", [])
                continue
            }
            let units = Array(String(character).utf16)
            if piece.count + units.count > 20 { post() }
            piece += units
        }
        post()
    }

    private static func press(_ key: String, _ modifiers: [ScreenModifier]) {
        guard let code = named[key] ?? code(of: key) else {
            type(key)
            return
        }
        for isDown in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: isDown)
            event?.flags = capsLock(of: event).union(own(code)).union(flags(modifiers))
            event?.post(tap: .cghidEventTap)
        }
        leaveNoModifierDown()
    }

    /// An event's flags stay down in the computer's state, under its next key, until a modifier change says otherwise;
    /// that state also updates late, so what was down before can't be read from it. A modifier held at the computer
    /// leaves the state too, as with every move and click of the phone; its own keyboard still types with it.
    private static func leaveNoModifierDown() {
        let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(kVK_Shift), keyDown: false)
        event?.flags = capsLock(of: event)
        event?.post(tap: .cghidEventTap)
    }

    /// All a new event keeps of the computer's state.
    private static func capsLock(of event: CGEvent?) -> CGEventFlags {
        event?.flags.intersection([.maskAlphaShift, .maskNonCoalesced]) ?? []
    }

    /// The flags a key has by itself, as the computer's own keyboard sends it.
    private static func own(_ code: Int) -> CGEventFlags {
        switch code {
        case kVK_LeftArrow, kVK_RightArrow, kVK_UpArrow, kVK_DownArrow: [.maskSecondaryFn, .maskNumericPad]
        case kVK_Home, kVK_End, kVK_PageUp, kVK_PageDown: .maskSecondaryFn
        case kVK_ANSI_Keypad0, kVK_ANSI_Keypad1, kVK_ANSI_Keypad2, kVK_ANSI_Keypad3, kVK_ANSI_Keypad4, kVK_ANSI_Keypad5,
            kVK_ANSI_Keypad6, kVK_ANSI_Keypad7, kVK_ANSI_Keypad8, kVK_ANSI_Keypad9, kVK_ANSI_KeypadDecimal,
            kVK_ANSI_KeypadMultiply, kVK_ANSI_KeypadPlus, kVK_ANSI_KeypadClear, kVK_ANSI_KeypadDivide,
            kVK_ANSI_KeypadEnter, kVK_ANSI_KeypadMinus, kVK_ANSI_KeypadEquals:
            .maskNumericPad
        default: []
        }
    }

    private static func flags(_ modifiers: [ScreenModifier]) -> CGEventFlags {
        modifiers.reduce(into: []) { flags, modifier in
            switch modifier {
            case .command: flags.insert(.maskCommand)
            case .control: flags.insert(.maskControl)
            case .option: flags.insert(.maskAlternate)
            case .shift: flags.insert(.maskShift)
            }
        }
    }

    private static let named: [String: Int] = [
        "delete": kVK_Delete, "down": kVK_DownArrow, "end": kVK_End, "escape": kVK_Escape, "home": kVK_Home,
        "left": kVK_LeftArrow, "pageDown": kVK_PageDown, "pageUp": kVK_PageUp, "return": kVK_Return,
        "right": kVK_RightArrow, "space": kVK_Space, "tab": kVK_Tab, "up": kVK_UpArrow,
    ]

    /// The key that writes `character` on his layout, so a shortcut is the one its app names (⌘Z on AZERTY).
    private static func code(of character: String) -> Int? {
        guard let layout = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
            let raw = TISGetInputSourceProperty(layout, kTISPropertyUnicodeKeyLayoutData)
        else { return nil }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
        return data.withUnsafeBytes { bytes in
            guard let keys = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
            return (0..<128).first { code in
                var (dead, count) = (UInt32(0), 0)
                var made = [UniChar](repeating: 0, count: 4)
                let status = UCKeyTranslate(
                    keys, UInt16(code), UInt16(kUCKeyActionDown), 0, UInt32(LMGetKbdType()),
                    OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, made.count, &count, &made)
                return status == noErr && String(utf16CodeUnits: made, count: count) == character.lowercased()
            }
        }
    }
}

extension ScreenButton { fileprivate var cg: CGMouseButton { self == .left ? .left : .right } }
