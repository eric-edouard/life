import AppKit
import SwiftUI

/// An integration as the gateway reads it (`apps/server/src/host/integrations.ts`, `/status/integrations`): what he
/// turned on, what it takes of him, and where it stands now. Every screen shows this one list.
struct Integration: Decodable, Identifiable {
  /// The backfill's line for a source: "reading 2019, about 3 hours left", or its paused import's.
  let backfill: String?
  /// On a messaging integration: whether its bridge holds an active linked session (for WhatsApp, optional sending).
  let bridgeLinked: Bool?
  /// "ai", "voice", "sources", "messaging" or "phone": the group setup's steps walk.
  let group: String
  /// What it holds, as one line: "48,000 messages since 2014".
  let holds: String?
  /// The ranges it offers to read his history from, when it offers any.
  let howFarBack: HowFarBack?
  /// The app whose own icon it wears, or the design's glyph (`imessage`, `claude`, `voice`…).
  let icon: String
  let id: String
  /// Setup never offers it (Gmail, Apple Health, Payments, an export not imported): the server's call.
  let isHiddenInSetup: Bool?
  let name: String
  /// On a messaging integration: true only when its bridge needs app keys or signing in on this Mac.
  let needsSignIn: Bool?
  /// What leaves the Mac for it, in one sentence.
  let privacy: String
  /// What it takes of his, in the order he meets it.
  let requirements: [Requirement]
  /// Where it stands.
  let state: State
  /// What it is good for: his question, and the answer Life gives.
  let value: Value
  /// What keeps it from working, when it waits on him or is broken.
  let why: String?

  /// Whether he turned it on: anything but off has a row in the menu.
  var isOn: Bool { state != .off }

  /// The network name for a messaging integration (`network:<name>`), else nil.
  var network: String? {
    id.hasPrefix("network:") ? String(id.dropFirst("network:".count)) : nil
  }

  /// Its Full Disk Access requirement, which macOS grants by hand in System Settings: none when it needs none.
  var fullDiskAccessRequirement: Requirement? {
    requirements.first { $0.kind == "permission" && $0.check == "full_disk_access" }
  }

  /// Whether it can't be read without Full Disk Access.
  var needsFullDiskAccess: Bool { fullDiskAccessRequirement != nil }

  /// Whether its Full Disk Access requirement is still missing.
  var isMissingFullDiskAccess: Bool { fullDiskAccessRequirement?.done == false }

  /// The app's own icon while this Mac has that app, else a rounded square with the name's first letter: an integration
  /// wears what he knows it by.
  @ViewBuilder
  static func icon(_ name: String, size: CGFloat) -> some View {
    if let path = appPaths[name], FileManager.default.fileExists(atPath: path) {
      Image(nsImage: NSWorkspace.shared.icon(forFile: path))
        .resizable()
        .frame(width: size, height: size)
    } else {
      RoundedRectangle(cornerRadius: size * 0.22)
        .fill(Brand.tint)
        .frame(width: size, height: size)
        .overlay {
          Text(name.prefix(1).uppercased()).font(Brand.sans(size * 0.5, 650)).foregroundStyle(Brand.fg)
        }
    }
  }

  /// Where each icon's app lives on a Mac, when it is installed at all.
  private static let appPaths = [
    "imessage": "/System/Applications/Messages.app",
    "mail": "/System/Applications/Mail.app",
    "notes": "/System/Applications/Notes.app",
    "photos": "/System/Applications/Photos.app",
    "phone": "/System/Applications/FaceTime.app",
    "screen": "/System/Applications/System Settings.app",
    "whatsapp": "/Applications/WhatsApp.app",
    "telegram": "/Applications/Telegram.app",
    "line": "/Applications/LINE.app",
    "messenger": "/Applications/Messenger.app",
    "claude": "/Applications/Claude.app",
  ]

  /// Where an integration stands, as the gateway names it: off, waiting on him, connecting, working or broken.
  enum State: String, Decodable {
    case off
    case waitingOnUser = "waiting_on_user"
    case connecting
    case working
    case broken
  }

  /// "How far back" it reads his history from: the ranges, and the one he picked.
  struct HowFarBack: Decodable {
    let choices: [Choice]
    let picked: String?

    /// One range: its day, what it would cost in time and tokens, whether it is Life's pick, and its own words.
    struct Choice: Decodable, Identifiable {
      let from: String
      let hours: Double
      let label: String
      let pick: Bool?
      let tokens: Double
      let usd: Double?
      var id: String { from }
    }
  }

  /// What it is good for, in his own question and Life's answer.
  struct Value: Decodable {
    let answer: String
    let ask: String
  }

  /// One thing it takes of his, and whether he has given it.
  struct Requirement: Decodable {
    /// The permission it needs, "full_disk_access" among them.
    let check: String?
    let done: Bool
    /// "permission", "sign_in", "key", "credits", "install" or "device".
    let kind: String
    /// The key's name, for a `key` requirement.
    let name: String?
    /// Where he gets a key or fixes a sign-in.
    let opens: String?
    /// What to install, or which device it wants ("pendant", "phone").
    let what: String?
    /// Whose sign-in it wants: "google", "network" or "claude".
    let with: String?
  }
}
