import AppKit
import SwiftUI

/// Life's setup window: the steps a Mac needs before Life runs on it, at the step he last reached. A stub for now,
/// holding one word: the steps come next, over the integrations the watcher reads.
enum SetupWindow {
  /// The window, kept between openings: opening setup again brings back the same one, with its place in the steps.
  @MainActor private static var window: NSWindow?

  @MainActor
  static func show(supervisor: Supervisor, step: String? = nil) {
    if let window {
      NSApp.activate()
      window.makeKeyAndOrderFront(nil)
      return
    }
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 780, height: 620),
      styleMask: [.titled, .closable, .fullSizeContentView], backing: .buffered, defer: false)
    window.appearance = NSAppearance(named: .darkAqua)
    window.title = "Life"
    window.titlebarAppearsTransparent = true
    window.titleVisibility = .hidden
    window.backgroundColor = .black
    window.isReleasedWhenClosed = false
    window.contentView = NSHostingView(
      rootView: Text("Setup").font(Brand.sans(26, 650)).foregroundStyle(Brand.fg).frame(
        maxWidth: .infinity, maxHeight: .infinity))
    window.center()
    self.window = window
    NSApp.activate()
    window.makeKeyAndOrderFront(nil)
  }
}
