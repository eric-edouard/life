# Separation of concerns: second pass, 23 December 2026

The same nine briefs, run blind by fresh reviewers on `b0daebe6af`: none could open the first report, the plan, or the history. Compare with [the first pass](report.md). Grades come from different readers, so half a grade is noise; the counts are firmer. "[checked]" means the coordinator confirmed it in the code.

## Grades

| Area | 22 Dec | 23 Dec |
| --- | --- | --- |
| Data sources | B+ | B+ |
| Messaging bridges | B | B+ |
| Outgoing | B− | B+ |
| Host and foundations | B− | B |
| iPhone app | B− | B |
| Memory | B | B |
| Agents and models | B | B |
| Voice and pendant | B | B |
| Finding your way around | C+ | B |

## What improved

- Folder cycles: memory 19 folders to 0, host 17 to 0. The order is generated and a gate refuses exceptions.
- Gone from the findings: push filed as a recording source, outside SQL on the voice store, website sign-in inside the card folder, two modules in `host/messaging`, wake rules in two files, bridge sign-in written twice, `LifeStore` as the hub every screen needs.
- Every source family has one door. The server has folder pages, and their paths resolve.

## What did not

**Adding one more thing costs about the same.** The order between folders is now enforced; the number of lists that name a thing is not lower.

| Add | 22 Dec | 23 Dec |
| --- | --- | --- |
| Data source | 10 | 9 to 12 |
| Answer block | 13 | 12 |
| Chat network | 25 | about 30 |
| Cloud transcription provider | 28 | about 26 |

Counts are traced by reading, and the two readers did not list exactly the same files.

## Fixed in this pass

Communication styles, day records, and other people's personas, histories and stories ignored deletions, and words deleted while one was being written could stay in it (#4815) [checked]. The first pass missed it.

## What remains, in the order worth doing

1. **Appointments still ignore deletions**. An arrival appointment keeps its title, place and quote (`arrival-appointments.ts`, `readArrivalAppointments`), and `appointments.json` shows a deleted fact's appointment until the next night. Same rule as #4815; the calendar event Life already wrote needs a decision too.
2. **The new computer overview keeps its own lists** [checked]. `host/status/source-nodes.ts` names 16 sources in a second registry, and it branches on AI provider names. It landed after the first pass, through gates that did not see it. Put the label and wording on each source's descriptor.
3. **The name gates have holes** [checked]. `source-names.test.ts` misses `id`, `network` and `startsWith`. No gate looks for pendant kinds on the phone, or for `claudeAgent` outside its allowed places.
4. **The send guard has its own network list** [checked]. Instagram and LinkedIn are absent from its app names. Build it from `NETWORKS`.
5. **AI provider facts sit in about ten host files.** Credit, setup agent and voice support belong on the `Provider` entry. An unknown setup choice becomes Claude.
6. **Removing a network from the code leaves its bridge running** [checked], since every folder with a config starts. It only matters when a network is retired: run `bridge remove` first.
7. **Omi is written into the shared drain on the phone.** Leave it until a third pendant is real.
8. **The iPhone app's feature folders form one knot**: 22 of 25. Move shared pieces down when next touched; do not split packages.
9. **A trust check names events that no longer exist** (`agent-service/wakes/wake-due.ts`, `channel.`) [checked]. It fails closed. Reproduce before changing: it is about authority.
10. **Small and stale**: comments pointing to `inbound.ts`; two tabs instead of three in `Life/README.md`; blocks in the wrong folder in `apps/ios/AGENTS.md`; no page for `memory/owner-requests`; `docs/architecture.md` names `sources.ts` instead of `source-registry.ts` [checked].

## Looked at and dismissed

"Only what I ask" is not enforced inside `notifyPhone` itself, but nothing gets through: updates, appointments and cards check it, and the other pushes are his own alerts and answers [checked].

## Not checked

No build, no installed app, no real phone or pendant. Android, the Watch app and `agent-service/main-session/` were only skimmed.
