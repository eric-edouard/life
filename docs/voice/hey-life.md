# Hey Life: where each part is

One "Hey Life" ask, from the wake to Life's answer. Start here before changing any of it.

| Part | Job | Code |
| --- | --- | --- |
| Wake | hears "Hey Life" on the Pendant's live pages, on the phone | `apps/ios/Life/Pendant/HeyLifeShadowDetector.swift` |
| Run | where his request ends, the cut there, the voice check, the send by itself | `apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift` |
| Speech end | the rule: 1.6 s of quiet, or 1 s when Smart Turn says he is done | Kit `Glance/HeyLifeSpeechEnd.swift` |
| Live words | the audio kept in memory, his words as he speaks | Kit `AudioPipeline/HeyLifeLiveWords.swift` |
| Request end | which line is the last still said to Life, read by his provider's fastest model; his phone asks (the asking is not built yet) | `apps/server/src/host/status/hey-life-request-end.ts` |
| Ask state | the one place that says what an ask is doing; every surface draws it | Kit `LifeThreadState/Thread/HeyLifeAsks.swift` |
| Outside Life | Live Activity, Dynamic Island, notification | `apps/ios/Life/Root/LifeApp.swift` wires `HeyLifeLiveActivity` |
| Voice check | which words are his, for the send by itself | `apps/voice-server/src/naming/hey-life-verified.ts` |
| Recording | the slower way, when the phone sent nothing | `apps/server/src/host/watcher/hear-wake-words.ts` |
| Entry | one ask, one entry in the thread | `apps/server/src/agent-service/main-session/spoken-and-told-ask-intake.ts` |

- The run decides and orders. It draws nothing, knows no thread and makes no request: `LifeApp` hands it those as
  closures (`HeyLifeRun.Needs`). A new rule about when to stop listening or send goes there, with a test.
- The ask state is changed only through `HeyLifeAsks`. The run reads it again after every wait.
- A wrong send is worse than a refusal: with any doubt about whose words they are, the phone sends nothing and the
  recording decides.
- Test the run with `swift test --package-path apps/ios/Kit --filter HeyLifeTests`: it needs no simulator.
