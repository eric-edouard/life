import AppKit
import SwiftUI

/// The menu bar's window (the design's `.menu`): one row per integration he turned on, what needs him first, then what
/// Life would otherwise hide behind a step. Dark, always: the brand has no light mode.
struct MenuBar: View {
  let supervisor: Supervisor

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(rows) { IntegrationRow(integration: $0) }
      Color.clear.frame(height: 6)
      actions
    }
    .padding(6)
    .frame(width: 300)
    .font(Brand.sans(13.5))
    .foregroundStyle(Brand.fg)
    .environment(\.colorScheme, .dark)
    .task { await supervisor.refreshIntegrations() }
  }

  /// The rows: nothing while Life isn't started, else what is broken or waits on him, then the list's own order.
  private var rows: [Integration] {
    guard supervisor.info?.started == true else { return [] }
    let on = supervisor.integrations.filter(\.isOn)
    return on.filter(needsHim) + on.filter { !needsHim($0) }
  }

  private func needsHim(_ i: Integration) -> Bool {
    i.state == "broken" || i.state == "waiting_on_user"
  }

  private var actions: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 0) {
        Menu("Voice") {
          Button("Export recordings…") { Task { await archive("export") } }
          Button("Import an export…") { Task { await archive("import") } }
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        Spacer(minLength: 0)
      }
      .menuRow()
      Button("Open Life on your phone") { SetupWindow.show(supervisor: supervisor, step: "phone") }
        .buttonStyle(.plain)
        .menuRow()
      Button("Quit Life") {
        supervisor.stop()
        NSApp.terminate(nil)
      }
      .buttonStyle(.plain)
      .menuRow()
    }
    .font(Brand.sans(13.5, 600))
  }

  /// Recordings out, or a Life export in, as the helper makes them (`life voice export|import`): a folder, chosen in
  /// the Mac's own panel.
  private func archive(_ verb: String) async {
    let url: URL?
    if verb == "export" {
      let panel = NSSavePanel()
      panel.nameFieldStringValue = "Voice export \(Date().formatted(.iso8601.year().month().day()))"
      panel.canCreateDirectories = true
      url = panel.runModal() == .OK ? panel.url : nil
    } else {
      let panel = NSOpenPanel()
      panel.canChooseDirectories = true
      panel.canChooseFiles = false
      panel.message = "Choose a folder made by Export recordings…"
      url = panel.runModal() == .OK ? panel.url : nil
    }
    guard let url else { return }
    _ = await Helper.run(["voice", verb, url.path])
    await supervisor.refreshIntegrations()
  }
}

/// One integration's row: its state as a dot, its name, and under it why it waits or what it is reading.
private struct IntegrationRow: View {
  let integration: Integration

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      // A dot, not a word: what needs him is the flag's colour (the design's `.d`).
      Circle().fill(dot).frame(width: 8, height: 8).padding(.top, 6)
      VStack(alignment: .leading, spacing: 2) {
        Text(integration.name)
        if let line {
          Text(line)
            .font(Brand.sans(12))
            .foregroundStyle(integration.state == "broken" ? Brand.flag : Brand.muted)
        }
      }
      Spacer(minLength: 0)
    }
    .menuRow()
  }

  private var dot: Color {
    switch integration.state {
    case "connecting": Brand.ai
    case "broken", "waiting_on_user": Brand.flag
    default: Brand.faint
    }
  }

  /// Under the name: what keeps it from working, else what it is reading; nothing while it simply works.
  private var line: String? {
    if let why = integration.why { return why }
    return integration.state == "connecting" ? integration.backfill : nil
  }
}

extension View {
  /// A menu row's hit area and highlight: full width, the design's 6 by 10 padding, cream at a tenth under the pointer.
  func menuRow() -> some View { modifier(MenuRow()) }
}

private struct MenuRow: ViewModifier {
  @State private var over = false

  func body(content: Content) -> some View {
    content
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.vertical, 6)
      .padding(.horizontal, 10)
      .background(over ? Brand.tint : Color.clear, in: RoundedRectangle(cornerRadius: 7))
      .contentShape(Rectangle())
      .onHover { over = $0 }
  }
}

/// Life's L in the menu bar, with the flag's dot while any integration is broken (the design's `.badge`).
struct MenuBarIcon: View {
  let broken: Bool

  var body: some View {
    Image(nsImage: broken ? Self.marked : Self.mark)
      .accessibilityLabel(broken ? "Life: something needs you" : "Life")
  }

  /// The L as `scripts/app.ts` makes it (`life-l.pdf`, from `assets/brand/life-l.svg`): a template image, so macOS
  /// paints it in the bar's own text colour.
  private static let mark: NSImage = {
    let image = NSImage(named: "life-l")!
    image.isTemplate = true
    return image
  }()

  /// The same L with the dot: a drawn image can't be a template (the dot would take the bar's colour too), so the L is
  /// painted in the bar's text colour here, black or white by its appearance.
  private static let marked: NSImage = {
    let height: CGFloat = 18
    let size = NSSize(width: height * mark.size.width / max(mark.size.height, 1), height: height)
    return NSImage(size: size, flipped: false) { _ in
      let appearance = NSAppearance.currentDrawing()
      mark.draw(in: NSRect(origin: .zero, size: size))
      (appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor.white : .black).setFill()
      NSRect(origin: .zero, size: size).fill(using: .sourceAtop)
      Brand.flag(appearance).setFill()
      NSBezierPath(ovalIn: NSRect(x: size.width - 7, y: size.height - 7, width: 7, height: 7)).fill()
      return true
    }
  }()
}
