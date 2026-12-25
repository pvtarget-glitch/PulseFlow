# Acceptance measurements

The disposable CI job runs k6 on loopback with a shared per-route rate limit. It ramps to 30 interactive VUs. Each iteration submits a unique file and one duplicate with the same idempotency key and then waits 40 seconds. This is not a saturation test. Unique and duplicate p95 acceptance must each be below 250 ms, every duplicate must return the original task ID, every unique must return 201, and no 5xx is allowed. The numerator and timing include all requests of each class, including errors.

The separate chaos run queues twenty 4 MiB objects while the worker is intentionally stopped, observes actual PROCESSING after restarting, SIGKILLs that worker only, then verifies all task statuses, one charge and audit per input, SHA-256 and exact downloaded artifact bytes. An unsuccessful load threshold does not skip the independent worker recovery check. Machine-readable PF_BENCH and PF_CHAOS results appear in the GitHub-hosted job log; deployment throughput and production recovery time require measurements on the intended hardware and storage.

## Recorded measurements

[First 30-VU run](https://github.com/pvtarget-glitch/PulseFlow/actions/runs/51830229035/job/160237328455): 208 HTTP requests, new admission p95 **19.25 ms**, idempotent replay p95 **4.83 ms**, 100% response checks, zero 5xx. Grafana returned its provisioned dashboard and both authenticated Prometheus targets were up. This run did **not** pass chaos: after a real worker SIGKILL, zero of twenty 4 MiB tasks had reached COMPLETED at the test deadline. Passing latency numbers alone do not constitute release acceptance.

[Corrected worker, same load and kill criteria](https://github.com/pvtarget-glitch/PulseFlow/actions/runs/51833977484/job/160249323266):

| Measurement | GitHub-hosted disposable run |
|---|---:|
| Peak virtual users / total HTTP requests | 30 / 208 |
| Unique admission p95 / duplicate replay p95 | 23.95 ms / 4.66 ms |
| HTTP response checks / 5xx | 100% passed / 0 |
| Worker jobs in PROCESSING immediately before SIGKILL | 2 |
| Unique 4 MiB inputs / completed / byte-verified outputs | 20 / 20 / 20 |
| Charged quota increments | 20 |
| SIGKILL through recovery **and verification of all outputs** | 65.701 s |

The earlier failure was at the upload of the **already compressed result file** from Bun to S3, not at admission or quota reservation. [Per-stage evidence](https://github.com/pvtarget-glitch/PulseFlow/actions/runs/51832166602/job/160243449762) showed failed artifact uploads and fifteen stuck PROCESSING rows. An isolated SDK stream also logged that its 60-second timeout was warning-only. The worker now signs an internal write URL and streams a disk-backed Bun file with a signed, known Content-Length. It refuses redirects, enforces TLS verification by default and has a canceling deadline. Private write URLs are never returned or logged. Other SDK calls now throw on request timeout. The polling interval, job count, per-file size, normal HTTP rate cap and latency thresholds were not relaxed. A test-only append-only observer in subsequent CI runs records individual transitions into COMPLETED, without filtering duplicates. It never runs against an existing installation.
