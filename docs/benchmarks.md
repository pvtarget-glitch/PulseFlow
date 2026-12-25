# Acceptance measurements

The disposable CI job runs k6 on loopback with a shared per-route rate limit. It ramps to 30 interactive VUs. Each iteration submits a unique file and one duplicate with the same idempotency key and then waits 40 seconds. This is not a saturation test. Unique and duplicate p95 acceptance must each be below 250 ms, every duplicate must return the original task ID, every unique must return 201, and no 5xx is allowed. The numerator and timing include all requests of each class, including errors.

The separate chaos run queues twenty 4 MiB objects while the worker is intentionally stopped, observes actual PROCESSING after restarting, SIGKILLs that worker only, then verifies all task statuses, one charge and audit per input, SHA-256 and exact downloaded artifact bytes. An unsuccessful load threshold does not skip the independent worker recovery check. Machine-readable PF_BENCH and PF_CHAOS results appear in the GitHub-hosted job log; deployment throughput and production recovery time require measurements on the intended hardware and storage.

## Recorded measurements

[First 30-VU run](https://github.com/pvtarget-glitch/PulseFlow/actions/runs/51830229035/job/160237328455): 208 HTTP requests, new admission p95 **19.25 ms**, idempotent replay p95 **4.83 ms**, 100% response checks, zero 5xx. Grafana returned its provisioned dashboard and both authenticated Prometheus targets were up. This run did **not** pass chaos: after a real worker SIGKILL, zero of twenty 4 MiB tasks had reached COMPLETED at the test deadline. Passing latency numbers alone do not constitute release acceptance.
