import UIKit

/// A picture of something on his computer that the keyboard types into: each key goes there, nothing is kept here.
class RemoteKeysView: UIView, UIKeyInput {
    // The field on the computer corrects and capitalises.
    var autocorrectionType = UITextAutocorrectionType.no
    var autocapitalizationType = UITextAutocapitalizationType.none
    var spellCheckingType = UITextSpellCheckingType.no
    var smartQuotesType = UITextSmartQuotesType.no
    var smartDashesType = UITextSmartDashesType.no
    var smartInsertDeleteType = UITextSmartInsertDeleteType.no
    var keyboardType = UIKeyboardType.default
    var textContentType: UITextContentType?
    var isSecureTextEntry = false

    override var canBecomeFirstResponder: Bool { true }
    /// Something is always there to delete: the computer knows.
    var hasText: Bool { true }
    func insertText(_: String) {}
    func deleteBackward() {}
}
