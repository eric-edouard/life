import LifeTransport
import LifeUI
import SwiftUI
import UIKit

/// The card is over: drawn tick, calm title, optional short reason, and tap-anywhere to move on once the stroke lands.
struct ComputerScreenOutcome: View {
    struct Words: Equatable {
        let title: String
        var line: String?
    }

    let words: Words
    let isPresented: Bool
    let canMoveOnByTap: Bool
    let moveOn: () -> Void

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            DrawnTick(isPresented: isPresented)
                .stageElement(isPresented: isPresented, order: 0)
            VStack(spacing: Metrics.Spacing.m) {
                Text(words.title)
                    .font(.onboardingTitle)
                    .foregroundStyle(Palette.fg)
                    .stageElement(isPresented: isPresented, order: 1)
                if let line = words.line {
                    Text(line)
                        .font(.onboardingLead)
                        .foregroundStyle(Palette.muted)
                        .accessibleLineLimit(2)
                        .stageElement(isPresented: isPresented, order: 2)
                }
            }
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, Metrics.gutter)
        .frame(maxWidth: Metrics.cardReadingWidth)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
        .onTapGesture {
            if canMoveOnByTap { moveOn() }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Continue") { moveOn() }
        .onChange(of: isPresented) { _, presented in
            guard presented else { return }
            AccessibilityNotification.Announcement(
                [words.title, words.line].compactMap(\.self).joined(separator: ". ")
            )
            .post()
        }
    }
}
