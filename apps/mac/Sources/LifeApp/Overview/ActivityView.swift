import AppKit
import Foundation
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Everything this Mac did, newest first: plain words, then the content, then the raw line.
struct ActivityView: View {
    let lines: [ActivityPage.Line]
    let isLoading: Bool
    /// The last read failed: said once, with a way to try again, never an empty list.
    let hasFailed: Bool
    @Binding var layer: ActivityPage.Layer
    /// The words behind a line's units; nil when they could not be read.
    let content: ([String]) async -> [ActivityText]?
    /// The same conversation with its next part; nil when that could not be read.
    let readOn: (ActivityText) async -> ActivityText?
    let more: () -> Void
    @State private var opened: String?
    @State private var words: Words = .reading
    @State private var showsRaw = false

    private enum Words: Equatable { case reading, failed, read([ActivityText]) }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(lines) { line in row(line) }
                if isLoading {
                    Spinner().padding(Brand.Spacing.l)
                } else if hasFailed {
                    failed("Life couldn’t read this.", again: more).padding(.vertical, Brand.Spacing.l)
                } else {
                    Color.clear.frame(height: OverviewLayout.activityEnd).onAppear(perform: more)
                }
            }
            .padding(.bottom, Brand.Spacing.xxl)
        }
        .mask {
            VStack(spacing: 0) {
                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(
                    height: OverviewLayout.activityFadeTop)
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(
                    height: OverviewLayout.activityFadeBottom)
            }
            .ignoresSafeArea()
        }
        .floatingTopBar { layers }
        .onChange(of: hasFailed) { _, failed in
            if !failed { UiFailureReporter.shared.clear("activity") }
        }
    }

    private func failed(_ words: String, again: @escaping () -> Void) -> some View {
        HStack(spacing: Brand.Spacing.m) {
            Text(words).foregroundStyle(Brand.muted)
            Chip(words: "Try again", small: true) {
                UiFailureReporter.shared.record("activity", action: "retry") { _ = await Helper.run($0) }
                again()
            }
        }
        .font(Brand.sans(Brand.TextSize.line))
        .onAppear {
            UiFailureReporter.shared.record("activity", action: "shown") { _ = await Helper.run($0) }
        }
    }

    private func read(_ line: ActivityPage.Line) async {
        words = .reading
        guard !line.opens.isEmpty else { return }
        let answer = await content(line.opens)
        // Another line may be open by now: its own read answers it.
        guard opened == line.id else { return }
        if answer != nil { UiFailureReporter.shared.clear("activity") }
        words = answer.map { .read($0) } ?? .failed
    }

    /// False when the next part could not be read. A line closed meanwhile keeps nothing of it.
    private func showMore(of text: ActivityText, in line: ActivityPage.Line) async -> Bool {
        guard let longer = await readOn(text) else { return false }
        if opened == line.id, case .read(let texts) = words {
            words = .read(texts.map { $0.id == longer.id ? longer : $0 })
        }
        return true
    }

    private var layers: some View {
        HStack(spacing: 0) {
            ForEach(ActivityPage.Layer.allCases) { one in
                Button {
                    layer = one
                } label: {
                    Text(one.words)
                        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                        .foregroundStyle(layer == one ? Brand.on : Brand.fg)
                        .padding(.horizontal, Brand.Spacing.content).frame(height: Brand.Size.controlHeight)
                        .background(layer == one ? Brand.fg : .clear, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(Brand.Spacing.xs)
        .floatingGlass(in: Capsule(), isControl: false)
        .padding(.bottom, Brand.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ line: ActivityPage.Line) -> some View {
        let isOpen = opened == line.id
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.smooth(duration: 0.3)) {
                    opened = isOpen ? nil : line.id
                    words = .reading
                    showsRaw = line.opens.isEmpty
                }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: Brand.Spacing.l) {
                    Text(line.time).monospacedDigit().foregroundStyle(Brand.faint).frame(width: 62, alignment: .leading)
                    Text(line.words).foregroundStyle(line.isFailure ? Brand.flag : Brand.fg)
                    if let detail = line.detail {
                        Text(detail).foregroundStyle(Brand.muted).lineLimit(OverviewLayout.rowLines)
                    }
                    if line.times > 1 { Text("\(line.times) times").foregroundStyle(Brand.faint).monospacedDigit() }
                    Spacer(minLength: 0)
                }
                .font(Brand.sans(Brand.TextSize.line)).frame(minHeight: OverviewLayout.activityRow).contentShape(
                    Rectangle())
            }
            .buttonStyle(.plain)
            if isOpen {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    if !line.opens.isEmpty {
                        switch words {
                        case .reading: Spinner()
                        case .failed: failed("Life couldn’t read this.") { Task { await read(line) } }
                        case .read([]): Text("Deleted since.").foregroundStyle(Brand.muted)
                        case .read(let texts):
                            ForEach(texts) { text in
                                FoldingCard(
                                    title: text.title, text: AttributedString(text.text),
                                    lines: text.text.split(separator: "\n").count,
                                    readOn: text.more == nil ? nil : { await showMore(of: text, in: line) })
                            }
                        }
                        Chip(words: showsRaw ? "Hide log" : "Show log", small: true) {
                            withAnimation(.smooth(duration: 0.3)) { showsRaw.toggle() }
                        }
                    }
                    if showsRaw {
                        let raw = line.raw.pretty
                        FoldingCard(text: Self.coloured(raw), lines: raw.split(separator: "\n").count, copies: raw)
                            .font(Brand.mono(12))
                    }
                }
                .font(Brand.sans(Brand.TextSize.line))
                .padding(.leading, 62 + Brand.Spacing.l).padding(.bottom, Brand.Spacing.l)
                .task(id: line.id) { await read(line) }
            }
        }
    }

    /// A log line laid out one field a row: the names quiet, the values in ink.
    private static func coloured(_ json: String) -> AttributedString {
        var out = AttributedString()
        for (index, row) in json.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            if index > 0 { out += AttributedString("\n") }
            if let colon = row.range(of: "\" : ") ?? row.range(of: "\": ") {
                var name = AttributedString(String(row[..<colon.upperBound]))
                name.foregroundColor = Brand.faint
                out += name + AttributedString(String(row[colon.upperBound...]))
            } else {
                var mark = AttributedString(String(row))
                if !row.contains("\"") { mark.foregroundColor = Brand.faint }
                out += mark
            }
        }
        return out
    }
}

