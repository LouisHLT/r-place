# ADR-0023 — Grafana on Cloud Run behind Identity-Aware Proxy

- **Status**: Accepted
- **Date**: 2026-12-03
- **Deciders**: project owner; team approval through pull request review
- **Supersedes**: the hosting and access of Grafana in [ADR-0021](0021-prometheus-and-grafana-for-monitoring.md)

## Context

The team and the instructor must reach the whole monitoring of `dev` and `prd` from a browser, signed
in with a Google account that was given access to the project (issues #203 and #204).

Cloud Monitoring, Cloud Logging and Cloud Trace are already in the Google Cloud console, behind
project IAM. Grafana is not: ADR-0021 runs it in the cluster with no public address, so opening it
needs `gcloud`, `kubectl`, a port-forward and the shared `admin` password.

Constraints:

- The accounts to admit are outside the Google Cloud organization of the projects. The
  Google-managed OAuth client of Identity-Aware Proxy (IAP) only admits users of the organization;
  others need a **custom OAuth client** with an **External** consent screen
  ([custom OAuth](https://docs.cloud.google.com/iap/docs/custom-oauth-configuration)).
- The budget is 20 EUR per month and per project (`infra/access/budget.tf`).
- The repository is public ([ADR-0022](0022-public-repository.md)): no client secret in it.
- Grafana has no disk; its datasource and dashboards are already declared as code.

## Options considered

Costs are per environment and per month, from list prices read through a web search on 2026-12-03;
check them on the pricing pages before relying on them.

1. **Grafana on Cloud Run, IAP enabled on the service** — HTTPS `run.app` URL, no load balancer and
   no domain name ([IAP for Cloud Run](https://docs.cloud.google.com/run/docs/securing/identity-aware-proxy-cloud-run)).
   Scales to zero. Close to no cost for occasional use: about 0.09 USD per active hour with 1 vCPU and
   512 MiB once the free tier of the billing account is used up
   ([pricing](https://cloud.google.com/run/pricing)). Grafana leaves the cluster, and the first page
   after an idle period waits for a cold start.
2. **Grafana stays on GKE, behind the Gateway API, an external HTTPS load balancer and IAP** — keeps
   the current deployment, but needs a domain name and a certificate, and the forwarding rule alone is
   about 18 USD (0.025 USD per hour, [pricing](https://cloud.google.com/load-balancing/pricing)),
   even with no visitor.
3. **Public Grafana with its own Google login** (`auth.google`) — same endpoint, domain and cost as
   option 2, and the Grafana login page itself is exposed to the internet.
4. **No change** — free, the console covers Cloud Monitoring, but Grafana (and with it the runner
   activity, [ADR-0021](0021-prometheus-and-grafana-for-monitoring.md)) stays out of reach without
   cluster access.

## Decision

Option 1. It is the only one that gives an HTTPS address restricted to chosen Google accounts without
a load balancer or a domain name, and Grafana keeps no state that would tie it to the cluster.

- **Service**: `grafana` on Cloud Run in each environment, in the `foundation` stack next to the
  dashboard files. Pinned `grafana/grafana` image, pulled through an Artifact Registry remote
  repository. Request-based billing, minimum 0 and maximum 1 instance (its local database is not
  shared and is lost when the instance stops).
- **Provisioning**: the datasource and the files of `infra/foundation/dashboards/` are mounted as
  files from Secret Manager. They stay the only source of the dashboards.
- **Access**: IAP is enabled on the service and nobody gets `allUsers`. The IAP service agent is the
  invoker added for browser access. `team_members` and `instructor_email` get
  `roles/iap.httpsResourceAccessor` in the `access` stack.
- **OAuth client**: the consent screen (External) and the custom client are created by hand in the
  console, once per project. An Owner gives the client to IAP with `gcloud`, so that the client secret
  reaches neither the repository nor a Terraform state.
- **Sign-in**: Grafana trusts the signed IAP header `X-Goog-IAP-JWT-Assertion` (`auth.jwt`), and
  checks its signature, issuer and audience
  ([signed headers](https://docs.cloud.google.com/iap/docs/signed-headers-howto)). No second login;
  users are Viewer. The `admin` password stays in Secret Manager.
- **Data**: unchanged. One Cloud Monitoring datasource, read by a dedicated service account with
  `roles/monitoring.viewer`. Managed Prometheus keeps collecting the runner metrics in the cluster.
- **Unchanged**: alerts, the Cloud Monitoring dashboards, Cloud Logging and Cloud Trace. They are
  reached through the console with project IAM.

## Consequences

- Positive: one URL per environment, no cluster credentials and no shared password; access is a list
  of accounts in code; Grafana stays up when the cluster has a problem; the system pool gets memory
  back.
- Negative / trade-offs accepted: Grafana now has a public address, protected by IAP; a manual OAuth
  setup per project; a cold start after idle time; anything saved only in Grafana is lost, more often
  than today; a Grafana page left open with auto-refresh keeps the instance billed.
- To verify in `dev` before `prd`:
  - an account outside the organization, with the grant, gets in; one without it is refused;
  - whether the consent screen can stay in *Testing*: Google documents no seven-day expiry when only
    the `openid`, `email` and profile scopes are requested
    ([app audience](https://support.google.com/cloud/answer/15549945));
  - the pinned Grafana version accepts the IAP token with `auth.jwt`;
  - the IAP OAuth settings can be set once on the project and survive a destroy of `foundation`;
  - the roles that `github-apply` is missing, if any.
- Follow-up work: access and OAuth client (#205), deployment and removal of the in-cluster Grafana
  (#206), the page of monitoring links (#207). After #206, check whether the system pool can go back
  from `e2-medium` to `e2-small` (about 14 USD per month and per environment according to ADR-0021).
