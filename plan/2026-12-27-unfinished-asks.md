# Keep the owner's requests through interruptions and replies [REVIEW]

Created: 2026-12-27
Updated: 2026-12-27
Branch: t3/life-unfinished-asks

1. A steered request can displace the opening ask. Give the model the still-open original and outstanding entry identities and words at steer time. Preserve immediate steering, answer_follow_up, shared corrections and Stop. Keep the check inside the current turn. Fail visibly when delivery is uncertain. Never replay actions, infer intent from prose, grant new powers or let new arrivals disappear while settling. Exercise a lookup interrupted by a separate change, reversed order, a correction, failure, cancellation and repeated steers.
2. Trace an active worker with a due first turn, unconsumed ask.told and no turn through dispatch and closure. Fix the missed dispatch or terminal reporting at the existing lifecycle boundary. Expose actual pickup versus pending or blocked work to Ask Life. No second dispatcher, blind retry, busy loop or bypass of holds, power, spending, deletion or source restrictions. Test an unstarted handoff, blocked work, a legitimate wait and exactly-once result after recovery.
3. Give goal creation and the observer the original request, current goal and reply evidence needed to distinguish a request for information from responsibility to follow through. Keep outstanding work visible when an external reply requires a next step, including an owner decision, without assuming further authority. Preserve closure for a genuinely satisfied goal. Test conditional return instructions versus information only and an unrelated outcome. Verify reminders and watches independently. No automatic purchases, sends, cancellation by matching text, or changes to live records.
Use existing storage and T3. Check prompt history and regression cases before approved version changes. Use synthetic paired tests, focused code review and hosted checks. No personal examples in repository.

Independent plan review cleared the approach. At steer time exclude in-flight, refused, uncertain, answered and deleted entries. Use the existing turn first. Keep answers to shared corrections together.

## Implementation and evidence

- The runtime has no read-only same-session second pass. A second full-power turn could repeat an action. Steer v4 keeps the opening request visible in the existing turn. Code checks delivery facts only. A shared reply can still omit something if the model misjudges it.
- A subject that can no longer wake used to defer closure for unread words indefinitely. Terminal handoffs now settle once. An unavailable runtime can also prevent a first turn. Its precise historical availability is unknown. Dispatch tests cover refusal before and after acceptance, recovery, closure, busy workers and holds.
- The observer receives the verified request excerpt (the source quote limit is 300 characters) and independent watches. Explicit goals stay intact. No new classifier or automatic action. Standalone reminders have their own lifecycle. A reply alone gives no authority to cancel one.
- Live model with fabricated data, OpenRouter DeepSeek V4.1 Flash. Steering 6/6, health 3/3, draft 3/3, setup 2/2. Observer v23, same concert hall reply requiring a prepaid shipping case, same goal of knowing how to recover a violin. With only a source quote the model overreached on the information-only case. With the request labeled, it revised the Matter for “Follow through until my violin is back with me” and closed it for “Just find out how to get my violin back. I will arrange it myself.” Evaluate the original Matter by id even if the model also opens a reply task.
- Synthetic server tests cover the rendered input, steering races, terminal result and no replay. No production activity was initiated. Windows and live rollout are unverified.
