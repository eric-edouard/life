import LifeMessaging
import LifeNavigation
import LifeSettingsMeta
import LifeTransport
import LifeWire
import UIKit
import UniformTypeIdentifiers

/// Domain-scoped routes presented through `OutsideThread`.
enum SettingsRoute {
    /// Settings, opened at its root (`nil`), on one of the phone's pages, or on a setting's section.
    case root(SettingsPlace?)
    /// A sub-page pushed inside a pushed Settings screen (`SettingsScreen(isPushed: true)`).
    case page(SettingsPath)
    /// Over Settings: what one setting is (its "i").
    case info(Setting.Info)
    /// Over Settings: one setting, or a few read as one, changed in place.
    case detail(SettingDetail)
    /// Over Settings' first screen: everything that waits for him.
    case waiting
    /// One step of setup.
    case setupStep(OutsideThread.SetupStepOpening)
    /// Over Settings: the computer asked again, then what to check there.
    case reachComputer
    /// What only the computer can finish, its window opening there at once (`FinishAtComputer`).
    case finishAtComputer(FinishStep)
    /// Over AI usage: an account, a saved reset, a limit, a model (`AISheetView`).
    case aiSheet(AISheet)
    /// An exception or an instruction in his own words, read, changed or added.
    case ownWords(OwnWords)
    /// Words he told Life to remember, from the reply that saved them, and the line Remove takes.
    case savedWords(String, ref: String?)
    /// Over a page of Privacy: one source, one connected app, a new one, or the other services.
    case privacySheet(PrivacySheet)
    /// Over the phone's settings: what iOS allows, a new phone's code, signing in to a messaging app (`PhoneSheetView`).
    case phoneSheet(PhoneSheet)
    /// "Ask for any change", zoomed out of its pill.
    case ask(SettingsAsk)
    /// Over a plugin's voices: the languages they speak (`VoiceLanguageSheet`).
    case voiceLanguages(VoiceLanguages)
    /// The component gallery, as its own screen (Settings → Computer → Connection and setup → Developer).
    case gallery
}

enum ComputerRoute {
    /// His computer's screen and his hands on it, over everything (`ComputerScreenPage`).
    case screen(ComputerScreenPresentation? = nil)
    /// Full-screen handed-over browser turn (`BrowserTurnPage`): checkout, 3-D Secure bank check, works while locked.
    case browserTurn(BrowserTurnPresentation)
    /// A checkout in his own browser, over its card (`SafariPage`): closing it answers nothing.
    case checkoutPage(URL)
    /// Putting his computer to sleep, `slept` once it went.
    case sleepNow(slept: () -> Void)
    case backup
    case encryption
    case unlock
    case speechModels
}

enum PendantRoute {
    /// The Pendant's sheet, from the top-right control.
    case home
    /// Over the Pendant's pages: a full pendant's sync, who Life names, custom words, a sample of his voice.
    case detail(PendantSheet)
    /// Pairing a pendant.
    case pair
    /// Replacing a pendant (which then pairs).
    case replace
    /// What a pendant's light means (`LightGuide`), over Settings or the Pendant.
    case lightGuide
    /// Teaching Life the owner's voice from clips of recent missed requests (`OwnerVoiceClipsSheet`).
    case ownerVoiceClips(OwnerVoiceClipsPresentation)
    /// Focused search-and-create person picker opened from a voice naming card (`VoiceNamePickerSheet`).
    case voiceNamePicker(VoiceNamePickerPresentation)
}

enum PickerRoute {
    /// iOS's Files picker: one folder, or any files, several at once.
    case files(types: [UTType], picked: (Result<[URL], any Error>) -> Void)
    /// iOS's photo library picker, several at once.
    case photos(picked: ([AskAttachment]) -> Void)
    /// The camera, for one photo.
    case camera(picked: (UIImage) -> Void)
}

enum VaultRoute {
    /// Where his passwords are now.
    case loginSources
    /// The way in from one password app.
    case loginSource(LoginSource)
    /// Vault sync over setup, which covers the pages Settings would push.
    case vaultSync
    /// The logins and cards another app sent, or a file's logins: looked over, then saved.
    case loginImport(LoginImportRun)
    /// A payment card typed into the Vault.
    case addCard
    /// A website login typed into the Vault.
    case addLogin
}

enum MessagingRoute {
    /// His archived chats, pushed on Messaging from "Archived (N)" (`ArchivedChats`).
    case archivedChats
    /// A chat page, pushed on Messaging from a chat row or a `chat:` link (`ChatPage`).
    case chatPage(ChatPagePresentation)
    /// A draft-ready notification's or a `msg:` ref's tap while its read resolves (`DraftLandingPage`).
    case draftLanding(DraftLandingPresentation)
    /// A chat's info, a sheet over its page from a tap on its head (`ChatInfoSheet`).
    case chatInfo(ChatPageTarget)
    /// An edited message's versions, oldest first (`MessageVersionsSheet`).
    case messageVersions(MessageRef)
    /// Forward…: his chats, then the picked one's preview and Send (`ForwardSheet`).
    case forward(ForwardPresentation)
    /// Pair again or a sign-in's PIN over Forward… (`SendRecoveryButton`).
    case sendRecovery(SendRecovery)
}

enum PluginRoute {
    /// A plugin annotation's detail sheet, opened by tapping an inline annotation pill (`PluginAnnotationSheet`).
    case annotation(PluginAnnotation)
    case chat(PluginChatSession)
    case leaveChat(PluginChatSession, keep: () -> Void)
}
