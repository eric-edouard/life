import LifeWire
import LifeUI
import SwiftUI

/// The shared answer vocabulary component (SHARED-RULES §2, §3, §5, §9):
/// - One cream pill at most, only when Life has an evidence-backed recommendation and that action is not blocked;
///   otherwise equal quiet pills.
/// - Optional summary consequence above the pills (`summaryEffect`) and per-answer effect or disabled reason centered
///   beneath each pill before the tap.
/// - Two-up quiet pills stack full-width whenever a pill’s label wraps or at accessibility Dynamic Type sizes;
///   per-pill captions wrap underneath without forcing premature stacking.
struct AnswerPills: View {
    /// One answer: the id a tap answers with (an option's), its pill label, optional consequence line (`effect`),
    /// optional flag-tinted lead (`effectHighlight`, e.g. "Overdue since 12 Dec."), and optional disabled reason.
    struct Answer: Hashable {
        let id: String
        let label: String
        var icon: Glyph.Mark?
        var effect: String?
        /// The effect no longer holds: out of sight, its room kept.
        var isEffectSpent = false
        var effectHighlight: String?
        var disabledReason: String?
        /// Disabled explanation exposed to VoiceOver when an inline error is already shown elsewhere (e.g. beside Retry).
        var accessibilityDisabledReason: String?

        init(
            id: String, label: String, icon: Glyph.Mark? = nil, effect: String? = nil, isEffectSpent: Bool = false,
            effectHighlight: String? = nil, disabledReason: String? = nil, accessibilityDisabledReason: String? = nil
        ) {
            (self.id, self.label, self.icon, self.isEffectSpent) = (id, label, icon, isEffectSpent)
            (self.effect, self.effectHighlight, self.disabledReason, self.accessibilityDisabledReason) = (
                effect, effectHighlight, disabledReason, accessibilityDisabledReason
            )
        }

        /// An answer whose words are its id (the gallery's samples).
        init(
            _ label: String, icon: Glyph.Mark? = nil, effect: String? = nil, effectHighlight: String? = nil,
            disabledReason: String? = nil, accessibilityDisabledReason: String? = nil
        ) {
            self.init(
                id: label, label: label, icon: icon, effect: effect, effectHighlight: effectHighlight,
                disabledReason: disabledReason, accessibilityDisabledReason: accessibilityDisabledReason)
        }
    }

    /// The Later pill's id.
    static let later = OwnerRequestNotification.later

