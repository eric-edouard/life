import LifeNavigation
import LifeReadState
import LifeSettingsMeta
import LifeUI
import LifeWire
import SwiftUI

/// Whether Life reaches what `setting` names, checked as its page opens and again each time he comes back to it, with the
/// one step that repairs it. What was last checked stays until the next answer.
struct DestinationAccessRow: View {
    private struct Look: Hashable {
        let value: SettingValue
        let isInFront: Bool
        let isOutOfReach: Bool
    }

    let setting: Setting
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.scenePhase) private var scenePhase
    /// The last answer, and the value it is about: it says nothing of another account or list.
    @State private var checked: (value: SettingValue, access: DestinationAccess)?
    @State private var zoomScope = UUID()

    var body: some View {
        let access = checked.flatMap { $0.value == setting.value ? $0.access : nil }
        let isInFront = scenePhase == .active && door?.isSettingsUncovered != false
        Group {
            if let line = DestinationAccessLine(key: setting.key, value: setting.value, access: access) {
                let source = zoomID(zoomScope, setting.key)
                DestinationAccessLook(line: line, zoomSource: source) { repair($0, from: source) }
                    .disabled(reachability.isOutOfReach)
            }
        }
        .task(id: Look(value: setting.value, isInFront: isInFront, isOutOfReach: reachability.isOutOfReach)) {
            if isInFront { await check() }
        }
    }

    private func check() async {
        let value = setting.value
        // Unread, changed elsewhere since, or an older computer: not known, never a missing permission.
        let access: DestinationAccess?
        do {
            let held = try await settingsActions.readSetting(setting.key)
            access = held?.value == value ? held?.destinationAccess : nil
        } catch { access = nil }
        guard !Task.isCancelled else { return }
        checked = (value, access ?? DestinationAccess(.unknown))
    }

    private func repair(_ fix: DestinationAccessLine.Fix, from source: String) {
        switch fix {
        // `asksAgain`: the computer's Google step speaks for every account, so its "done" says nothing of this one.
        case .signIn(let address):
            door?.open(
                .settings(.setupStep(.init(id: "google", asksAgain: true, googleAddress: address))),
                zoom: .from(source))
        case .atComputer(let step): door?.open(.settings(.setupStep(.init(id: step))), zoom: .from(source))
        }
    }
}

private struct DestinationAccessLook: View {
    let line: DestinationAccessLine
    let zoomSource: String
    let repair: (DestinationAccessLine.Fix) -> Void

    var body: some View {
        SettingsFactRow(title: line.title, detail: line.detail, isFlagged: line.isFlagged) {
            if let fix = line.fix {
                Button(words(fix)) { repair(fix) }
                    .buttonStyle(.pill(.filled, size: .compact)).fixedSize()
                    .pageZoomSource(zoomSource)
                    .accessibilityLabel(label(fix))
                    .accessibilityIdentifier("destination.fix")
            } else if line.isWritable {
                Glyph(.tick, size: Metrics.Settings.nameMark).foregroundStyle(Palette.ok).accessibilityHidden(true)
            }
        }
    }

    private func words(_ fix: DestinationAccessLine.Fix) -> String {
        switch fix {
        case .signIn: "Sign in"
        case .atComputer: "Allow"
        }
    }

    private func label(_ fix: DestinationAccessLine.Fix) -> String {
        switch fix {
        case .signIn(let address): "Sign in to \(address)"
        case .atComputer: "Allow on your computer"
        }
    }
}

#if DEBUG
    private struct DestinationAccessStates: View {
        private static let google = SettingValue.record(["account": .string("nora@home.example")])
        private static let states: [DestinationAccess?] = [
            nil, .init(.googleSignIn), .init(.googleScope),
            .init(.remindersDenied, openStep: "permission:reminders"),
            .init(.fullDiskAccess, openStep: "permission:full_disk_access"), .init(.remindersRestricted),
            .init(.noList), .init(.readable), .init(.calendarReadOnly), .init(.calendarEditor), .init(.unknown),
        ]

        var body: some View {
            PrivacyPreview {
                SettingsPageScaffold(title: "To-do list", question: "Where Life puts your to-dos", ask: .automation) {
                    ForEach(Array(Self.states.enumerated()), id: \.offset) { index, access in
                        if let line = DestinationAccessLine(key: "todoList", value: Self.google, access: access) {
                            DestinationAccessLook(line: line, zoomSource: "\(index)") { _ in /* made up */ }
                        }
                    }
                }
            }
        }
    }

    #Preview("Destination access") { DestinationAccessStates() }
    #Preview("Destination access, dark, large") {
        DestinationAccessStates().dynamicTypeSize(.accessibility3).preferredColorScheme(.dark)
    }
#endif
