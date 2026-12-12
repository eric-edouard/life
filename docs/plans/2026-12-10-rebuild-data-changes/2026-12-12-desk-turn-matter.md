# Desk turns and spending (#2789)

Desk store step 5 backs up the store and adds nullable `turn.matter_id` and its index. Both turn paths capture the assignment’s matter at insertion.

Old turns keep a null matter. Their costs remain in overall totals. For each bound assignment with history, `cursor` holds `spending-matter-at-upgrade:<assignment id>` with its matter at upgrade. This keeps those costs under the existing cap without attributing old turns or approvals to a matter. An unbound assignment keeps its unbound costs. Repointing never moves the balance.
