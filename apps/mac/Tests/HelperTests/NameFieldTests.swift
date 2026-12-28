import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI
import Testing
@testable import LifeApp

internal struct NameFieldTests {
    private actor AddressGateway: WebAddressGateway {
        var checked: [String] = []
        var picked: String?

        func webAddress() -> WebAddressStatus? { nil }
        func checkWebAddress(_ name: String) -> WebAddressCheck? {
            checked.append(name)
            return .free
        }
        func pickWebAddress(_ name: String?, _ line: @MainActor (WebAddressPickLine) -> Void) async {
            picked = name
            await line(.waiting)
        }
    }

    @Test(
        "web-address-visible-name: the focused editor shows the name checked and picked", .serialized,
        arguments: [false, true])
    @MainActor
    internal func visibleAddressName(paste: Bool) async throws {
        _ = NSApplication.shared
        let supervisor: Supervisor = .init(
            readInfo: { .failure(.unreachable) }, process: { _ in Process() }, refreshVoice: { 0 })
        let gateway: AddressGateway = .init()
        let picker: WebAddressPicker = .init(supervisor: supervisor) { gateway }
        picker.pickOwn()
        let host: NSHostingView<NameField> = .init(rootView: NameField(picker: picker))
        let window: NSWindow = .init(contentRect: host.frame, styleMask: .titled, backing: .buffered, defer: false)
        defer { window.orderOut(nil) }
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        func field(in view: NSView) -> NSTextField? {
            view as? NSTextField ?? view.subviews.lazy.compactMap { field(in: $0) }.first
        }
        let control: NSTextField = try #require(field(in: host))
        #expect(window.makeFirstResponder(control))
        let editor: NSTextView = try #require(control.currentEditor() as? NSTextView)
        editor.insertText("sam", replacementRange: editor.selectedRange())
        await Task.yield()
        host.layoutSubtreeIfNeeded()
        editor.insertText("!", replacementRange: editor.selectedRange())
        await Task.yield()
        host.layoutSubtreeIfNeeded()
        #expect(editor.string == "sam")
        if paste {
            let pasteboard: NSPasteboard = .withUniqueName()
            defer { pasteboard.releaseGlobally() }
            if pasteboard.setString(" Notes!", forType: .string) {
                #expect(editor.readSelection(from: pasteboard))
            } else {
                // An account that only builds has no desktop, so no clipboard: the same words arrive in one piece.
                editor.insertText(" Notes!", replacementRange: editor.selectedRange())
            }
            await Task.yield()
            host.layoutSubtreeIfNeeded()
            #expect(editor.string == "sam-notes")
        }
        #expect(control.currentEditor() === editor)
        #expect(picker.name == editor.string)
        let deadline: ContinuousClock.Instant = ContinuousClock.now + .seconds(20)
        while picker.check == .checking, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        try #require(picker.canContinue)
        await picker.pick()
        // On a busy machine "sam" is checked too, before the paste: the last check is for the name shown.
        #expect(await gateway.checked.last == editor.string)
        #expect(await gateway.picked == editor.string)
    }
}
