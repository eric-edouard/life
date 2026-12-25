import AVFAudio
import Accessibility
import FieldDictation
import LifeUI
import SwiftUI

struct ProblemLine: View {
    private static let closeDisc: CGFloat = 28

    let problem: Dictation.Problem
    let fix: () -> Void
    var discard: (() -> Void)?

    var body: some View {
        let parts = problem.line.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: true)
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(.alert, size: 16).foregroundStyle(Palette.flag)
            VStack(alignment: .leading, spacing: 2) {
                if let first = parts.first {
                    Text(first)
                        .font(.threadCaption)
                        .foregroundStyle(Palette.fg)
                        .accessibleLineLimit()
                        .minimumScaleFactor(0.9)
                }
                if parts.count > 1 {
                    Text(parts[1])
                        .font(.threadCaption)
                        .foregroundStyle(Palette.muted)
                        .accessibleLineLimit()
                }
            }
            Spacer(minLength: Metrics.Spacing.xs)
            if let link = problem.fix { QuietChip(link.title, action: fix).fixedSize() }
            if problem.hasSavedAudio, let discard {
                Button {
                    Motion.animate(Motion.standard) { discard() }
                } label: {
                    Glyph(.close, size: 14).foregroundStyle(Palette.muted)
                        .frame(width: Self.closeDisc, height: Self.closeDisc)
                        .background(Circle().fill(Palette.fg.opacity(Metrics.Opacity.well)))
                        .frame(minWidth: Self.closeDisc, minHeight: Self.closeDisc)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(GlanceCopy.cancelDictation)
            }
        }
    }
}

/// A dismissible pendant or wake-word notice shown inside `ComposerErrorCard` instead of a fake chat bubble.
struct PendantNotice {
    enum Tone { case info, warning }
    let id: UUID
    let tone: Tone
    let title: String
    let subtitle: String?
    var actionLabel: String?
    var action: (() -> Void)?
    var dismiss: (() -> Void)?
}

struct PendantNoticeLine: View {
    private static let closeDisc: CGFloat = 28

    let notice: PendantNotice

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(notice.tone == .warning ? .alert : .info, size: 16)
                .foregroundStyle(notice.tone == .warning ? Palette.ai : Palette.muted)
            VStack(alignment: .leading, spacing: 2) {
                Text(notice.title)
                    .font(.threadCaption)
                    .foregroundStyle(Palette.fg)
                    .accessibleLineLimit()
                    .minimumScaleFactor(0.9)
                if let subtitle = notice.subtitle {
                    Text(subtitle)
                        .font(.threadCaption)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: Metrics.Spacing.xs)
            if let label = notice.actionLabel, let action = notice.action {
                QuietChip(label, action: action).fixedSize()
            }
            if let dismiss = notice.dismiss {
                Button {
                    Motion.animate(Motion.standard) { dismiss() }
                } label: {
                    Glyph(.close, size: 14).foregroundStyle(Palette.muted)
                        .frame(width: Self.closeDisc, height: Self.closeDisc)
                        .background(Circle().fill(Palette.fg.opacity(Metrics.Opacity.well)))
                        .frame(minWidth: Self.closeDisc, minHeight: Self.closeDisc)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss")
            }
        }
    }
}