    let answers: [Answer]
    /// One shared consequence line centered above the answers before the tap (e.g. "Done closes the repair and its 2 to-dos.").
    var summaryEffect: String?
    /// Evidence-backed recommendation id; cream only when non-nil and not in `disabled` (SHARED-RULES §3).
    var recommended: String?
    /// An option currently open in the composer (e.g. "I called" or "Something else"): stays lit until sent or cancelled.
    var active: String? = nil
    /// The answer that sends a draft: its words, then the send arrow.
    var sends: String?
    var hasLater = true
    /// Optional return time caption shown under the implicit Later pill when the server provides it (SHARED-RULES §11).
    var laterEffect: String?
    /// A yes/no question: answers share a row, the likelier one filled and last.
    var isOneRow = false
    var busy: String?
    /// Optional status shown beside the centred spinner ("Still working" after 5 s, or "On your computer").
    var busyStatus: String?
    /// Confirmed pill that morphed to calm sage (`Palette.ok`) with a checkmark (e.g. `(id: "send", label: "Sent")`).
    var confirmed: (id: String, label: String)?
    /// His pick stays ticked without the success colour: what it started has not succeeded.
    var isUnproven = false
    /// The answers that cannot be tapped yet (outward acts while offline, redoing, or missing words).
    var disabled: Set<String> = []
    /// The id of an answer's button, for the end-to-end tests.
    var identify: (String) -> String? = { _ in nil }
    var say: (String) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let recommendedAnswer = answers.first { $0.id == recommended }
        let isRecommendedBlocked = recommendedAnswer.map { disabled.contains($0.id) } ?? false
        let recommendedKind: PillStyle.Kind = isRecommendedBlocked ? .quiet : .filled
        let existingLater = answers.first { $0.id == Self.later }
        let implicitLater = Answer(id: Self.later, label: UICopy.later, effect: existingLater?.effect ?? laterEffect)
        let otherAnswers = answers.filter { $0.id != recommendedAnswer?.id && !(hasLater && $0.id == Self.later) }
        let laterRow = hasLater && recommendedAnswer?.id != Self.later ? [implicitLater] : []
        // When a cream pill leads above, Later pairs first beside the secondary option; with no recommendation, the
        // card’s own equal choices lead on the first row and Later sits cleanly after them.
        let rest = recommendedAnswer != nil ? laterRow + otherAnswers : otherAnswers + laterRow
        let totalCount = rest.count + (recommendedAnswer != nil ? 1 : 0)
        // One shared row only for a true 2-option yes/no pair; 3+ options use PairsOrStack (never 3 squeezed in a row).
        let oneRow = isOneRow && !size.isAccessibilitySize && totalCount <= 2
        VStack(spacing: Metrics.Spacing.s) {
            if let summaryEffect, !summaryEffect.isEmpty {
                Text(summaryEffect)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
                    .padding(.bottom, Metrics.Spacing.xs)
                    .heldOutOfSight(busy != nil || confirmed != nil)
            }
            if !oneRow, let recommendedAnswer {
                // A press begun on one answer never ends on the one that takes its place.
                pillWithCaption(recommendedAnswer, recommendedKind, isPrimarySlot: true).id(recommendedAnswer.id)
            }
            if oneRow {
                HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                    ForEach(rest, id: \.id) { pillWithCaption($0, .quiet, isPrimarySlot: false) }
                    if let recommendedAnswer {
                        pillWithCaption(recommendedAnswer, recommendedKind, isPrimarySlot: false)
                            .id(recommendedAnswer.id)
                    }
                }
            } else {
                // At the largest sizes each answer gets the full width: a word is never broken to fit two.
                PairsOrStack(spacing: Metrics.Spacing.s, isStacked: size.isAccessibilitySize) {
                    ForEach(rest, id: \.id) { pillWithCaption($0, .quiet, isPrimarySlot: false) }
                }
            }
        }
        // Follow the whole answer row as the field grows. Stacked large text may fit only the tapped answer.
        .isEditedDraft(active != nil && !size.isAccessibilitySize)
        .allowsHitTesting(busy == nil && confirmed == nil)
    }

    private func pillWithCaption(_ answer: Answer, _ kind: PillStyle.Kind, isPrimarySlot: Bool) -> some View {
        let isDisabled = disabled.contains(answer.id)
        let effectiveKind: PillStyle.Kind = active != nil ? (answer.id == active ? .filled : .quiet) : kind
        let pillSize: PillStyle.Size = isPrimarySlot && kind == .filled ? .large : .row
        let caption = captionContent(for: answer, isDisabled: isDisabled)
        return VStack(spacing: Metrics.Spacing.xs) {
            pill(answer, effectiveKind, size: pillSize)
                .isEditedDraft(size.isAccessibilitySize && active == answer.id)
            if let caption {
                caption
                    .font(.threadCaption)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    // Ideal width 0 so PairsOrStack measures only the pill label’s width, never forcing premature stacking.
                    .frame(minWidth: Metrics.Spacing.zero, idealWidth: Metrics.Spacing.zero, maxWidth: .infinity)
                    .padding(.horizontal, Metrics.Spacing.xs)
                    .heldOutOfSight(busy != nil || confirmed != nil || answer.isEffectSpent)
            }
            if !isPrimarySlot { Spacer(minLength: 0) }
        }
    }

    private func captionContent(for answer: Answer, isDisabled: Bool) -> Text? {
        if isDisabled, let reason = answer.disabledReason, !reason.isEmpty {
            return Text(reason).foregroundStyle(Palette.muted)
        }
        if isDisabled, let hiddenReason = answer.accessibilityDisabledReason, !hiddenReason.isEmpty {
            return nil
        }
        let highlight = answer.effectHighlight?.trimmingCharacters(in: .whitespacesAndNewlines)
        let effect = answer.effect?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let highlight, !highlight.isEmpty, let effect, !effect.isEmpty {
            return Text(
                "\(Text(highlight).foregroundStyle(Palette.flag)) \(Text(effect).foregroundStyle(Palette.muted))")
        }
        if let highlight, !highlight.isEmpty {
            return Text(highlight).foregroundStyle(Palette.flag)
        }
        if let effect, !effect.isEmpty {
            return Text(effect).foregroundStyle(Palette.muted)
        }
        return nil
    }

    private func pill(_ answer: Answer, _ kind: PillStyle.Kind, size pillSize: PillStyle.Size) -> some View {
        let isDisabled = disabled.contains(answer.id)
        let isBusy = answer.id == busy
        let isConfirmed = answer.id == confirmed?.id
        let isDimmed = (busy != nil && !isBusy) || (confirmed != nil && !isConfirmed)
        return answerButton(answer, isBusy: isBusy, isConfirmed: isConfirmed)
            .identified(identify(answer.id))
            .disabled(isDisabled || isDimmed)
            .accessibilityHint(isDisabled ? (answer.accessibilityDisabledReason ?? "") : "")
            .answerPill(
                isConfirmed && isUnproven ? .quiet : kind, size: pillSize, isBusy: isBusy,
                busyStatus: isBusy ? busyStatus : nil,
                isDone: isConfirmed && !isUnproven, isDimmed: isDimmed)
    }

    private func answerButton(_ answer: Answer, isBusy: Bool, isConfirmed: Bool) -> some View {
        Button {
            say(answer.id)
        } label: {
            ZStack {
                HStack(spacing: Metrics.Spacing.s) {
                    if let icon = answer.icon { Glyph(icon, size: 16).accessibilityHidden(true) }
                    Text(answer.label)
                    if answer.id == sends { Glyph(.send, size: 14).accessibilityHidden(true) }
                }
                .opacity(isBusy || isConfirmed ? 0.001 : 1)
                if isConfirmed {
                    HStack(spacing: Metrics.Spacing.s) {
                        Glyph(.tick, size: 14).accessibilityHidden(true)
                        Text(confirmed?.label ?? answer.label)
                    }
                    .transition(.opacity)
                }
            }
        }
    }
}
