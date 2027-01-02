/// The accessibility identifiers the end-to-end tests find elements by (`LifeE2E`, which compiles this file too).
/// Screens use these constants and never write an identifier of their own; a screen that is redrawn keeps them.
/// Elements with a fixed label and no id of their own (the field "Ask Life or hold to talk", its "Send", the "Pendant"
/// button, "Pair Life") are found by that label.
enum AID {
    // The pairing turn (`PairingCard`)
    static let pairConfirm = "pair.confirm"
    static let pairDone = "pair.done"
    static let pairRetry = "pair.retry"
    static let pairCancel = "pair.cancel"

    // The Messaging tab (`MessagingTab`): its tab bar item, its chat list, each chat's row and a chat's page
    static let lifeTab = "life.tab"
    /// His dictation for Life, over another page: its words, a way back.
    static let dictationBar = "dictation.bar"
    /// What he replied to, over his words (`ReplyHeader`).
    static let replyHeader = "thread.reply.header"
    static let answerCopy = "thread.answer.copy"
    static let answerReply = "thread.answer.reply"
    static let answerShare = "thread.answer.share"
    /// The Face ID check confirmed in place on a live answer: its line and its Try again.
    static let faceIDLine = "thread.faceID"
    static let faceIDTryAgain = "thread.faceID.tryAgain"
    /// The main session pill centered in the Life thread header (open, its first row) and its "Change model" action (`MainSessionPill`).
    static let sessionPill = "thread.sessionPill"
    static let sessionPillChangeModel = "thread.sessionPill.changeModel"
    static let pageLoading = "page.loading"
    static let searchTab = "search.tab"
    static let searchResult = "search.result"
    static let searchAskLife = "search.askLife"
    static let messagingTab = "messaging.tab"
    static let messagingList = "messaging.list"
    static func chatReconnect(_ source: String) -> String { "messaging.reconnect.\(source)" }
    static func chatComputerStep(_ source: String) -> String { "messaging.computerStep.\(source)" }
    static let chatRow = "messaging.chat"
    static let chatPage = "messaging.chatPage"
    static let chatComposer = "messaging.chatComposer"
    static let sendRecovery = "messaging.sendRecovery"
    /// Send on the review of a translated message.
    static let sendTranslation = "messaging.sendTranslation"

    // Settings (`SettingsScreen`): a section's row on the root, a setting's row, a Mac step's button, a paired app's
    // Revoke, an area's tile and its More, a line in his words
    static func settingsArea(_ id: String) -> String { "settings.area.\(id)" }
    static func settingsMore(_ area: String) -> String { "settings.more.\(area)" }
    static let privacyPolicy = "settings.privacy.policy"
    static func settingsWords(_ id: String) -> String { "settings.words.\(id)" }
    static let settingsAsk = "settings.ask"
    static let settingsAll = "settings.all"
    static let settingsDefaults = "settings.defaults"
    static let settingsUndo = "settings.undo"
    static let settingsParts = "settings.parts"
    static let wordsSave = "settings.words.save"
    static let wordsRemove = "settings.words.remove"
    static let exceptionAdd = "settings.exception.add"
    static func settingsSection(_ id: String) -> String { "settings.section.\(id)" }
    static func settingsRow(_ key: String) -> String { "settings.row.\(key)" }
    static func macStep(_ id: String) -> String { "settings.macStep.\(id)" }
    internal static func reconnectNetwork(_ source: String) -> String { "settings.messaging.reconnect.\(source)" }
    /// A chat filter's row (nil: "Add a filter"), and its page's words, Save, switch, "Keep in my list" and Remove.
    static func chatFilter(_ id: String?) -> String { "settings.messaging.filter.\(id ?? "add")" }
    static let chatFilterWords = "settings.messaging.filter.words"
    static let chatFilterSave = "settings.messaging.filter.save"
    static let chatFilterOn = "settings.messaging.filter.on"
    static let chatFilterKeep = "settings.messaging.filter.keep"
    static let chatFilterRemove = "settings.messaging.filter.remove"
    static func connectedApp(_ name: String) -> String { "settings.connectedApp.\(name)" }
    static func pairedAppRevoke(_ client: String) -> String { "settings.pairedApp.revoke.\(client)" }
    internal static let pairingCodeMint: String = "settings.pairingCode.mint"
    internal static let pairingCodeValue: String = "settings.pairingCode.value"
    // Connected Lives: one's row, and the buttons of its page and sheets
    static func connectedLife(_ name: String) -> String { "settings.connectedLife.\(name)" }
    static let lifeInvite = "settings.connectedLife.invite"
    static let lifeCode = "settings.connectedLife.code"
    static let lifeNext = "settings.connectedLife.next"
    static let lifeInstructionsSave = "settings.connectedLife.instructions.save"
    static let vault = "settings.vault"
    static func vaultPart(_ name: String) -> String { "vault.part.\(name)" }
    static let vaultLoginsShow = "vault.logins.show"
    static let vaultLoginsLock = "vault.logins.lock"
    static let vaultLoginsSearch = "vault.logins.search"
    static let vaultAddLogin = "vault.addLogin"
    static let vaultLoginSave = "vault.login.save"
    static let vaultLoginProblem = "vault.login.problem"
    static let vaultBringCards = "vault.bringCards"
    // What needs him on Settings' first screen: its card, its fix and its way out
    static let settingsAlert = "settings.alert"
    static let settingsAlertFix = "settings.alert.fix"
    static let settingsAlertWayOut = "settings.alert.wayOut"
    static let settingsAlertAway = "settings.alert.away"
    static let settingsSetup = "settings.setup"
    static let settingsSetupContinue = "settings.setup.continue"
    static let settingsSetupAway = "settings.setup.away"
    static let settingsSetupSkip = "settings.setup.skip"
    static let settingsWaiting = "settings.waiting"
    static func settingsWaitingRow(_ id: String) -> String { "settings.waiting.\(id)" }
    static func settingsPutAway(_ choice: String) -> String { "settings.putAway.\(choice)" }
    static let settingsReach = "settings.reach"
    static let settingsRemindAgain = "settings.remindAgain"
    static let onePassword = "settings.vault.1password"
    static let onePasswordNext = "settings.vault.1password.next"
    static let vaultToken = "settings.vault.1password.token"
    static let vaultConnect = "settings.vault.1password.connect"
    static let vaultDisconnect = "settings.vault.1password.disconnect"
    static let instructionsHistory = "settings.instructions.history"
    static let instructionsAdd = "settings.instructions.add"
    static let settingsPreferences = "settings.preferences"
    static func preferenceRow(_ key: String) -> String { "settings.preferences.\(key)" }
    static let preferenceEdit = "settings.preferences.edit"
    static let preferenceSave = "settings.preferences.save"
    static let preferenceReset = "settings.preferences.reset"

