import AppKit
import LifeAppCore
import SwiftUI

/// "Let your computer reach you" (the owner's page of 23 Dec 2026): his screen on his phone and his calls, with the three
/// permissions they rest on, asked one after another by the page's one answer.
struct ComputerScreenStep: View {
    let setup: Setup

    /// A part's words, and what its "off" costs.
    private struct Row {
        let part: ScreenPart
        let title, line, off: String
    }

    private static let rows: [Row] = [
        Row(
            part: .screen, title: "Screen and computer sound",
            line: "See your screen from anywhere, and find things again",
            off: "Off: no screen on your phone, and no calls remembered"),
        Row(
            part: .microphone, title: "Microphone", line: "Remember your side of a call too",
            off: "Off: only the other side of a call is remembered"),
        Row(
            part: .control, title: "Control", line: "Click and type from your phone",
            off: "Off: your phone shows your screen, but can’t click or type"),
    ]

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.screenAnswer, isAnswerOn: !setup.isSavingScreen,
            act: answer
        ) {
            Part(at: 0) { ReachScene() }
            Part(at: 1) {
                Text("Let your computer reach you")
                    .font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.semibold))
                    .tracking(Brand.Size.questionTracking)
                    .padding(.top, Brand.Spacing.s)
            }
            Part(at: 2) {
                Text(
                    "When something needs you, see your screen on your phone and take care of it from there. Life also remembers your calls and what you worked on."
                )
                .font(Brand.sans(Brand.TextSize.body))
                .lineSpacing(Brand.Spacing.tight)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: Brand.Size.readingWidth, alignment: .leading)
                .padding(.top, Brand.Spacing.leadLift)
            }
            Part(at: 3) {
                VStack(alignment: .leading, spacing: Brand.Spacing.none) {
                    ForEach(Self.rows, id: \.title) { row($0) }
                }
                .padding(.vertical, Brand.Spacing.xs)
                .padding(.horizontal, Brand.Spacing.l)
                .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
            }
            Part(at: 4) {
                PrivacyLine(
                    "Only your phone can see your screen. Life keeps the words, never pictures. They stay on your computer, and only the AI you chose reads them. Other people on a call aren’t told."
                )
            }
            if let why = setup.saveWhy {
                Part(at: 5) { Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag) }
            }
        }
        .task { await setup.enterScreen() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            readAccess()
        }
    }

    private func answer() {
        Task { await setup.answerScreen() }
    }

    private func readAccess() {
        Task { await setup.readScreenAccess() }
    }

    /// Ticked once it is on, waiting while he is asked, else off in plain words with its way back.
    private func row(_ row: Row) -> some View {
        let isOn = setup.isScreenChosen && setup.isAllowed(row.part)
        let isAsked = setup.isScreenChosen && !isOn && setup.screenAsked.contains(row.part)
        let isWaiting = isAsked && setup.screenAsked.last == row.part
        return HStack(spacing: Brand.Spacing.content) {
            ZStack {
                Circle().fill(Brand.tint)
                if isWaiting {
                    Spinner().foregroundStyle(Brand.muted)
                } else if isOn {
                    Text("✓").font(Brand.sans(Brand.FontSize.caption, Brand.Weight.bold)).foregroundStyle(Brand.ok)
                        .accessibilityLabel("On")
                }
            }
            .frame(width: Brand.Size.numberBadge, height: Brand.Size.numberBadge)
            VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                Text(row.title).font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                Text(isWaiting ? "Waiting for you to allow Life…" : isAsked ? row.off : row.line)
                    .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: Brand.Spacing.s)
            if isAsked {
                Chip(words: "Open again", small: true) { Task { await setup.ask(row.part) } }
            }
        }
        .padding(.vertical, Brand.Spacing.m)
    }
}
