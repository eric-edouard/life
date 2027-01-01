import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI

/// iPhone kept its question back: said, with "Later" on top.
private let didNotAsk = "iPhone didn’t ask. Try again,\nor allow it in iPhone Settings later."

/// Sleep and workouts. iPhone never says what was allowed, so once asked it is done.
struct SleepPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(AppleHealthReader.self) private var appleHealth
    @Environment(SyncStore.self) private var sync
    @State private var isAsking = false

    var body: some View {
        DayPage(title: title, lead: lead) {
            SleepPicture().padding(.horizontal, Metrics.Spacing.m)
        } foot: {
            if isLit {
                DayButton(title: "Next") { leave(.next) }
            } else {
                DayButton(title: "Continue", isBusy: isAsking) { ask() }
                DayQuiet(title: "Not now") { leave(.later) }.disabled(isAsking)
            }
        }
    }

    private var title: String { isLit ? "See you in the morning" : "How did you sleep?" }

    private var lead: String {
        if !isLit, onboarding.wasNotAsked(.health) { return didNotAsk }
        if isLit { return "iPhone never tells Life what you allowed.\nLife looks after your next night." }
        let sharing =
            onboarding.memoryAI.map { "\($0) sees them when it plans your day." }
            ?? "If you set up AI, your provider can use them to plan your day."
        return "Life reads your sleep and workouts.\n\(sharing)"
    }

    private func ask() {
        isAsking = true
        Task {
            await onboarding.allow(.health, pick: 0)
            isAsking = false
            if onboarding.status(.health) == .asked { await appleHealth.sync(sync.client) }
        }
    }
}

struct AlertsPage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OnboardingStore.self) private var onboarding
    @State private var isAsking = false
    /// His "Change my mind", once iPhone was told no.
    @State private var showsSettings = false

    private var status: PhoneAccess.Status { onboarding.status(.notifications) }

    var body: some View {
        DayPage(title: title, lead: lead, isDim: isRefused && !showsSettings) {
            if isRefused, showsSettings {
                PhoneSettingsPicture(before: "Sounds", change: "Allow Notifications", after: "Badges")
            } else {
                DayLockPicture(isOn: !isRefused)
            }
        } foot: {
            if isLit {
                DayButton(title: "Next") { leave(.next) }
            } else if isRefused, showsSettings {
                DayButton(title: "Open iPhone Settings") { openNotificationSettings() }
                DayQuiet(title: "Leave it off") { leave(.later) }
            } else if isRefused {
                DayButton(title: "Go on") { leave(.later) }
                DayQuiet(title: "Change my mind") { showsSettings = true }
            } else {
                DayButton(title: "Continue", isBusy: isAsking) { ask() }
                DayQuiet(title: "Not now") { leave(.later) }.disabled(isAsking)
            }
        }
        .motion(Motion.onboardingStep, value: showsSettings)
    }

    private var isRefused: Bool { !isLit && PhoneAccess.needsSettings(status) }

    private var title: String {
        if isLit { return "You’ll hear from Life" }
        guard isRefused else { return "Know when it matters" }
        return showsSettings ? "Turn on notifications" : "No alerts for now"
    }

    private var lead: String {
        if !isLit, onboarding.wasNotAsked(.notifications) { return didNotAsk }
        if isLit { return "Only when something needs you.\nThe rest waits in the app." }
        guard isRefused else {
            return "Life decides what can wait.\nMost of it can."
        }
        return showsSettings
            ? "The right page opens.\nLife notices when you’re back." : "You’ll see what’s new when you open Life."
    }

    private func ask() {
        isAsking = true
        Task {
            await onboarding.allow(.notifications, pick: 0)
            isAsking = false
            if onboarding.status(.notifications) == .allowed { await onboarding.life.showFirstNotification() }
        }
    }
}

struct PlacePage: View {
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OnboardingStore.self) private var onboarding
    @State private var isAsking = false
    @State private var showsSettings = false

    private var status: PhoneAccess.Status { onboarding.status(.location) }
    private var isPartial: Bool { if case .limited = status { !isLit && !isAsking } else { false } }
    private var isRefused: Bool { status == .off && !isAsking }

    var body: some View {
        DayPage(title: title, lead: lead, isDim: isRefused && !showsSettings) {
            if showsSettings, !isLit {
                if status == .limited(.approximate) {
                    PhoneSettingsPicture(before: "While Using the App", change: "Precise Location", after: "Always")
                } else {
                    PhoneSettingsPicture(
                        before: "Never", change: "Always", after: "While Using the App", isChoice: true)
                }
            } else {
                MapPicture(isOn: !isRefused)
            }
        } foot: {
            if isLit {
                DayButton(title: "Next") { leave(.next) }
            } else if showsSettings {
                DayButton(title: "Open iPhone Settings") { openAppSettings() }
                DayQuiet(title: "Leave it") { leave(.later) }
            } else if isPartial || isRefused {
                DayButton(title: "Go on") { leave(.later) }
                DayQuiet(title: isRefused ? "Change my mind" : "Change it") { showsSettings = true }
            } else {
                DayButton(title: "Continue", isBusy: isAsking) { ask() }
                DayQuiet(title: "Not now") { leave(.later) }.disabled(isAsking)
            }
        }
        .motion(Motion.onboardingStep, value: showsSettings)
    }

    private var title: String {
        if isLit { return "Places are on" }
        if showsSettings { return status == .limited(.approximate) ? "Turn on Precise Location" : "Choose Always" }
        if isRefused { return "No places for now" }
        if status == .limited(.approximate), isPartial { return "Only roughly where" }
        return isPartial ? "Only while Life is open" : "Remember where it was"
    }

    private var lead: String {
        if !isLit, onboarding.wasNotAsked(.place) { return didNotAsk }
        if isLit { return "Life remembers where you’ve been." }
        if showsSettings { return "On the page that opens, tap Location.\nLife notices when you’re back." }
        if isRefused { return "Life doesn’t know where you’ve been." }
        if status == .limited(.approximate), isPartial { return "Life knows the area, not the place." }
        return isPartial
            ? "Some places will be missing."
            : "iPhone asks twice. “Always” keeps it\nworking while Life is closed."
    }

    private func ask() {
        isAsking = true
        Task {
            await onboarding.allow(.location, pick: 0)
            isAsking = false
        }
    }
}