    // Live voice composer & Plugins settings
    static let liveVoiceSlot = "liveVoice.slot"
    static let liveVoiceLeft = "liveVoice.left"
    static let liveVoiceBar = "liveVoice.bar"
    static let liveVoiceWords = "liveVoice.words"
    static let liveVoiceSettings = "liveVoice.settings"
    static let liveVoiceMute = "liveVoice.mute"
    static let liveVoiceEnd = "liveVoice.end"
    static let settingsPlugins = "settings.plugins"
    static func settingsPlugin(_ id: String) -> String { "settings.plugin.\(id)" }
    static func liveVoiceVoice(_ id: String) -> String { "settings.liveVoice.voice.\(id)" }
    static func liveVoiceKey(_ provider: String) -> String { "settings.liveVoice.key.\(provider)" }
    static let liveVoiceKeyField = "settings.liveVoice.key.field"
    static let liveVoiceKeySave = "settings.liveVoice.key.save"
    static let preferenceResetAll = "settings.preferences.resetAll"
    static let preferenceUndo = "settings.preferences.undo"

    // Unlock on the computer's page, and its sheet's controls
    static let unlockNow = "host.unlock.now"
    static let unlockDone = "host.unlock.done"
    static let unlockPassword = "host.unlock.password"
    static let unlockSave = "host.unlock.save"
    /// "Finish at your computer"'s one button: open the window there (again), or Done.
    static let finishAct = "host.finish.act"

    // His computer's screen (`ComputerScreenPage`) and the laptop that opens it on the computer's settings
    static let computerScreenRow = "host.screen.open"
    static let computerScreenTurnOn = "host.screen.turnOn"
    static let computerScreenSurface = "computerScreen.surface"
    static let computerScreenClose = "computerScreen.close"
    static let computerScreenOpen = "computerScreen.open"
    static let computerScreenKeyboard = "computerScreen.keyboard"
    static let computerScreenDisplays = "computerScreen.displays"
    static let computerScreenClipboard = "computerScreen.clipboard"
    static let computerScreenPaste = "computerScreen.paste"
    static let computerScreenRefocus = "computerScreen.refocus"
    static let computerScreenCard = "computerScreen.card"
    static let computerScreenDone = "computerScreen.done"
    static let computerScreenFailure = "computerScreen.failure"

    // Full-screen handed-over browser turn (`BrowserTurnPage`)
    static let browserTurnBack = "browserTurn.back"
    static let browserTurnSite = "browserTurn.site"
    static let browserTurnClose = "browserTurn.close"
    static let browserTurnSurface = "browserTurn.surface"
    static let browserTurnFillCard = "browserTurn.fillCard"
    static let browserTurnAnswer = "browserTurn.answer"
    static let browserTurnCloseWindow = "browserTurn.closeWindow"
    static let browserTurnBackToCard = "browserTurn.backToCard"
    static let browserTurnList = "browserTurn.list"
    static let browserTurnDialog = "browserTurn.dialog"
    static let browserTurnFailure = "browserTurn.failure"
    static let checkoutWebView = "checkout.webView"
    static let checkoutOpenInSafari = "checkout.openInSafari"
    static let checkoutOpenOnComputer = "checkout.openOnComputer"
    static let checkoutClosePopup = "checkout.closePopup"
    static func browserTurnOpen(_ ref: String) -> String { "ask.browserTurn.open.\(ref)" }
    static func browserTurnOnComputer(_ ref: String) -> String { "ask.browserTurn.onComputer.\(ref)" }

