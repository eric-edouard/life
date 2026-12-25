import LifeSettingsCore
import LifeWire
import SwiftUI

/// Renders a list of `Setting`s with `SharedSettingRow`, handles opening detail views via callback, and presents
/// `store.pendingConfirmation` as a confirmation alert.
public struct SharedSettingsListView: View {
    public let settings: [Setting]
    public let store: SettingsStore
    public var emptyMessage: String?
    public let onOpenDetail: (Setting) -> Void

    @Environment(\.settingsTheme) private var theme

    public init(
        settings: [Setting],
        store: SettingsStore,
        emptyMessage: String? = nil,
        onOpenDetail: @escaping (Setting) -> Void
    ) {
        self.settings = settings
        self.store = store
        self.emptyMessage = emptyMessage
        self.onOpenDetail = onOpenDetail
    }

    public var body: some View {
        Group {
            if settings.isEmpty, let emptyMessage {
                Text(emptyMessage)
                    .font(.subheadline)
                    .foregroundStyle(theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 12)
            } else {
                LazyVStack(alignment: .leading, spacing: 12) {
                    ForEach(settings) { setting in
                        SharedSettingRow(
                            setting: setting,
                            value: setting.value,
                            failure: store.failures[setting.key],
                            isBusy: store.busyKeys.contains(setting.key),
                            onChange: { value in
                                store.requestChange(setting, to: value)
                            },
                            onOpenDetail: {
                                onOpenDetail(setting)
                            }
                        )
                        .padding(12)
                        .background(theme.tile, in: RoundedRectangle(cornerRadius: 10))
                    }
                }
            }
        }
        .settingsConfirmationAlert(store: store)
    }
}

extension View {
    /// Attaches the standard confirmation alert for `store.pendingConfirmation`.
    public func settingsConfirmationAlert(store: SettingsStore) -> some View {
        alert(
            store.pendingConfirmation?.confirmation.title ?? "",
            isPresented: Binding(
                get: { store.pendingConfirmation != nil },
                set: { if !$0 { store.cancelPending() } }
            ),
            presenting: store.pendingConfirmation
        ) { pending in
            Button(
                pending.confirmation.action,
                role: pending.confirmation.isDestructive ? .destructive : nil
            ) {
                store.confirmPending()
            }
            Button("Cancel", role: .cancel) {
                store.cancelPending()
            }
        } message: { pending in
            Text(pending.confirmation.message)
        }
    }
}
