import SwiftUI

struct InlineQRPreview: View {
    static let isAvailable = false
    static let isSupported = false
    let isActive: Bool
    let onCode: (String) -> Void
    var body: some View { EmptyView() }
}
