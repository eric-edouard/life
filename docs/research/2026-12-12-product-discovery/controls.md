# Native control scan

[Entry points](coverage.md) · Secondary check for interactions outside the route catalogs. Each file appears once, linked at the first matching line. Grouping by area identifies where to look, not a claim about every control in the file. Design components, diagnostics plumbing, placeholders and previews are excluded as independent journeys.

Scanned tracked Swift files in the iPhone app, UI library, Kit sources, notification extensions, Watch, widgets and Mac sources, plus Android main Kotlin. Matched the following word patterns outside full-line comments. Custom components and dynamic actions can escape this scan. A match can also be a lifecycle hook or a noninteractive reference.

```text
\b(?:Button|Toggle|Picker|Menu|Link|TextField|TextEditor|Stepper|ShareLink|PhotosPicker|NavigationLink|PasteButton|Slider|onTapGesture|onLongPressGesture|gesture|simultaneousGesture|highPriorityGesture|contextMenu|swipeActions|accessibilityAction|onSubmit|onOpenURL|onContinueUserActivity|AppIntent|ControlWidget|AppShortcut|ButtonStyle|onTap|onLongPress|MenuBarExtra|WindowGroup|Commands|TapGesture|DragGesture|LongPressGesture|OutlineGroup|Reorderable|DropDownMenu|IconButton|onCheckedChange|contextMenu|onSwipe|onRefresh|onAppear|onRetry|accessibilityAdjustableAction|ShareSheet|onClick|clickable|onSend|onReceive|onAction|UIAction|UNNotificationAction|openURL|AppShortcutsProvider|WatchConnectivity|confirmationDialog|onNewIntent|combinedClickable|detectTapGestures|perform|actions|onChange|onDelete|onMove)\b
```

## File counts by surface

A file without a marker is outside this secondary scan. The route inventory also checks declarations with no marker, including the notification service, Android storage and Windows setup. File counts measure search scope only.

| Surface                 | Files searched | With markers | Linked | Excluded |
| ----------------------- | -------------: | -----------: | -----: | -------: |
| iPhone app              |            293 |          141 |    119 |       22 |
| Shared UI and Kit       |            215 |           16 |     16 |        0 |
| Notification extensions |              3 |            1 |      1 |        0 |
| Watch                   |              4 |            4 |      4 |        0 |
| Widgets                 |              2 |            1 |      1 |        0 |
| Android                 |             18 |            4 |      4 |        0 |
| Mac                     |             85 |           20 |     10 |       10 |

## Android

