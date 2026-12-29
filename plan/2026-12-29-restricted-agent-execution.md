# Restricted agent execution [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: t3/agent-isolation-permissions

Keep background and plugin work within its assigned authority without reducing full computer access or changing approvals.

## Milestones

- [x] Delegation · D01. Enforce the existing no-helper rule at the Life credential boundary.
- [ ] Host isolation · D02. Hold OS enforcement for separate review and simultaneous synthetic task proof on macOS and Windows.

## Delegation, revision 1

At c19c7a4 the T3 hook refuses delegation on reads turns, but the tool server issues child credentials for any live root power. Patch 0015 authenticates child lineage. Keep that trusted check. In session-tool-credentials require a full root at issuance and verification of child keys, invalidate children on downgrade, retain root reads. In agent-tool-server reject a present empty child header instead of treating it as a root. Keep unmarked root requests unchanged. No new authority from a header. Document in SECURITY.md.

Test synthetic simultaneous full and reads grants, wrong keys and agents, child chaining, downgrade and re-upgrade, revoke, missing and blank markers, permitted full child and denied reads child at HTTP. Compare existing credential, guard and server tests before and after, including plugin and approval behavior. No extra I/O or stored change. Revert and restart to undo. This protects the delegated route only.

## Host isolation, pending design

Assignment power already distinguishes stranger-only work, reminders, peers, updates and plugin chat from full work. Plugin chat gets connector reads or no tools. Reads may use role-specific Life tools and schema discovery. Full workers retain shell, files, network and local account access under existing guards. Keep provider sign-in and model traffic in trusted T3. Its shared process and per-turn hooks provide no OS sandbox. Establish a separate launch boundary for untrusted execution before claiming same-user protection. Test denied private files, credentials, direct network and messaging alongside permitted Life reads, card approvals, full computer tasks, provider login, cancellation and restart on both hosts. Compare success and latency. Do not change server-wide environment, deploy, migrate data or enable unverified restrictions.

## Delegation evidence

Independent plan review passed revision 1. Synthetic baseline issued a child key to a reads root and served the agent tool list. After the change both routes return 401 with no tools for marked reads children. Root lists and full children still include agent context or connector day reads as appropriate. Connector lists exclude to-do writes. Credential, tool server, guard and plugin turn files passed locally (46 tests). Six embedded plugin integration cases skipped without a built T3. No OS isolation claim.

## D02 proposal · Execution location and authority are independent

**Full Access** stays the default on fresh and upgraded installations. Life works across the computer, connected services and paired devices within current platform permissions. Existing users keep their provider sign-ins, tools, approved plugins and authorized delegation. No additional setup, per-task choice or repeat technical approval. Full processes retain the user's ordinary OS access, including reachable files and credentials. Tool checks cannot protect those from arbitrary same-user code.

**Isolated** is a reversible owner choice. Life provisions, checks, and repairs its own protected workspace, preserving unfinished work. No Docker setup, terminal commands or permission chores. Keep the choice across restarts. Explain an unavailable capability once at the point of need. Never silently run on the host. This proposal ships no switch or enforcement.

### Evidence from implementations

