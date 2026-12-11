/// The helper refused a settings write; `why` is what it said, the words the step shows.
public struct SettingRefused: Error {
    public let why: String
}
