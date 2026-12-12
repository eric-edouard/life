# Reference for verification at larger engineering teams

GitHub reported a 33% reduction in average wait to ship after adopting its merge queue. Shopify found that larger batches could reduce throughput once failures became expensive. The useful question for Life is how much work survives a failure on a single Mac.

Research recorded 13 December 2026. Figures below describe the publications’ own workloads and periods. They do not predict Life’s performance.

| Source | Published approach | Transfer to Life |
| --- | --- | --- |
| [GitHub Engineering, 2024](https://github.blog/engineering/engineering-principles/how-github-uses-merge-queue-to-ship-hundreds-of-changes-every-day/) | One entry point for publication, dynamic groups, conflict removal and branch protection. Over 500 engineers merged 2,500 PRs a month in the reported monorepo. | Automate the final fetch, verification and publication. Keep execution local. A local lock cannot enforce remote branch protection. |
| [Shopify Engineering, 2019](https://shopify.engineering/successfully-merging-work-1000-developers) | About 400 commits daily. The queue used batches of eight and built up to three batches ahead. Larger batches increased the cost of failure. | Limit work in flight. Start with one candidate, measure queue depth, then experiment with two compatible changes. Eight is not a target for this Mac. |
| [Chromium testing guide](https://www.chromium.org/developers/testing/fixing-flaky-tests/fixing_flaky_unittests/) | Ten unit tests per process in the documented setup. Independent retries can reveal sensitivity to preceding tests. Replay order and random seeds help reproduce it. | Preserve the complete ordered group and replay it before declaring a test flaky. Tune group size by duration and setup cost. |
| [Microsoft VSTest options](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-test-vstest) | The runner supports hang timeouts and diagnostic dumps. | Capture evidence before worker termination. Prefer a short local stack sample over a memory dump that could contain private data. |
| [Google Testing Blog, 2016](https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html) | Separate pre-submit and post-submit signals, selective retries and tracking of unreliable tests. | Classify test failures separately from infrastructure problems. Retain required checks. A passing retry does not erase the initial failure. |
| [Bazel, hermeticity](https://bazel.build/concepts/hermeticity) | Reproducible actions depend on known inputs and tool versions, isolated from incidental host state. | Prove which steps can be reused before caching. Avoid requiring a repository-wide build-system conversion up front. |
| [Meta Engineering, 2018](https://engineering.fb.com/2018/11/21/developer-tools/predictive-test-selection/) | Historical changes and results trained a model that caught over 99.9% of regressions while running roughly one-third of transitively affected tests. | Selection and caching are separate decisions. Start with deterministic dependency evidence. Life has not established a comparable training set or an acceptable miss rate. |
| [Dropbox Engineering, 2019](https://dropbox.tech/infrastructure/athena-our-automated-build-health-management-system) | Athena automated build health triage across more than 35,000 daily builds and millions of tests, including owner notification and recovery. | Automate repeatable diagnosis and aggregate recurring issues. Keep disabling tests, reverting changes and moving checks after merge outside the proposed automation. |

## Limits of the comparison

These teams had infrastructure, traffic and staffing unlike a single Mac. A queued test machine can build speculative candidates cheaply only when spare capacity exists. More parallel work here can delay the verified candidate or the owner’s running services. Compare useful merges per machine-hour, not the number of workers started.

The [Graphify pilot](graphify.md) checks one proposed input to change selection against real Life dependencies. The separate open-source spike will evaluate which pieces can be adopted before custom implementation.
