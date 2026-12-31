import ContactRules
import Contacts
import Foundation

// `life-eventkit contacts`: saves the handles he gave Life for a person in his Contacts (ContactRules), from JSON on
// stdin. It never asks for the permission: an access card does.
func runContacts() {
    guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else {
        emit(["status": "no_access"])
        return
    }
    do {
        let addition = try JSONDecoder().decode(
            ContactAddition.self, from: FileHandle.standardInput.readDataToEndOfFile())
        emit(["status": try saveAddition(addition, in: .of(CNContactStore())).rawValue])
    } catch { fail("contacts: \(error.localizedDescription)") }
}
