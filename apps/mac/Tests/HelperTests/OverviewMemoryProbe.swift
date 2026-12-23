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

    @Test("overview memory probe")
    internal func measures() async throws {
        let words = try #require(ProcessInfo.processInfo.environment["LIFE_MEM_ARM"]).split(separator: "+")
        let ax = words.count > 1
        NSApplication.shared.setActivationPolicy(.prohibited)
        NSApplication.shared.finishLaunching()
        OverviewWindow.activate = {
            // a test never comes to the front
        }
        print("PROBE \(words) before: \(size())")
        for round in 1...5 {
            try await tour(String(words[0]), ax: ax)
            try await Task.sleep(for: .seconds(4))
            print("PROBE \(words) closed \(round): \(size()), windows \(NSApp.windows.count)")
        }
        try await Task.sleep(for: .seconds(15))
        print("PROBE \(words) rested: \(size())")
        malloc_zone_pressure_relief(nil, 0)
        print("PROBE \(words) relieved: \(size())")
        guard words[0] == "tour" else { return }
        let heap = Process()
        heap.executableURL = URL(filePath: "/usr/bin/sudo")
        heap.arguments = ["-n", "/usr/bin/heap", "-s", "\(getpid())"]
        let out = URL(filePath: "/tmp/probe-heap.txt")
        FileManager.default.createFile(atPath: out.path, contents: nil)
        heap.standardOutput = try FileHandle(forWritingTo: out)
        heap.standardError = heap.standardOutput
        try heap.run()
        for _ in 0..<60 where heap.isRunning { try await Task.sleep(for: .seconds(1)) }
    }
}
