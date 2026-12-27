import SwiftUI

struct InlineQRPreview: View {
    static let isAvailable = false
    let isActive: Bool
    let onCode: (String) -> Void
    var body: some View { EmptyView() }
}
