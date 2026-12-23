#if DEBUG
    import SwiftUI

    extension View {
        /// A page previewed alone, in the stack its bar needs.
        func inPreviewStack() -> some View { NavigationStack { self } }
    }
#endif