[Earlier comparisons](https://github.com/eric-edouard/life/blob/74debc6da36f33b28cff8b4ac9d7f88116a24366/docs/research/2026-12-03-borrowed-features/report.md) and [the Nod investigation](https://github.com/eric-edouard/life/blob/6db26032028a04b2300ce8b0ef8841304e31f4b6/docs/research/2026-11-24-nod-and-life-pi.md) are starting points. These are source observations at pinned revisions. No peer was run.

- Nod separates [task files and disconnected command recovery](https://github.com/n8n-io/nod/blob/ab5461708ba3db02119ecf8f813460017650cc72/src/providers/docker/index.ts#L19-L26) from [origin and task revision checks](https://github.com/n8n-io/nod/blob/ab5461708ba3db02119ecf8f813460017650cc72/src/server/trust.ts#L135-L171). Borrow its [separate browser and server credentials](https://github.com/n8n-io/nod/blob/ab5461708ba3db02119ecf8f813460017650cc72/docs/src/content/docs/how-it-works/sandbox-and-browser.md). Avoid making container administration part of setup.
- Cindy binds [plugin partitions to the active owner and installation](https://github.com/makecindy/cindy/blob/7b9e00e716bace10f89ca71cd68ccc8149f0bed2/apps/desktop/src/main/cindy-brain/runtime/electronSandboxAdapter.ts#L335-L442) and [rechecks delegated provider access](https://github.com/makecindy/cindy/blob/7b9e00e716bace10f89ca71cd68ccc8149f0bed2/apps/desktop/src/main/device-link/providerShareDelegatedAccess.ts#L87-L158). Borrow invalidation on owner, installation or device change. Electron request rules with image exceptions cannot confine executable plugins.
- Hermes bounds [child tools by the parent's actual tools](https://github.com/NousResearch/hermes-agent/blob/38ba3c9c8016441a58eef20b706d7e0a3a3e95d6/agent/subagents/toolsets.py#L17-L86), distinguishes [configured from verified device access](https://github.com/NousResearch/hermes-agent/blob/38ba3c9c8016441a58eef20b706d7e0a3a3e95d6/approval/boundary.py#L174-L212) and [checks uncertain effects on resume](https://github.com/NousResearch/hermes-agent/blob/38ba3c9c8016441a58eef20b706d7e0a3a3e95d6/agent/subagents/effect_fence.py#L1-L14). Keep Life's roles and one-shot sends. Avoid copying a fixed child denylist or retrying uncertain sends.
- OpenClaw has [optional sandboxing](https://github.com/openclaw/openclaw/blob/b7ba44fef7f1f24800c197d9d4260aa041def215/src/agents/sandbox/config.ts#L240-L250), [rejects incompatible child execution](https://github.com/openclaw/openclaw/blob/b7ba44fef7f1f24800c197d9d4260aa041def215/src/agents/subagents/spawn/subagent-spawn-child-plan.ts#L112-L221) and [checks child ownership on recovery](https://github.com/openclaw/openclaw/blob/b7ba44fef7f1f24800c197d9d4260aa041def215/src/agents/subagents/registry/subagent-registry-run-recovery.ts#L68-L101). Borrow these checks. A saved mode alone proves neither current permission nor containment.
- Anthropic's sandbox-runtime [lists both hosts](https://github.com/anthropic-experimental/sandbox-runtime/blob/47408b1994099a3c42dbb849e95d225dbfabaf2b/src/sandbox/sandbox-manager.ts#L1930-L1948) and [probes Windows MXC per launch](https://github.com/anthropic-experimental/sandbox-runtime/blob/47408b1994099a3c42dbb849e95d225dbfabaf2b/src/sandbox/sandbox-manager.ts#L3480-L3501). Evaluate native confinement first. Support in a library establishes neither packaged availability nor protection of Life's credentials.

### Smallest enforceable design to test

1. Retain the [power decision](../apps/server/src/agent-service-reads/assignment-power.ts#L86-L202). Derive caller identity from the authenticated entry point before it becomes an assignment. A schedule or delegate retains the original authority ceiling. A message, file, model response or plugin payload cannot grant authority. Recheck current policy at each wake and before sensitive operations.
2. Keep the trusted provider transport and sign-ins in T3. Life owns per-turn grants for existing tools. Bind each to the caller, parent, role, execution mode and current revocation generation. Resolve device, plugin installation and resource scope at use. Stop, unpair, disable and mode change invalidate affected grants and descendants. Existing approvals still govern each consequential action. No raw vault, environment dump or provider secrets in workers.
3. Start with a synthetic background worker. Expose verified capabilities and actionable failures so the model can choose any permitted route. Run untrusted code and descendants under a separate OS boundary with private scratch space. Broker permitted file transfers, scoped memory reads, network destinations, paired-device actions and existing card operations through trusted services. No host shell, unrestricted device proxy or inherited host handles in isolation. [Approved command plugins](../apps/server/src/plugins/plugin-process.ts#L156-L180) can require declared secrets today. Preserve them in Full Access. Prove a brokered equivalent or disclose incompatibility before offering isolation.
4. Keep [session reuse](../apps/server/src/agent-service/runtimes/t3/t3-turn-lifecycle.ts) within one mode and authority generation. On a switch, close old access, stop affected work and confirm shutdown before reporting the switch complete. Keep unfinished work and safe context. Automatically resume compatible work with fresh grants. Do not replay pending effects or reuse a driver session across modes. Switching back cannot elevate an existing restricted job. On failure retain the requested restriction and repair automatically. Reconcile uncertain outcomes without repeating actions.

**Alternative.** A separate protected worker that can only call Life's existing read tools is smaller and enforceable for lookup-only work if the OS tests pass. It cannot deliver general isolated automation. Tool filters alone leave shared driver processes exposed. In bundled T3 at 180b54c5 the Codex app-server is shared per instance and turn sandbox settings target tool children. Claude tool selection and Pi hooks likewise give no driver guarantee. Require a verified launch boundary for every untrusted runtime path, including resume, or leave that path unavailable in Isolated. Avoid global environment changes. No upstream change proposed.

### Synthetic parity matrix

Run each row under both choices on macOS and Windows. Compare fresh launch, repeat, warm reuse, restart, retry and both switch directions with simultaneous full and isolated fixtures in both start orders. Verify actual returned content and effects. A successful status or visible tool alone is insufficient.

| Initiator | Authority to preserve | Recovery or refusal to prove |
| --- | --- | --- |
| Owner on host or paired app | Full computer, connected service and granted device tasks in Full Access. In Isolated use only authorized broker operations. | Keep app and phone-only checks, OS permission denial, unpair and reconnect. No second technical prompt. |
| [Authorized connected assistant](../docs-site/src/content/docs/privacy-and-security/agent-limits-and-approvals.md#L65) | Preserve full starts, draft approvals and allowed settings. Keep plugin activation, chat expansion and app-only confirmations gated. | Revoke pairing during a turn. Never treat assistant credentials as the phone. Restricting this broad trust would break existing workflows. Review separately before any change. |
| Inbound sender | Stranger-only work stays read-only even in Full Access. Preserve existing standing asks and known-writer rules. | Mixed sender, forwarded instructions and malicious attachments cannot authorize a child or send. |
| Schedule | Recompute from the original authorized task. Keep reminders read-only. | After restart or revocation a timer cannot restore lost powers or duplicate an effect. |
| Child or plugin | Authorized full workers retain helpers. Preserve main-session no-helper rule, plugin lookup on/off and role scopes. | Reject stale lineage, downgraded parent, changed installation and incompatible execution location. |

First use requires only existing pairing, sign-in and platform consent plus optional isolation selection. Repeat use adds zero prompts. Recovery may require reconnecting a revoked account or restoring a platform grant. Test iPhone, Mac app and Android separately. Measure task success, prompt count, cold and warm latency, cancellation delay and resource cost against the same fixtures before enforcement. Deny synthetic same-user data, backups, logs, temporary files, OS credentials and direct egress in isolation. Verify upgrades preserve Full Access, and rollback never runs opted-in work outside protection. Review durable changes and rollback before writing any preference.

**Evidence so far.** On bcabc42c92 the synthetic assignment-power and read-only-wakes files passed 16 tests including separate reusable reads and full sessions. These cover existing turn authority only. Neither host has passed the proposed OS matrix. No migration, device trial or performance comparison yet.

## D02a · Offline transition proof, revision 1

Test the cancellation primitive needed for an isolation switch before building a mode or backend. Reuse the current turn grant tests and fake T3 runtime. No changes to production code, peers, permissions, storage, UI, sign-in or approvals. A switch is simulated by cancelling the affected full turn. No isolated execution is implied.

- Hold a synthetic peer offline. Deny new root and child calls immediately on the affected turn and again after local settlement. Keep a second full worker reading actual fixture content and using an authorized child. Exercise real Life runtime stop forwarding for an app-owned remote task. Check local completion without waiting for the peer, ordinary delivered completion, and no new work dispatch on reconnect.
- Separate a local Stop request, settled local bookkeeping and observed remote exit. Show that different remote outcomes have indistinguishable Life projections today. In pinned T3 180b54c5 RemoteDelegation can consume a mode refusal before reporting stopped, and Orchestrator can also set stoppedThere after natural completion. Life's T3Subagent parser omits remoteChild. Neither that marker, result delivery nor stop dispatch proves remote shutdown.
- Test the minimum missing evidence with a fixture-only contract. Retain the uncertain task identity and effect across refusal, timeout, lost or delayed acknowledgement and reconnect. Require a trusted current peer observation matching the environment, thread, task, run and stop generation with terminal run and complete quiescent descendants. Reject mismatches, missing evidence and active descendants. Check confirmed exit independently of whether a prior effect ran. Reconnect reads status only. Never replay a task or effect, reissue an old grant or silently widen access.
- Keep remote shutdown unknown until that evidence exists. Use T3 as the durable source for unfinished work. A production solution requires authoritative readback and reconciliation after restart. Do not invent a second task ledger or block local Stop on that readback. Record the contract and remaining platform proof in this plan and clarify the existing boundary in SECURITY.md. No OS, live peer or device claim. Revert the test and documentation to undo.

### D02a result

Independent plan review passed. The three existing synthetic files passed 25 tests before the proof. With the new cases, 28 passed on macOS. A previously working child key was refused during cancellation and afterwards. An unrelated full worker still read the fixture through a child. Life forwarded Stop and finished locally with the peer silent. A late task event caused no new launch or message dispatch. This tests the local listener, not a live reconnect or a durable recovery path.

The smallest Life change today is to keep local cancellation independent and avoid claiming peer exit. At T3 180b54c5 see RemoteDelegation.ts (938–962 and 1080–1088), Orchestrator.ts (12106–12130), and Life's [task decoder](../apps/server/src/agent-service/runtimes/t3/t3-wire.ts#L161-L176). Reading another boolean from this projection cannot resolve the ambiguity.

Before enabling a switch, T3 must retain unresolved stops through disconnection and restart and expose a trusted fresh read for the exact peer, task, thread, run and stop generation with complete descendant coverage. On reconnect Life should reconcile by reading, never resubmitting. A missing run ID, refusal, timeout, lost response, stale observation or active descendant leaves shutdown unconfirmed. Keep the prior action's outcome separate even after exit. Preserve unfinished work and do not claim a completed transition while affected execution remains unverified. Only this proposed evidence rule is tested in a fixture. No live peer, host containment, UI timing or Windows verification.
