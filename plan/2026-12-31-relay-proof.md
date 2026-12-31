# Public relay verification [DONE]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/relay-proof
PRs: [#6829](https://github.com/eric-edouard/life/pull/6829)

An outside reader should be able to check both hosted relays against public source without
trusting an image tag. Keep the existing deployment and rollback paths unchanged.

## Milestones

- [x] Design · Independent review passed. The owner approved a dedicated read-only environment secret restricted to main.
- [x] Compare · Six synthetic tests passed for image identity, fleet refusal and job isolation. Both hosted builds passed.
- [x] Publish · [First signed comparison](https://github.com/eric-edouard/life/actions/runs/52995614934) for both services on main.

Run a credential-free build on verifier branch changes. Use a daily and manually dispatched main-only GitHub workflow. Separate clean hosted jobs
rebuild the public Dockerfiles at the workflow SHA, and independently observe both machines
through Fly's HTTPS API. Compare against current source, not a commit chosen by the operator.
An unchanged older deployment can pass. Query all machines, including stopped ones. Require
nonempty fleets, only started/stopped states and one valid registry digest per app.
Review revision 3. A short-lived read-only token successfully fetched both Fly manifests and
application blobs by digest. Both have seven pinned Bun base layers, followed by one or two
zstd layers containing only regular files and directories. Use linux/amd64 buildx OCI output
without attestations for the clean build. Compare OS, architecture, full runtime image config,
the ordered seven base diff IDs and each additional layer's sorted paths, types, modes, owners
and file hashes. Verify the manifest and config digests. Fetch every layer including all seven
base blobs on both sides. Check each compressed blob against the ordered manifest descriptor
(size, SHA-256 and supported media type), decompress by type, compute the actual diff ID and
require it to equal the corresponding config value. Compare these verified ordered base hashes
against the fresh build from the digest-pinned Bun image. Reject a swapped base blob even with
a rewritten manifest and unchanged claimed diff IDs. Test both forged metadata and a different
internally consistent base. Publish exactly the attested bytes (no trailing newline). Ignore tar timestamps. Reject duplicates, unsafe paths, extended attributes,
whiteouts, links, unsupported entries, extra layers and volumes. No Docker create/export.
Require all machines to match fly.toml env plus Fly process group app and primary region,
mount path and name (web /data only), reject init/files overrides and mixed or incomplete results.
The live API matched these checks. No Fly-supplied code, paths or labels run in the workflow.

Only after owner approval, put an expiring read-only Fly token in a main-only GitHub environment.
Only observe fetches and fingerprints Fly blobs, via fixed HTTPS URLs with auth stripped
on redirect, no persistent Docker login. Only fingerprints and bounded public metadata pass
to compare. Limit the token to that step. Do not log machine responses or publish images. Use pinned
actions. A separate job without Fly credentials checks equality, writes a small JSON receipt
(source, run, UTC observation, apps, digests, counts, fingerprints), signs it with GitHub
artifact attestations and publishes the exact compact JSON line as the summary
of a dedicated GitHub check (public REST commit check-runs API) plus downloadable artifact.
Pin gh attestation verify to --signer-workflow eric-edouard/life/.github/workflows/relay-proof.yml
and --source-ref refs/heads/main. Check latest workflow status, SHA, observation time and run ID. No receipt on error, drift or outage.
Link latest runs and verification steps in SECURITY.md. This is a point-in-time comparison,
not hardware attestation, a check of secret values or live volume contents, or proof of DNS, live memory or routing.
Revoke the environment credential to disable observation. No deployment depends on this job.

Test changed bytes/config/metadata, timestamp tolerance, digest and fleet mismatches, empty or
unexpected responses, credential isolation and external verification of real receipts. If a
rebuild differs, investigate before signing. Never substitute the tag or weaken equality.