/// Words or a log line on a quiet card: its first lines, then all of it on a click.
private struct FoldingCard: View {
    private static let shown = 12
    var title: String?
    let text: AttributedString
    let lines: Int
    var copies: String?
    /// Reads the next part; nil at the end.
    var readOn: (() async -> Bool)?
    @State private var isReadingOn = false
    @State private var hasFailed = false
    @State private var isWhole = false
    @State private var isCopied = false

    private var isLong: Bool { lines > Self.shown || text.characters.count > 1400 }

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.s) {
            if let title { Text(title).font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold)) }
            Text(text).textSelection(.enabled).lineSpacing(3)
                .lineLimit(isWhole || !isLong ? nil : Self.shown)
                .fixedSize(horizontal: false, vertical: true)
            if isLong || copies != nil || readOn != nil {
                HStack(spacing: Brand.Spacing.s) {
                    if isLong {
                        Chip(words: isWhole ? "Show less" : "Show all", small: true) {
                            withAnimation(.smooth(duration: 0.3)) { isWhole.toggle() }
                        }
                    }
                    if let readOn, isWhole || !isLong {
                        Chip(words: hasFailed ? "Try again" : "Show more", small: true) { showMore(readOn) }
                            .disabled(isReadingOn)
                    }
                    if let copies {
                        Chip(words: isCopied ? "Copied" : "Copy", small: true) { copy(copies) }
                    }
                }
            }
        }
        .padding(Brand.Spacing.l)
        .frame(maxWidth: 760, alignment: .leading)
        .background(Brand.paper, in: RoundedRectangle(cornerRadius: Brand.block, style: .continuous))
    }

    private func showMore(_ readOn: @escaping () async -> Bool) {
        guard !isReadingOn else { return }
        isReadingOn = true
        Task {
            hasFailed = await !readOn()
            // Longer now, and he asked to see it.
            if !hasFailed { isWhole = true }
            isReadingOn = false
        }
    }

    private func copy(_ words: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(words, forType: .string)
        isCopied = true
        Task {
            do { try await Task.sleep(for: Brand.Motion.copiedFor) } catch { return }
            isCopied = false
        }
    }
}

extension ActivityPage.Line {
    /// Its time of day on this Mac's clock.
    var time: String {
        at.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).second(.twoDigits))
    }
}

extension ActivityPage.Layer {
    var words: String {
        switch self {
        case .all: "All"
        case .capture: "Sources"
        case .memory: "Memory"
        case .agents: "Agents"
        case .full: "Full log"
        }
    }
}
