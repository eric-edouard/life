import AppKit
import SwiftUI

/// A Copy chip: puts `text` on the pasteboard, checks the OS result, then shows "Copied" (or "Couldn’t copy" on failure).
internal struct CopyChip: View {
    private enum Feedback { case idle, copied, failed }

    internal let text: String
    @State private var feedback: Feedback = .idle

    internal var body: some View {
        Chip(words: label) { copy() }
    }

    private var label: String {
        switch feedback {
        case .idle: "Copy"
        case .copied: "Copied"
        case .failed: "Couldn’t copy"
        }
    }

    private func copy() {
        NSPasteboard.general.clearContents()
        let ok = NSPasteboard.general.setString(text, forType: .string)
        feedback = ok ? .copied : .failed
        Task {
            do { try await Task.sleep(for: Brand.Motion.copiedFor) } catch { return }
            feedback = .idle
        }
    }
}