- [J018](journeys.md#j018) · [BootReceiver.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/main/kotlin/com/ericedouard/life/BootReceiver.kt#L11)
- [J008](journeys.md#j008) [J018](journeys.md#j018) [J032](journeys.md#j032) [J002](journeys.md#j002) · [MainActivity.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/main/kotlin/com/ericedouard/life/MainActivity.kt#L106), [Sheets.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/main/kotlin/com/ericedouard/life/Sheets.kt#L6)
- [J032](journeys.md#j032) [J002](journeys.md#j002) [J001](journeys.md#j001) · [ThreadScreen.kt](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/android/app/src/main/kotlin/com/ericedouard/life/ThreadScreen.kt#L4)

## Kit/Sources/ContextMarkdown

- [J025](journeys.md#j025) · [ContextMarkdown.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Kit/Sources/ContextMarkdown/ContextMarkdown.swift#L243)

## Kit/Sources/Incidents

- [J016](journeys.md#j016) · [PendantSnapshot.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Kit/Sources/Incidents/PendantSnapshot.swift#L10)

## Kit/Sources/LifeActions

- [J002](journeys.md#j002) [J001](journeys.md#j001) · [ActionRuns.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Kit/Sources/LifeActions/ActionRuns.swift#L52)

## Kit/Sources/LifeMessaging/Messaging

- [J038](journeys.md#j038) [J039](journeys.md#j039) · [ChatListStore.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Kit/Sources/LifeMessaging/Messaging/ChatListStore.swift#L61), [ChatMarking.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Kit/Sources/LifeMessaging/Messaging/ChatMarking.swift#L263)

## Kit/Sources/LifeOnboarding

- [J008](journeys.md#j008) · [OnboardingFlowMachine.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Kit/Sources/LifeOnboarding/OnboardingFlowMachine.swift#L36)

## Life/Blocks

- Excluded · [ComponentLinkView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Blocks/ComponentLinkView.swift#L28)
- [J058](journeys.md#j058) · [PhraseBlock.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Blocks/PhraseBlock.swift#L16)
- [J032](journeys.md#j032) · [QuestionBlock.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Blocks/QuestionBlock.swift#L20)

## Life/Connector

- [J001](journeys.md#j001) [J002](journeys.md#j002) · [LifeStore+Actions.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Connector/LifeStore+Actions.swift#L26)

## Life/DesignSystem

- Excluded · [ActionPill.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/ActionPill.swift#L19), [FieldBar.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/FieldBar.swift#L54), [GroupedRowStyle.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/GroupedRowStyle.swift#L5), [PageLoadNotice.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/PageLoadNotice.swift#L15), [PageShell.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/PageShell.swift#L139), [PillStyle.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/PillStyle.swift#L8), [QuietChip.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/QuietChip.swift#L43), [Row.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/Row.swift#L31), [RowButton.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/RowButton.swift#L11), [RowMenu.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/RowMenu.swift#L12), [RowSwitch.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/RowSwitch.swift#L13), [SentLine.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/SentLine.swift#L23), [Sheets.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/Sheets.swift#L21), [StateDot.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/StateDot.swift#L19), [TapLine.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/TapLine.swift#L32)

## Life/DesignSystem/Catalog

- Excluded · [Catalog.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/Catalog/Catalog.swift#L155), [CatalogAdditionalSamples.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/Catalog/CatalogAdditionalSamples.swift#L28), [CatalogGallery.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/DesignSystem/Catalog/CatalogGallery.swift#L33)

## Life/Dictation

- [J033](journeys.md#j033) · [Dictating.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Dictation/Dictating.swift#L34), [DictationField.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Dictation/DictationField.swift#L74), [DictationMic.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Dictation/DictationMic.swift#L62), [ListeningLine.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Dictation/ListeningLine.swift#L15), [SendKey.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Dictation/SendKey.swift#L14)

## Life/Export

- [J053](journeys.md#j053) · [BackupView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Export/BackupView.swift#L26)

## Life/Field

- [J032](journeys.md#j032) · [AskAttachment.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Field/AskAttachment.swift#L125), [AskComposer.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Field/AskComposer.swift#L43), [AskField.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Field/AskField.swift#L127), [AttachmentTray.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Field/AttachmentTray.swift#L59)

## Life/Health

- Excluded · [HealthReporter.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Health/HealthReporter.swift#L75)

## Life/Intents

- [J016](journeys.md#j016) [J017](journeys.md#j017) [J018](journeys.md#j018) · [PendantIntents.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Intents/PendantIntents.swift#L8)

## Life/Items

- [J002](journeys.md#j002) [J026](journeys.md#j026) [J006](journeys.md#j006) [J003](journeys.md#j003) [J060](journeys.md#j060) · [AnswerPills.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/AnswerPills.swift#L75), [AskActionsSection.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/AskActionsSection.swift#L88), [AskLook.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/AskLook.swift#L136), [CardFullScreenView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/CardFullScreenView.swift#L154), [CardList.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/CardList.swift#L40), [ItemRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/ItemRow.swift#L47), [MatterBreadcrumbLink.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/MatterBreadcrumbLink.swift#L11), [MatterFullScreenView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/MatterFullScreenView.swift#L25), [Notices.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/Notices.swift#L21)
- [J049](journeys.md#j049) [J059](journeys.md#j059) [J006](journeys.md#j006) · [MatterCodingStrip.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/MatterCodingStrip.swift#L87)
- [J006](journeys.md#j006) · [MatterControlBar.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/MatterControlBar.swift#L50)
- [J026](journeys.md#j026) · [PicturesBlock.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/PicturesBlock.swift#L34)
- [J003](journeys.md#j003) · [VoicesFullScreenContent.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Items/VoicesFullScreenContent.swift#L70)

## Life/Messaging

- [J042](journeys.md#j042) [J001](journeys.md#j001) · [ChatComposer.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatComposer.swift#L110)
- [J039](journeys.md#j039) [J045](journeys.md#j045) · [ChatInfoContent.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatInfoContent.swift#L131)
- [J038](journeys.md#j038) [J039](journeys.md#j039) [J040](journeys.md#j040) [J041](journeys.md#j041) [J042](journeys.md#j042) [J043](journeys.md#j043) [J044](journeys.md#j044) [J045](journeys.md#j045) [J001](journeys.md#j001) [J024](journeys.md#j024) · [ChatLinkRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatLinkRow.swift#L40), [ChatPage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatPage.swift#L188), [ChatPageHead.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatPageHead.swift#L22), [ChatRowCell.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatRowCell.swift#L18), [ChatSearchResults.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatSearchResults.swift#L42), [DraftBubbleRows.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/DraftBubbleRows.swift#L14), [MessageFocus.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/MessageFocus.swift#L30), [MessagingTab.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/MessagingTab.swift#L27), [TextBubble.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/TextBubble.swift#L54)
- [J038](journeys.md#j038) · [ChatListScreen.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatListScreen.swift#L40), [NewMessagesPill.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/NewMessagesPill.swift#L10), [PlatformFilterBar.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/PlatformFilterBar.swift#L36)
- Excluded · [ChatListSkeleton.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatListSkeleton.swift#L21)
- [J041](journeys.md#j041) · [ChatOpenLink.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatOpenLink.swift#L18)
- [J001](journeys.md#j001) · [ChatPageSends.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ChatPageSends.swift#L30), [NotSentBubble.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/NotSentBubble.swift#L54)
- [J001](journeys.md#j001) [J042](journeys.md#j042) · [DraftLandingPage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/DraftLandingPage.swift#L51)
- [J043](journeys.md#j043) · [ForwardPreview.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ForwardPreview.swift#L64), [ForwardSheet.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ForwardSheet.swift#L35)
- [J041](journeys.md#j041) [J042](journeys.md#j042) [J044](journeys.md#j044) [J045](journeys.md#j045) · [MessageRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/MessageRow.swift#L92)
- [J024](journeys.md#j024) · [MessageVersions.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/MessageVersions.swift#L74)
- [J044](journeys.md#j044) · [ReactionBar.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ReactionBar.swift#L26), [ReactionPills.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ReactionPills.swift#L24)
- [J040](journeys.md#j040) · [ReadAlong.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ReadAlong.swift#L36), [ReadAlongWords.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/ReadAlongWords.swift#L28), [VoiceNoteBubble.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/VoiceNoteBubble.swift#L102)
- [J042](journeys.md#j042) · [SuggestionChips.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/SuggestionChips.swift#L32), [SwipeToReply.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/SwipeToReply.swift#L23), [TranslationRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Messaging/TranslationRow.swift#L35)

## Life/Onboarding

- [J008](journeys.md#j008) · [AllSetCelebrationMark.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Onboarding/AllSetCelebrationMark.swift#L20), [OnboardingFlowView+Pair.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Onboarding/OnboardingFlowView+Pair.swift#L239), [OnboardingFlowView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Onboarding/OnboardingFlowView.swift#L120), [OnboardingView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Onboarding/OnboardingView.swift#L102), [OptionCard.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Onboarding/OptionCard.swift#L13), [SetupDismissButton.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Onboarding/SetupDismissButton.swift#L10), [SpringPressStyle.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Onboarding/SpringPressStyle.swift#L4)

## Life/Pendant

- [J057](journeys.md#j057) · [IncidentCards.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/IncidentCards.swift#L89)
- [J005](journeys.md#j005) [J047](journeys.md#j047) · [IncidentNotifier.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/IncidentNotifier.swift#L62)
- [J015](journeys.md#j015) [J016](journeys.md#j016) [J017](journeys.md#j017) [J018](journeys.md#j018) [J057](journeys.md#j057) [J005](journeys.md#j005) · [PairPendantSheet.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/PairPendantSheet.swift#L101), [PendantScreen.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/PendantScreen.swift#L12), [PendantView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/PendantView.swift#L18)
- Excluded · [PendantPreviews.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/PendantPreviews.swift#L50)
- [J015](journeys.md#j015) · [ReplaceSheet.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/ReplaceSheet.swift#L112)
- [J017](journeys.md#j017) · [WatchRelay.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Pendant/WatchRelay.swift#L3)

## Life/People

- [J004](journeys.md#j004) [J041](journeys.md#j041) · [NetworkIdentityRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/People/NetworkIdentityRow.swift#L8)
- [J004](journeys.md#j004) [J026](journeys.md#j026) · [PersonCards.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/People/PersonCards.swift#L14), [PersonChips.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/People/PersonChips.swift#L13), [PersonPickList.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/People/PersonPickList.swift#L40)

## Life/Playback

- [J019](journeys.md#j019) [J040](journeys.md#j040) · [PlaybackStore.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Playback/PlaybackStore.swift#L289)

## Life/Profile

- [J012](journeys.md#j012) [J026](journeys.md#j026) · [ProfileView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Profile/ProfileView.swift#L25)

## Life/Root

- [J008](journeys.md#j008) [J032](journeys.md#j032) [J038](journeys.md#j038) [J005](journeys.md#j005) · [CompactTabBar.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Root/CompactTabBar.swift#L45), [LifeApp.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Root/LifeApp.swift#L30), [OutsideThread.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Root/OutsideThread.swift#L300), [RootView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Root/RootView.swift#L98)

## Life/Settings

- [J049](journeys.md#j049) · [AgentPage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/AgentPage.swift#L95)
- [J008](journeys.md#j008) [J009](journeys.md#j009) [J010](journeys.md#j010) [J012](journeys.md#j012) [J013](journeys.md#j013) [J049](journeys.md#j049) [J053](journeys.md#j053) · [ChoicePills.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/ChoicePills.swift#L32), [DefaultLine.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/DefaultLine.swift#L15), [InfoButton.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/InfoButton.swift#L8), [InstructionLine.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/InstructionLine.swift#L12), [InstructionPage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/InstructionPage.swift#L81), [InstructionsPage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/InstructionsPage.swift#L34), [LiveSettingRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/LiveSettingRow.swift#L21), [PhonePages.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/PhonePages.swift#L78), [ProfilePages.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/ProfilePages.swift#L66), [ProfileRows.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/ProfileRows.swift#L14), [SettingRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/SettingRow.swift#L63), [SettingStepper.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/SettingStepper.swift#L28), [SettingValuePage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/SettingValuePage.swift#L23), [SettingsAnswerBlock.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/SettingsAnswerBlock.swift#L43), [SettingsScreen.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/SettingsScreen.swift#L48), [SettingsSectionParts.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/SettingsSectionParts.swift#L34), [TextAndSpacingPage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/TextAndSpacingPage.swift#L36), [YourAgents.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/YourAgents.swift#L16)
- [J010](journeys.md#j010) · [ConnectionPage.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/ConnectionPage.swift#L29), [DiagnosticsView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/DiagnosticsView.swift#L55)
- [J007](journeys.md#j007) · [MacStepRows.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/MacStepRows.swift#L26)
- [J008](journeys.md#j008) · [PairLinkPaste.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/PairLinkPaste.swift#L10), [PairingCard.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/PairingCard.swift#L192)
- [J012](journeys.md#j012) [J013](journeys.md#j013) · [SettingWrites.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Settings/SettingWrites.swift#L95)

## Life/Sync

- [J018](journeys.md#j018) · [SyncStore.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Sync/SyncStore.swift#L273)

## Life/Thread

- [J025](journeys.md#j025) [J026](journeys.md#j026) [J032](journeys.md#j032) [J034](journeys.md#j034) · [AnswerView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/AnswerView.swift#L8), [BlockView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/BlockView.swift#L7), [BlockViews.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/BlockViews.swift#L34), [FetchedLinkBody.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/FetchedLinkBody.swift#L8), [LinkCard.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/LinkCard.swift#L121), [LinkUnfold.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/LinkUnfold.swift#L21), [PlaceAnswer.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/PlaceAnswer.swift#L7), [SituationView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/SituationView.swift#L10), [ThreadItemRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/ThreadItemRow.swift#L30), [ThreadView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/ThreadView.swift#L27)
- [J034](journeys.md#j034) · [RatingRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/RatingRow.swift#L40)
- [J032](journeys.md#j032) · [ThreadTurnQuestion.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Life/Thread/ThreadTurnQuestion.swift#L56)

## LifeUI

- [J001](journeys.md#j001) [J002](journeys.md#j002) [J025](journeys.md#j025) [J041](journeys.md#j041) [J048](journeys.md#j048) · [CardBody.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/CardBody.swift#L8), [CopyButton.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/CopyButton.swift#L17), [DraftBlock.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/DraftBlock.swift#L104), [MarkdownView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/MarkdownView.swift#L92), [Motion.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/Motion.swift#L147), [NeedRows.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/NeedRows.swift#L24), [QuoteSourceRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/QuoteSourceRow.swift#L9), [SelectableText.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/SelectableText.swift#L29)
- [J042](journeys.md#j042) · [MessageTranslation.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/MessageTranslation.swift#L43)
- [J041](journeys.md#j041) · [OpenInAppLink.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/LifeUI/OpenInAppLink.swift#L13)

## NotificationContent

- [J005](journeys.md#j005) · [NotificationViewController.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/NotificationContent/NotificationViewController.swift#L51)

## Watch/App

- [J016](journeys.md#j016) [J017](journeys.md#j017) · [LifeWatchApp.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Watch/App/LifeWatchApp.swift#L10), [PhoneLink.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Watch/App/PhoneLink.swift#L5)

## Watch/Shared

- [J017](journeys.md#j017) · [FaceIntents.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Watch/Shared/FaceIntents.swift#L13)

## Watch/Widgets

- [J016](journeys.md#j016) [J017](journeys.md#j017) · [RecordingComplication.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Watch/Widgets/RecordingComplication.swift#L141)

## Widgets

- [J016](journeys.md#j016) [J017](journeys.md#j017) · [RecordingControl.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/ios/Widgets/RecordingControl.swift#L7)

## Sources/LifeApp

- [J007](journeys.md#j007) [J009](journeys.md#j009) [J011](journeys.md#j011) [J054](journeys.md#j054) · [Browser.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/Browser.swift#L34), [LifeApp.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/LifeApp.swift#L96), [MenuBar.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/MenuBar.swift#L56), [NetworkSignInView.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/NetworkSignInView.swift#L33)

## Sources/LifeApp/SetupComponents

- Excluded · [Chip.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/Chip.swift#L10), [CreamButton.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/CreamButton.swift#L4), [Field.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/Field.swift#L16), [LanguagePill.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/LanguagePill.swift#L10), [NameField.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/NameField.swift#L12), [OptionCard.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/OptionCard.swift#L15), [Part.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/Part.swift#L16), [QuietChip.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/QuietChip.swift#L10), [SetupFoot.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/SetupFoot.swift#L27), [Spinner.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupComponents/Spinner.swift#L14)

## Sources/LifeApp/SetupSteps

- [J007](journeys.md#j007) [J008](journeys.md#j008) [J011](journeys.md#j011) [J022](journeys.md#j022) · [MessagingStep.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupSteps/MessagingStep.swift#L116), [PhoneStep.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupSteps/PhoneStep.swift#L28), [SourceRow.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeApp/SetupSteps/SourceRow.swift#L49)

## Sources/LifeAppCore

- [J007](journeys.md#j007) [J011](journeys.md#j011) [J014](journeys.md#j014) · [NetworkSignIn.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeAppCore/NetworkSignIn.swift#L94), [SetupLanguages.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeAppCore/SetupLanguages.swift#L137), [Supervisor.swift](https://github.com/eric-edouard/life/blob/118a861c3ea659a7d6d77cdaeb43423b39b86498/apps/mac/Sources/LifeAppCore/Supervisor.swift#L221)
