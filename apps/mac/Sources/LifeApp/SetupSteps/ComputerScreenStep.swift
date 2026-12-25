import AppKit
import LifeAppCore
import SwiftUI

/// "Let your computer reach you", one use of his screen at a time (his pick of 25 Dec 2026): a picture, a sentence, and a
/// yes that covers this use alone. Windows' twin is `setup-computer-screen.js`.
struct ComputerScreenStep: View {
    let setup: Setup

    var body: some View {
        SetupPage(
            setup: setup, answer: setup.screenAnswer, isAnswerOn: !setup.isSavingScreen,
            act: answer
        ) {
            VStack(alignment: .leading, spacing: Brand.Spacing.content) { content }
                .id(setup.screenUse)
            if let why = setup.saveWhy {
                Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
            }
        }
        .task { await setup.enterScreen() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            readAgain()
        }
    }

    private func readAgain() {
        Task { await setup.readScreenAccess() }
    }

    @ViewBuilder private var content: some View {
        let words = self.words
        Part(at: 0) {
            switch setup.screenUse {
            case .find: FindScene()
            case .calls: CallScene(isMineHeard: setup.refusedPart != .microphone)
            case .phone: ReachScene()
            }
        }
        Part(at: 1) {
            Text(words.title)
                .font(Brand.sans(Brand.TextSize.onboardingTitle, Brand.Weight.semibold))
                .tracking(Brand.Size.questionTracking)
                .padding(.top, Brand.Spacing.s)
        }
        Part(at: 2) {
            Text(words.lead)
                .font(Brand.sans(Brand.TextSize.body))
                .lineSpacing(Brand.Spacing.tight)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: Brand.Size.readingWidth, alignment: .leading)
                .padding(.top, Brand.Spacing.leadLift)
        }
        Part(at: 3) {
            switch setup.refusedPart {
            case .screen: asked("Turn on Life in the list", "Then choose Quit & Reopen. You come back right here.")
            case .microphone:
                asked("The microphone is off for Life", "Only the other side of a call is remembered", .microphone)
            case .control:
                asked("Control is off for Life", "Your phone shows your screen, but can’t click or type", .control)
            case nil: PrivacyLine(words.privacy)
            }
        }
    }

    private var words: (title: String, lead: String, privacy: String) {
        switch setup.screenUse {
        case .find:
            (
                "Find anything you saw", "Life remembers the words on your screen. Days later, just ask.",
                "Life keeps the words, never pictures. They stay on this Mac, and only your AI reads them, to answer you. Password managers are never read."
            )
        case .calls:
            (
                "Remember your calls", "What you and they say, written down on this Mac.",
                "Other people on a call aren’t told. Telling them is up to you."
            )
        case .phone:
            (
                "Use this computer from your phone",
                "When something needs you, see your screen on your phone and take care of it there.",
                "Only your phone can see your screen."
            )
        }
    }

    private func answer() {
        Task { await setup.answerScreen() }
    }

    /// What macOS keeps from Life, as its own list draws it, and what that costs. The screen's way back is in the foot,
    /// where nothing else goes on without it.
    private func asked(_ title: String, _ line: String, _ again: ScreenPart? = nil) -> some View {
        HStack(spacing: Brand.Spacing.m) {
            Image(nsImage: Brand.lifeL).resizable().scaledToFit()
                .foregroundStyle(Brand.on)
                .padding(Brand.Spacing.s)
                .frame(width: Brand.Size.integrationIcon, height: Brand.Size.integrationIcon)
                .background(Brand.fg, in: RoundedRectangle(cornerRadius: Brand.Radius.compact))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Brand.Spacing.optical) {
                Text(title).font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                Text(line).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: Brand.Spacing.s)
            if let again { Chip(words: "Open again", small: true) { Task { await setup.ask(again) } } }
        }
        .padding(.vertical, Brand.Spacing.m)
        .padding(.horizontal, Brand.Spacing.l)
        .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}
