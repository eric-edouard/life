# Source and job registers

[Discovery](index.md) · These are discovery inputs. Some rows describe maintenance alone. Runtime registration, enabled state, schedule, completions and user outcomes are different questions.

## Sources

[source-name.ts](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/core/source-name.ts) and the [registry](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/memory/units/source-registry.ts) agree with the settings choices in the [test run](tests.md). Grouped by reader here.

- [voice](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/voice-server/voice-server-feed.ts)
- [line, instagram, messenger, linkedin, telegram](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/bridges/bridged-sources.ts)
- [whatsapp](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/whatsapp/whatsapp-source.ts)
- [imessage](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/imessage/imessage-source.ts)
- [phone](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/phone/phone.ts)
- [mail, gmail](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/mail/mail-sources.ts)
- [github, git](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/github/github.ts)
- [screen](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/screen/screen.ts)
- [apple-health](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/health/apple-health.ts)
- [photos](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/photos/photos.ts)
- [notes](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/notes/notes.ts)
- [claude, chatgpt](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/sources/assistants/assistants.ts)
- [told-life](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/memory/units/told-life.ts)
- [agent](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/memory/units/agent-source.ts)

## Periodic work

- [`watch.appointments`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L153)
- [`watch.apple-health`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L175)
- [`watch.todo-list`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L178)
- [`watch.lock`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L179)
- [`watch.done-seen`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L180)
- [`watch.access-seen`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L181)
- [`watch.matter-waits`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L182)
- [`watch.sign-back-in`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L185)
- [`watch.sign-ins`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L188)
- [`watch.process-logs`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L191)
- [`watch.resources`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L200)
- [`watch.embed`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L205)
- [`watch.describe`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L208)
- [`watch.pictures`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L209)
- [`watch.draft-files`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L211)
- [`watch.style-refresh`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch-jobs.ts#L214)

## Watcher entry points

- [`watch.files`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch.ts#L164)
- [`watch.arrivals`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch.ts#L170)
- [`watch.voice-naming`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch.ts#L195)
- [`watch.icons`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch.ts#L206)
- [`watch.poll`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/watcher/watch.ts#L271)

## Processing steps

- [`contact-people`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L290)
- [`gather`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L297)
- [`units`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L304)
- [`episodes`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L317)
- [`extract`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L328)
- [`matters`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L339)
- [`matter-records`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L349)
- [`icons`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L364)
- [`matter-situations`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L388)
- [`project-situations`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L398)
- [`recorded-days`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L419)
- [`exchange-counts`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L427)
- [`mentions`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L435)
- [`year-work`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L443)
- [`closeness`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L455)
- [`report-facts`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L462)
- [`pages`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L480)
- [`communication-styles`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L493)
- [`situations`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L501)
- [`appointments`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L508)
- [`exchange-reads`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L518)
- [`conversation-summaries`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L547)
- [`voice-naming`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L574)
- [`index`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L597)
- [`day-records`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L608)
- [`hear-voice-notes`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L622)
- [`historical-units`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L639)
- [`passages`](https://github.com/eric-edouard/life/blob/2672d3eda1ff2d31fba29c585d0760f7570e1153/apps/server/src/host/night/processing-steps.ts#L647)
