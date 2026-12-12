# Public cluster metrics rollout

## Architecture and boundaries

Use one image in two separate, unprivileged Deployments. The internal publisher runs only the fixed Prometheus collector and serves a cached `/snapshot` plus `/healthz`. The public web process reads a snapshot on a timer. Opening panels, typing commands and requesting snapshots never trigger PromQL. Neither pod needs a Kubernetes token or RBAC. Keep Cloudflare pointed only at the web Service.

1. **Measure** — verify aggregate series using read-only Prometheus queries. The cluster node-exporter job is `node-exporter-prometheus-node-exporter`; unfiltered host metrics include external machines. No confirmed website probe: do not derive public availability from application uptime.
2. **Publisher** — use fixed, label-free instant and range queries. The only output fields are observation time, total/ready nodes and non-terminal pods, active namespace count, rounded CPU and memory percentages, and up to 24 hourly samples of each. Missing percentages are null, never fabricated zeroes.
3. **Web** — cache and validate bounded JSON independently. Reject expired observations, future timestamps, impossible counts and invalid percentages. Show aggregate summaries in `infra`, `dashboard` and the three supported `kubectl get` commands. Never expose raw rows or error bodies.
4. **GitOps** — stage the internal Service, Deployment and narrowly scoped policy rules in `talos-gitops/apps/blazorterm/workload`. Use separate pod identities and default-deny rules. The web pod can access the snapshot, not Prometheus. Only the publisher can reach Prometheus among these two workloads.
5. **Verify** — run Release tests, Playwright, publish, exercise both process modes, render the Argo application and check schemas. Check access, freshness and metric values again after rollout.

## Validation completed before rollout

- .NET 11 Release publish, 140 .NET tests and 51 browser tests passed.
- The published publisher and web processes ran locally against a temporary loopback-only Prometheus port-forward. CPU and memory each returned 24 hourly samples. The web process rendered the node summary and rejected `/snapshot` with 404.
- Argo root parity passed. The BlazorTerm workload rendered 10 valid resources with no skipped schemas. Server-side dry-run diff showed two Deployments, two NetworkPolicies and one Service changing. Live network isolation still needs verification after deployment.

## Release gates

- Build the new image first. Pin both Deployments to its digest before enabling one publisher replica. The existing digest does not support publisher mode. No public route, shared credentials or cluster-reader role is required.
- After GitOps approval and sync, verify the internal endpoint only returns the documented fields; confirm `/snapshot` on the public host returns 404. Confirm the dashboard goes unavailable when samples expire and recovers without a restart.
- Rollback: remove `ClusterSnapshot__Url` from the web workload and scale the publisher to zero. Remove the dedicated network allowances and Service if retiring the feature. Never enable direct Kubernetes access as fallback.
