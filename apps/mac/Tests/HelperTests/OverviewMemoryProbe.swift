import AppKit
import Darwin
import LifeAppWire
import LifeWire
import SwiftUI
import Testing
@testable import LifeApp

/// Measurement only; never landed. One arm a process: `LIFE_MEM_ARM` = map | panels | activity | tour, `+ax` to read
/// the accessibility tree at each stop, as a screen reader would.
@MainActor
@Suite("Overview memory probe", .enabled(if: ProcessInfo.processInfo.environment["LIFE_MEM_ARM"] != nil))
internal struct OverviewMemoryProbe {
    private func size() -> String {
        var zone = malloc_statistics_t()
        malloc_zone_statistics(malloc_default_zone(), &zone)
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
        _ = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return "footprint \(info.phys_footprint >> 20) MB, live \(zone.size_in_use >> 10) KB in \(zone.blocks_in_use)"
    }

    private func page(_ layer: String, _ part: Int) throws -> ActivityPage {
        let lines = (0..<200).map { index -> [String: Any] in
            [
                "id": "\(layer):\(part):\(index)", "at": "2026-12-22T17:44:10.000Z",
                "words": "Updated: made-up line \(index)", "detail": String(repeating: "made up ", count: 12),
                "isFailure": false, "layer": "memory", "opens": [] as [String], "times": 1,
                "raw": [
                    "kind": "made.up", "text": String(repeating: "made up words ", count: 60),
                    "n": Array(0..<40),
                ] as [String: Any],
            ]
        }
        let whole: [String: Any] = ["cursor": (part < 3 ? "\(part + 1)" : NSNull()) as Any, "lines": lines]
        return try JSONDecoder.life().decode(ActivityPage.self, from: JSONSerialization.data(withJSONObject: whole))
    }

    private func pump(_ view: NSView?, ax: Bool) async throws {
        for _ in 0..<6 {
            view?.layoutSubtreeIfNeeded()
            view?.displayIfNeeded()
            try await Task.sleep(for: .milliseconds(80))
        }
        if ax, let view { _ = autoreleasepool { RenderedSetupHarness.accessibilityTree(of: view).count } }
    }

    private func tour(_ arm: String, ax: Bool) async throws {
        let fake = try FakeOverview("all-good")
        for layer in ActivityPage.Layer.allCases {
            for part in 0...3 {
                let path = OverviewHost.activityPath(layer, cursor: part == 0 ? nil : "\(part)")
                fake.pages[path] = .success(try page(layer.rawValue, part))
            }
        }
        OverviewWindow.show(model: fake.model, in: NSWindow.life(NSSize(width: 1100, height: 818), resizable: true))
        await FakeOverview.eventually("the map") { fake.model.state != nil }
        let view = OverviewWindow.window?.contentView
        try await pump(view, ax: ax)
        if arm == "panels" || arm == "tour" {
            for id in ["whatsapp", "voice", "memory", "agents", "phone-app", "ai", "backup"] {
                fake.model.selected = id
                try await pump(view, ax: ax)
            }
            fake.model.selected = nil
        }
        if arm == "activity" || arm == "tour" {
            fake.model.showsActivity = true
            for layer in ActivityPage.Layer.allCases {
                fake.model.layer = layer
                try await pump(view, ax: ax)
                fake.model.readMoreActivity()
                try await pump(view, ax: ax)
            }
        }
        print("PROBE   open: \(size()), lines \(fake.model.lines.count)")
        OverviewWindow.close()
    }

    private static let names = [
        "WhatsApp", "iMessage", "Instagram", "LINE", "Messenger", "LinkedIn", "Telegram", "Gmail", "Mail", "GitHub",
        "Pendant", "Calls", "Photos", "Screen Time", "Notes", "Health", "ChatGPT", "Claude",
    ]

    /// Eighteen words drawn one way: which way keeps something once its window closed.
    @ViewBuilder private func words(_ arm: String) -> some View {
        VStack {
            ForEach(Self.names, id: \.self) { name in
                switch arm {
                case "title": Text(name).font(Brand.sans(30, Brand.Weight.semibold))
                case "digits": Text("\(name) 14 messages").font(Brand.sans(13)).monospacedDigit()
                case "numeric":
                    Text("\(name) 14 messages").font(Brand.sans(13)).contentTransition(.numericText())
                case "offset": Text(name).font(Brand.sans(13)).offset(y: 0.37)
                default: Text(name).font(Brand.sans(13))
                }
            }
        }
        .frame(width: 900, height: 780)
    }

    private func plain(_ arm: String) async throws {
        let window = NSWindow.life(NSSize(width: 1100, height: 818), resizable: true)
        window.contentView = NSHostingView(rootView: words(arm))
        window.makeKeyAndOrderFront(nil)
        try await pump(window.contentView, ax: false)
        print("PROBE   open: \(size())")
        window.close()
        Task { window.contentView = nil }
    }

    private func sudo(_ arguments: [String], into file: String) async throws {
        let tool = Process()
        tool.executableURL = URL(filePath: "/usr/bin/sudo")
        tool.arguments = ["-n"] + arguments
        FileManager.default.createFile(atPath: file, contents: nil)
        tool.standardOutput = try FileHandle(forWritingTo: URL(filePath: file))
        tool.standardError = tool.standardOutput
        try tool.run()
        for _ in 0..<120 where tool.isRunning { try await Task.sleep(for: .seconds(1)) }
    }

    @Test("overview memory probe")
    internal func measures() async throws {
        let arm = try #require(ProcessInfo.processInfo.environment["LIFE_MEM_ARM"])
        NSApplication.shared.setActivationPolicy(.prohibited)
        NSApplication.shared.finishLaunching()
        OverviewWindow.activate = {
            // a test never comes to the front
        }
        print("PROBE \(arm) before: \(size())")
        for round in 1...8 {
            if arm != "map", arm != "graph" { try await plain(arm) } else { try await tour("map", ax: false) }
            try await Task.sleep(for: .seconds(3))
            print("PROBE \(arm) closed \(round): \(size())")
            if arm == "graph", round == 3 || round == 8 {
                try await sudo(
                    ["/usr/bin/leaks", "--fullStacks", "--outputGraph=/tmp/probe-\(round).memgraph", "\(getpid())"],
                    into: "/tmp/probe-leaks-\(round).txt")
            }
        }
    }
}
