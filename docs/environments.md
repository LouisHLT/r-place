# Environments

Overview of the cloud environments, their purpose, isolation model, and GCP project details. Read
it before creating, importing or deleting anything in a project, and to know what the Terraform code
does and does not manage.

The decision to isolate environments into distinct GCP projects is recorded in
[ADR-0004](adr/0004-terraform-layout-and-environments.md).

## Summary

The values that configure each environment (project ID, region, network ranges, state bucket) are
in `infra/<stack>/<env>.tfvars` and `infra/<stack>/backends/<env>.hcl`; this page does not repeat
them. How to run the code is in [infra.md](infra.md).

The deployment state below was read from the `terraform-deploy` runs on **2026-12-02**. The
foundation and serverless stacks are applied only by that workflow, so its last green run per
environment tells which version of the code an environment runs. Re-read the runs (*Actions >
terraform-deploy*) before relying on it.

| | dev | prd |
|---|---|---|
| Project ID | `teampasx-cloudnative-dev` | `teampasx-cloudnative-prd` |
| Project number | 812267599723 | 1024204425086 |
| Created | 2026-10-22 | 2026-10-23 |
| Billing | enabled; one budget with alerts, in the access stack (`015B95-C1627B-339E15`) | enabled; one budget with alerts, in the access stack (`015B95-C1627B-339E15`) |
| Access stack | applied by hand (see below) | applied by hand (see below) |
| Foundation stack | `v1.2.0`, applied 2026-12-02 | `v1.2.0`, applied 2026-12-02 |
| Serverless stack | `v1.2.0`, applied 2026-12-02 | `v1.2.0`, applied 2026-12-02 |
| Frontend (Firebase Hosting until v1.2.0, Cloud Run `frontend` + `realtime` after ADR-0024) | `v1.2.0`, deployed 2026-12-02 | `v1.2.0`, deployed 2026-12-02 |

A release applies dev first, then waits for the approval of the `prd` environment before it applies
prd. Both environments run the same version.

Values set by hand in each project after the first serverless apply (Terraform creates the secrets
empty): the versions of the secrets `discord-public-key`, `discord-client-secret` and `hello-greeting`.
Without a version, the function that reads the secret answers 500 (`/hello` did until 2026-12-01). The Discord
application is shared by both environments, so its *Interactions Endpoint URL* points at the
gateway of one environment at a time (prd for the defense).

Pull request jobs run on the self-hosted runners of prd: the repository variable `RUNNER_LABEL` is
`arc-prd` (set on 2026-12-01). Release and destroy jobs stay on GitHub-hosted runners.

## Working with environments

Switch active project in the Google Cloud CLI:

```bash
# Switch to dev
gcloud config set project teampasx-cloudnative-dev

# Switch to prd
gcloud config set project teampasx-cloudnative-prd
```

Inspect project metadata:

```bash
gcloud projects describe teampasx-cloudnative-dev
gcloud projects describe teampasx-cloudnative-prd
```

Planning infrastructure for an environment is detailed in [infra.md](infra.md).

## Managed by Terraform

### Foundation stack (Network & GKE Cluster), in both projects

