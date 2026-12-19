import CaptureTypes
import LifeUI
import SwiftUI
import Upload

/// Replacing the pendant, his choice at each step: it says how much is not on his computer yet (or that nothing is),
/// and he picks Upload first or Replace now. Uploading shows its progress and what is left, and Replace now stays
/// there. Replacing forgets the pendant on this phone only: it keeps its own pairing and audio; nothing is wiped.
struct ReplaceSheet: View {
    /// Called once the old pendant is forgotten, to open the pairing sheet.
    let replaced: () -> Void

    @Environment(CaptureStore.self) private var capture
    @Environment(SyncStore.self) private var sync
    @Environment(\.dismiss) private var dismiss

    private enum Phase: Equatable {
        case asking
        /// Uploading what is left, measured from `from` seconds held back when it began.
        case uploading(from: Double)
    }

    @State private var phase = Phase.asking
    /// Ticks each second while uploading, so what is left is read again.
    @State private var now = Date.now

    private var held: NotOnTheMac {
        whatIsNotOnTheMac(backlog: capture.shown.backlog, uploads: sync.uploads, now: now)
    }

    var body: some View {
        content
            .faces(face)
            .sheetScroll {
                SheetHeader(title: title, color: Palette.fg) { dismiss() }
            } buttons: {
                VStack(spacing: Metrics.Spacing.m) { buttons }.faces(face)
            }
            .readingWidth()
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .accessibilityIdentifier("pendant.replaceSheet")
            .task(id: phase) { await followUpload() }
    }

    private var face: String {
        switch phase {
        case .asking: "asking"
        case .uploading: "uploading"
        }
    }

    private var title: String {
        switch phase {
        case .asking: PhoneCopy.replace
        case .uploading: "Uploading"
        }
    }

    @ViewBuilder private var content: some View {
        switch phase {
        case .asking:
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                Text(askingLine).font(.body15).foregroundStyle(Palette.muted)
                if held.phoneDuration > .zero {
                    Text(
                        "If the new pendant is another model, the \(held.phoneDuration.shortWords) on this phone stop uploading until this one is paired again."
                    )
                    .font(.line).foregroundStyle(Palette.muted)
                }
            }
        case .uploading(let from):
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                ProgressView(value: Self.fraction(from: from, left: Self.seconds(held)))
                    .tint(Palette.fg)
                Text(uploadingLine).font(.line).foregroundStyle(Palette.muted)
            }
        }
    }

    private var askingLine: String {
        if held.isEmpty { return "Nothing is waiting on it. This phone forgets it and looks for another." }
        let amount = held.words.map { "\($0) not on your computer yet." } ?? "Life can’t tell yet what is still on it."
        return amount + " Upload it first, or replace now: what is on the pendant stays on it."
    }

    private var uploadingLine: String {
        let isReady = if case .ready = capture.shown.connection { true } else { false }
        if !isReady && held.pendantPages ?? 0 > 0 {
            return "Reaching the pendant… keep it close. \(held.words ?? "")"
        }
        return held.words.map { "\($0) left." } ?? "Checking what is left…"
    }

    @ViewBuilder private var buttons: some View {
        switch phase {
        case .asking:
            if held.isEmpty {
                Button(PhoneCopy.replace) { Task { await replaceNow() } }.buttonStyle(.pill(.filled))
                    .accessibilityIdentifier("pendant.replace.confirm")
            } else {
                Button("Upload first") { phase = .uploading(from: max(Self.seconds(held), 1)) }
                    .buttonStyle(.pill(.filled))
                    .accessibilityIdentifier("pendant.replace.upload")
                Button("Replace now") { Task { await replaceNow() } }.buttonStyle(.pill(.quiet))
                    .accessibilityIdentifier("pendant.replace.confirm")
            }
            Button(PhoneCopy.cancel) { dismiss() }.buttonStyle(.pill(.quiet))
        case .uploading:
            Button("Replace now") { Task { await replaceNow() } }.buttonStyle(.pill(.filled))
                .accessibilityIdentifier("pendant.replace.now")
            Button(PhoneCopy.cancel) { phase = .asking }.buttonStyle(.pill(.quiet))
        }
    }

    /// While uploading: asks the pendant for what is left, reads it again each second, and replaces once nothing is.
    private func followUpload() async {
        guard case .uploading = phase else { return }
        Task { await capture.syncNow() }
        while !Task.isCancelled {
            now = .now
            if held.isEmpty {
                await replaceNow()
                return
            }
            do { try await Task.sleep(for: .seconds(1)) } catch { return }
        }
    }

    private func replaceNow() async {
        await capture.forgetPendant()
        dismiss()
        replaced()
    }

    /// What is held back, in seconds: the pendant's measured audio (its pages when not measured yet) and the phone's.
    private static func seconds(_ held: NotOnTheMac) -> Double {
        let pendant = held.pendantDuration.map(\.seconds) ?? Double(held.pendantPages ?? 0)
        return pendant + held.phoneDuration.seconds
    }

    private static func fraction(from: Double, left: Double) -> Double {
        min(max(1 - left / from, 0), 1)
    }
}

extension Duration {
    fileprivate var seconds: Double {
        Double(components.seconds) + Double(components.attoseconds) / 1e18
    }
}