    static let connectionAndSetup = "settings.connectionAndSetup"

    // The notices at the top of the thread (`Notices`)
    static let setupLine = "thread.setupLine"
    static let noticeOutOfReach = "notice.outOfReach"
    static let noticeUpdateFailure = "notice.updateFailure"
    static let noticeBack = "notice.back"

    // One ask of the thread (`ItemRow`), by its ref; the row's value says whether it is settled or waits to go
    static func askRow(_ ref: String) -> String { "ask.row.\(ref)" }
    static func askAnswer(_ ref: String, _ option: String) -> String { "ask.answer.\(ref).\(option)" }
    static func askBlocked(_ ref: String) -> String { "ask.blocked.\(ref)" }
    static func askFailure(_ ref: String) -> String { "ask.failure.\(ref)" }
    static func askUndo(_ ref: String) -> String { "ask.undo.\(ref)" }
    static func askCancelQueued(_ ref: String) -> String { "ask.cancelQueued.\(ref)" }
    static let askMoreMenu = "ask.more"
    static func signInSubmit(_ ref: String) -> String { "ask.signIn.submit.\(ref)" }
    static func signInMatch(_ ref: String, _ itemId: String) -> String { "ask.signIn.match.\(ref).\(itemId)" }
    static func signInVerify(_ ref: String) -> String { "ask.signIn.verify.\(ref)" }
    static func signInCaptcha(_ ref: String) -> String { "ask.signIn.captcha.\(ref)" }
    static func signInSaid(_ ref: String) -> String { "ask.signIn.said.\(ref)" }
    static func adminPassword(_ ref: String) -> String { "ask.admin.password.\(ref)" }
    static func adminRun(_ ref: String) -> String { "ask.admin.run.\(ref)" }
    static func adminSaid(_ ref: String) -> String { "ask.admin.said.\(ref)" }
    static func askHandEdit(_ ref: String) -> String { "ask.handEdit.\(ref)" }
    static func askChange(_ ref: String) -> String { "ask.change.\(ref)" }
    // A draft's answer bar (`DraftAnswerBar`), by its card; its Send and Later are `askAnswer`s
    static func draftMore(_ ref: String) -> String { "draft.more.\(ref)" }
    static func draftUpdate(_ ref: String) -> String { "draft.update.\(ref)" }
    static func draftChange(_ ref: String) -> String { "draft.change.\(ref)" }
    static func draftFaded(_ ref: String) -> String { "draft.faded.\(ref)" }
    static func draftWhen(_ ref: String) -> String { "draft.when.\(ref)" }
    static func draftEdit(_ ref: String) -> String { "draft.edit.\(ref)" }
    static func draftExpand(_ ref: String) -> String { "draft.expand.\(ref)" }
    static func askExpand(_ ref: String) -> String { "ask.expand.\(ref)" }
    static func draftChat(_ ref: String) -> String { "draft.chat.\(ref)" }
    static func fromLife(_ ref: String) -> String { "thread.fromLife.\(ref)" }
    static func fromLifeDismiss(_ ref: String) -> String { "thread.fromLife.dismiss.\(ref)" }
    static func fromLifeDismissUndo(_ ref: String) -> String { "thread.fromLife.dismissUndo.\(ref)" }
    static func matterHold(_ id: String) -> String { "matter.hold.\(id)" }
    // The folded voices row and its deck (`VoicesRow`, `VoicesFullScreenContent`)
    static let voicesRow = "voices.row"
    static let peopleRow = "people.row"
    static func voicesAnswer(_ id: String) -> String { "voices.answer.\(id)" }
    static let voicesNameSomeone = "voices.nameSomeone"
    static let voicesTakeOut = "voices.takeOut"
    static let voicesPutBack = "voices.putBack"
    static func personPick(_ ref: String) -> String { "person.pick.\(ref)" }
    static func askRate(_ ref: String, _ mark: String) -> String { "ask.rate.\(ref).\(mark)" }

    // A page of setup's day (`DayPage`): its one button, and what is beside it
    static let dayAct = "day.act"
    static let dayQuiet = "day.quiet"
    static let dayLater = "day.later"

    // Hey Life's page, and its row on the Pendant screen and in Settings
    static let heyLifeRow = "heyLife.row"
    static let heyLifePendantWait = "heyLife.pendantWait"
    static let heyLifeNotifications = "heyLife.notifications"
    static func dayMoment(_ id: String) -> String { "day.moment.\(id)" }

    // The setup interview's pills (`ThreadView`), by their word
    static func onboarding(_ answer: String) -> String { "onboarding-\(answer)" }
}