Defined in `infra/foundation`, applied by `terraform-deploy` (versions in the summary). The design is in
[ADR-0013](adr/0013-network-topology-and-ip-addressing.md) and the topology in
[infra.md](infra.md#network-topology). Each project holds:

| Resource | dev | prd | Purpose |
|---|---|---|---|
| VPC (`google_compute_network`) | `teampasx-dev-vpc` | `teampasx-prd-vpc` | Dedicated custom-mode VPC |
| Subnet (`google_compute_subnetwork`) | `teampasx-dev-vpc-subnet` (`10.10.0.0/24`) | `teampasx-prd-vpc-subnet` (`10.20.0.0/24`) | Primary subnet for GKE nodes with Private Google Access |
| Pods Range (secondary) | `pods-range` (`10.11.0.0/16`) | `pods-range` (`10.21.0.0/16`) | Alias IP range for Kubernetes Pods |
| Services Range (secondary) | `services-range` (`10.12.0.0/20`) | `services-range` (`10.22.0.0/20`) | Alias IP range for Kubernetes Services |
| Cloud Router (`google_compute_router`) | `teampasx-dev-vpc-router` | `teampasx-prd-vpc-router` | Regional router in `europe-west1` |
| Cloud NAT (`google_compute_router_nat`) | `teampasx-dev-vpc-nat` | `teampasx-prd-vpc-nat` | Egress NAT for private nodes and runners |
| GKE Cluster (`google_container_cluster`) | `teampasx-dev-vpc-gke` | `teampasx-prd-vpc-gke` | Private GKE cluster in `europe-west1-b` for CI/CD runners |
| System Node Pool (`google_container_node_pool`) | `system-pool` (1 × `e2-medium`) | `system-pool` (1 × `e2-medium`) | Dedicated pool for controllers and cluster services |
| Runner Node Pool (`google_container_node_pool`) | `runner-pool` (0-2 × `e2-medium` Spot) | `runner-pool` (0-2 × `e2-medium` Spot) | Autoscaling Spot pool with `runner=true:NoSchedule` taint |
| Monitoring Dashboard (`google_monitoring_dashboard`) | `teampasx-dev-vpc-gke-overview` | `teampasx-prd-vpc-gke-overview` | Cloud Monitoring dashboard for cluster nodes, pods, and runners |
| Alert Policies (`google_monitoring_alert_policy`) | Node CPU/Memory high, container restarts, runner jobs waiting, hello errors | same as dev | Alerts on resource pressure, container failures, runners and the function; each one emails the three team members (`alert_emails`) |
| Grafana (`helm_release`) and the PodMonitoring of the runner controller | applied | applied | Dashboards of the cluster and the functions ([ADR-0021](adr/0021-prometheus-and-grafana-for-monitoring.md)) |
| Workload Identity and External Secrets Operator (`helm_release`) | applied | applied | Copies the runner credentials from Secret Manager into the cluster ([ADR-0016](adr/0016-external-secrets-operator.md)) |
| Actions Runner Controller (`helm_release`) | applied | applied | Scale set `arc-dev` / `arc-prd`, 0 to 2 runners (`runner_max_count`) on the `runner-pool`, authenticated with the organization's GitHub App `teampasx-arc-runners` (`runner_auth_type = "app"`, #151) ([ADR-0014](adr/0014-actions-runner-controller.md)) |

### Serverless stack, in both projects

Defined in `infra/serverless`, applied by `terraform-deploy` after the foundation stack. The
reference is [serverless.md](serverless.md). Each project holds: API Gateway (`gateway.tf`,
`openapi.yaml.tftpl`), six Cloud Run functions (`hello`, `discord-proxy`, `web-draw-proxy`,
`draw-worker`, `snapshot-notifier`, `auth-callback`) with one runtime service account each, the
Pub/Sub topics `pixel-draw-events` and `snapshot-ready` with their dead-letter topics, Firestore
and its rules, the private snapshot bucket, the secrets of the functions, Firebase (project, web app,
Authentication), the Cloud Run services `frontend` and `realtime`, Artifact Registry `functions` and `services`, the application dashboard and alerts.
Both environments hold the same resources.

### Access stack, in both projects

Defined in `infra/access`, applied by hand on 2026-10-23 with a project Owner's login. The design
is in [ADR-0011](adr/0011-workload-identity-in-the-access-stack.md) and the behaviour in
[infra.md](infra.md#github-actions-authentication). Each project holds the same resources:

| Resource | Name | Purpose |
|---|---|---|
| Workload identity pool | `github` | Trust anchor for GitHub Actions |
| Pool provider | `github-actions` | Accepts GitHub's OIDC tokens, only from `R-PalaceOnDanse/Cloud-Native-DevOps` |
| Service account | `github-plan` | Read-only identity for `terraform plan`, usable by any workflow of the repository |
| Service account | `github-apply` | Identity for apply and destroy, usable only by the GitHub environment of the same name as the project's environment |
| Project roles of `github-plan` | Viewer, Security Reviewer, Service Usage Consumer, API Keys Viewer, Firebase Rules Viewer (#196), custom role `helmStateReader` | Refresh the state, read IAM policies, the API key, the Firestore rules and the Helm release records |
| Project roles of `github-apply` | Scoped least-privilege roles, `apply_project_roles` in `infra/access/main.tf` (Compute Network Admin, Kubernetes Engine Admin, Service Usage Admin, Service Account Admin, Service Account User, Project IAM Admin, Secret Manager Admin, Cloud Run Admin, Cloud Functions Admin, API Gateway Admin, Service Management Admin (#188), API Keys Admin, Storage Admin, Monitoring Admin, Logging Admin, Pub/Sub Admin, Datastore Owner, Firebase Rules Admin, Firebase Admin, Identity Platform Admin, Artifact Registry Admin); no project-wide Service Account Token Creator | Create resources and their IAM bindings without broad Editor permissions |
| State bucket role | `roles/storage.objectAdmin` on the bucket, for both accounts | Terraform writes a lock even for a plan |
| Impersonation bindings | `roles/iam.workloadIdentityUser` on each account | Who may use each account, as described above |
| Enabled APIs | Cloud Resource Manager, IAM, IAM Credentials, Security Token Service, Cloud Billing, Secret Manager | Required by the federation, the budget and the secrets; left enabled on destroy |
| Secret `grafana-admin-password` | Secret Manager | Admin password of Grafana, value added by hand, `prevent_destroy` |
| Secret `arc-github-token` | Secret Manager | Former personal token of the runner controller, read only in the rollback mode `runner_auth_type = "token"`; its versions are destroyed once the App is active, `prevent_destroy` ([ADR-0016](adr/0016-external-secrets-operator.md)) |
| Secrets `arc-github-app-id`, `arc-github-app-installation-id`, `arc-github-app-private-key` | Secret Manager | GitHub App credentials of the runner controller, values added by hand, `prevent_destroy` (Issue #151, [ADR-0016](adr/0016-external-secrets-operator.md)) |
| Human access, billing viewer of the instructor, and budget (`members.tf`, `budget.tf`) | Billing account `015B95-C1627B-339E15` (free credits) | Managed as code; the bindings of the previous account `01A021-589B0D-8ED8BC` are only forgotten by Terraform, remove them by hand |

The full names of the provider and of the two accounts are the outputs of the stack
(`terraform -chdir=infra/access output`).

## Not managed by Terraform

Created by hand, or by someone else, and not described by any code in this repository.

### In both projects

- **The project itself and its billing link.** The human access (team Owner, instructor Editor
  and Billing Account Viewer) is managed as code in `infra/access/members.tf`. One team member also
  holds *Project Mover* on dev, granted by hand.
- **The state bucket** (`state_bucket_dev`, `state_bucket_prd`), created by hand before the first
  `init`, in `europe-west9`. Its properties are in [infra.md](infra.md#rules); creating one is
  described there.
- **The APIs enabled by default on a new project** (BigQuery, Cloud Storage, Logging, Monitoring
  and similar).

### Only in dev, found on 2026-10-23

- **A second federation, removed on 2026-10-23.** A pool `github-actions` and a service account
  `github-terraform-dev` (Compute Network Admin) had been created by hand in dev, next to the
  `github` pool of the access stack. The pipelines use the access stack's pool, which `auth-check`
  proves works in both projects, so both were deleted (a deleted pool or account can be restored
  for 30 days). Nothing outside the access stack now authenticates GitHub Actions.
- **The Firebase APIs and the `firebase-adminsdk-…` service account** found that day most likely
  came from the spike of [ADR-0018](adr/0018-firebase-hosting-auth-and-rules-spike.md). Firebase (project, web app,
  Authentication, Hosting site, Firestore rules) is now managed by the serverless stack
  (`infra/serverless/firebase.tf`, `firestore_rules.tf`).

### Only in prd

Nothing beyond the access stack, the state bucket and the human access listed above.
