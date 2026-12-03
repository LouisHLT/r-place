# Infrastructure

How the Terraform code under `infra/` is organised, where each environment's values live, and how
to run it. Read by anyone who plans or changes cloud resources.

The decisions behind this layout are in [ADR-0004](adr/0004-terraform-layout-and-environments.md), and the network topology in [ADR-0013](adr/0013-network-topology-and-ip-addressing.md).
Three stacks exist:

- `foundation`: the foundational infrastructure of each environment: VPC network, subnets with GKE
  secondary ranges, Cloud Router, Cloud NAT, and the private GKE cluster dedicated to self-hosted
  GitHub Actions runners.
- `serverless`: the application (API Gateway, Cloud Run functions, secrets), described in
  [serverless.md](serverless.md).
- `access`: how GitHub Actions authenticates to Google Cloud without a key (Workload Identity
  Federation), budget alerts, and human access (team and instructor). Human access to both projects
  is managed in `infra/access/members.tf` so that destroying `foundation` never locks anyone out.

## Layout

Every stack has the same files:

```
infra/<stack>/
  backend.tf          empty GCS backend, filled at init time
  backends/<env>.hcl  state bucket and prefix of an environment
  <env>.tfvars        project, region and other values of an environment
  *.tf                the resources (main.tf, or one file per topic as in serverless)
  variables.tf        inputs, with validation
  outputs.tf          values other code needs
  providers.tf        Terraform and provider version constraints
```

`<stack>` is `foundation`, `serverless` or `access`, and `<env>` is `dev` (`teampasx-cloudnative-dev`) or `prd`
(`teampasx-cloudnative-prd`). Both environments run the same code; only `backends/<env>.hcl` and
`<env>.tfvars` differ. These two files are the single source of truth for the project IDs, the
region, the network names and ranges, and the state buckets: read them rather than copying their
values elsewhere. None of them is a secret, so they are committed. Full environment and project
descriptions live in [environments.md](environments.md).

## Rules

- **One region: `europe-west1` (Belgium)** for every regional resource, in both environments. It is
  one of the regions where API Gateway can be created ([ADR-0006](adr/0006-api-gateway-cloud-run-functions-pubsub.md)).
  `europe-west9` is not supported by API Gateway.
- **State** lives in a GCS bucket per environment, one prefix per stack (`access`, `foundation`, `serverless`). The
  state buckets were created by hand before the first `terraform init`, as they cannot be created
  by the code that stores its state in them (see [Create a state bucket](#create-a-state-bucket)).
  The two existing buckets are in `europe-west9`, with uniform bucket-level access and public
  access prevention enforced and the default 7-day soft delete; **object versioning is not
  enabled on them**. A bucket location cannot be changed afterwards; moving them to `europe-west1`
  means creating new buckets and migrating the state.
- **Networks do not overlap**: dev uses `10.10.0.0/24` and prd `10.20.0.0/24`, so the two can be
  peered or connected later.
- **No workspaces.** The environment is chosen by the two files above, never by a workspace.
- **Apply and destroy** of `foundation` and `serverless` are done by the pipeline ([ci.md](ci.md)):
  a release tag applies, the destroy workflow destroys. Do not run them from a laptop. The `access` stack is the
  exception: it is applied by hand by a project Owner, after its pull request is approved.

## Secrets

One place per kind of secret ([ADR-0015](adr/0015-secrets-in-secret-manager.md)). Terraform creates
a secret but never its value, because it would be written in the state.

| Kind | Where it lives | Who adds the value | Rotation |
|---|---|---|---|
| Runtime secret (function, runner) | Secret Manager | a team member: `gcloud secrets versions add <name> --data-file=-` | add a new version, then disable the old one |
| Pipeline configuration | GitHub repository variables | an Owner, from the `access` outputs ([ci.md](ci.md)) | `gh variable set` |
| Secret needed in the cluster | Kubernetes secret synced from Secret Manager | nobody | rotate it in Secret Manager |

No Terraform variable holds a secret. gitleaks scans the whole history on every pull request
(`secret-scan`), and before a commit once the hooks are active.

## Network topology

The `foundation` stack manages the networking resources for each environment. Both environments
use non-overlapping IP address spaces to allow peering:

| Environment | VPC Name | Primary Subnet (Nodes) | Pods Secondary Range | Services Secondary Range | Egress NAT |
|---|---|---|---|---|---|
| **dev** | `teampasx-dev-vpc` | `10.10.0.0/24` (256 IPs) | `10.11.0.0/16` (65,536 IPs) | `10.12.0.0/20` (4,096 IPs) | Cloud Router + Cloud NAT |
| **prd** | `teampasx-prd-vpc` | `10.20.0.0/24` (256 IPs) | `10.21.0.0/16` (65,536 IPs) | `10.22.0.0/20` (4,096 IPs) | Cloud Router + Cloud NAT |

- **Private Google Access** is enabled on each subnet so that private GKE nodes can reach Google APIs
  without public IPs.
- **Cloud NAT** provides outbound internet connectivity for private nodes/pods to pull images and packages
  without exposing external IP addresses.
- **Tear-down**: `terraform destroy` removes all network resources (including the hourly
  billable Cloud NAT gateway and Cloud Router). The budget alerts live in the `access` stack,
  which the destroy workflow never touches, so destroying `foundation` leaves the budget
  safeguards intact.

## GKE Cluster & Runner Node Pools

The `foundation` stack provisions a private, managed Google Kubernetes Engine (GKE) cluster in each
environment (`dev` and `prd`).

### Role & Architectural Constraint

In accordance with the project constraints (C05, C06):
- **100% Serverless Application**: Application workloads (pixel drawing, Discord bot proxy, workers,
  and real-time streaming) are strictly forbidden on GKE. The entire application runs serverless.
- **Dedicated CI/CD Infrastructure**: The GKE cluster is exclusively reserved for hosting
  self-hosted GitHub Actions runners (Action Runner Controller - ARC), cert-manager, metrics, and
  cluster-level controllers.

### Cluster Specification & Topology

The cluster resource is defined in `infra/foundation/gke.tf`:

| Property | Value | Justification / Details |
|---|---|---|
| **Resource** | `google_container_cluster.primary` | Declarative GKE control plane managed by Terraform |
| **Cluster Name** | `${var.vpc_name}-gke` | `teampasx-dev-vpc-gke` in dev, `teampasx-prd-vpc-gke` in prd |
| **Location** | `${var.region}-b` (`europe-west1-b`) | Zonal cluster pinned to zone `b` to avoid inter-zone egress latency/costs and regional capacity limits |
| **Network & Subnet** | `google_compute_network.main.id` / `google_compute_subnetwork.subnet_k8s.id` | Attached to the primary subnet (`10.10.0.0/24` in dev, `10.20.0.0/24` in prd) |
| **IP Allocation Policy** | Alias IP / VPC-native | Pods use `pods-range` (`10.11.0.0/16` dev, `10.21.0.0/16` prd); Services use `services-range` (`10.12.0.0/20` dev, `10.22.0.0/20` prd) |
| **Private Nodes** | `enable_private_nodes = true` | Cluster nodes do not receive external public IP addresses; outbound traffic uses Cloud NAT |
| **Control Plane Endpoint** | `enable_private_endpoint = false` | Endpoint is publicly reachable with Google IAM authentication, allowing direct operator and CI access without a bastion |
| **Master CIDR** | `172.16.0.0/28` | Dedicated private /28 block for GKE master control plane peering |
| **Default Node Pool** | `remove_default_node_pool = true` | Default pool deleted immediately; workloads run strictly in custom, purpose-built node pools |
| **Deletion Protection** | `deletion_protection = false` | Ensures `terraform destroy` tears down the cluster cleanly without retention locks |
| **Autoscaling Profile** | `OPTIMIZE_UTILIZATION` | Aggressively bin-packs pods to allow idle nodes to scale down quickly |

### Dedicated Node Pools

Compute resources are separated into two specialized node pools:

#### 1. System Node Pool (`system-pool`)
- **Node Count**: Fixed `1` node (`e2-medium`: 2 vCPU, 4 GB RAM, 20 GB pd-standard disk). It was an `e2-small`, which was already full with the runner controller, External Secrets Operator and the GKE system pods ([ADR-0021](adr/0021-prometheus-and-grafana-for-monitoring.md)).
- **Purpose**: Runs essential cluster daemonsets and controllers (CoreDNS, kube-proxy, cert-manager, metrics-server, and runner controllers).
- **Labels**: `role = "system"`.
- **Management**: `auto_repair = true` and `auto_upgrade = true`.

#### 2. Runner Node Pool (`runner-pool`)
- **Autoscaling**: `total_min_node_count = 0`, `total_max_node_count = runner_node_max_count`
  (2 in both environments). The pool scales to zero when no CI job is running; see
  [Cost safeguards](#cost-safeguards).
- **Machine Type**: `e2-medium` (2 vCPU, 4 GB RAM, 20 GB pd-standard disk).
- **Cost Safeguard (Spot VMs)**: Configured with `spot = true` to use Google Cloud Spot VMs, slashing compute costs by 60% to 91% compared to standard on-demand VMs.
- **Taint Isolation**: Configured with `taint { key = "runner", value = "true", effect = "NO_SCHEDULE" }` and label `role = "runner"`. This guarantees that system pods never schedule on runner nodes, allowing the pool to scale down to 0 instances when idle.
- **Management**: `auto_repair = true` and `auto_upgrade = true`.
- **Runner label**: the runners of dev are `arc-dev` and those of prd `arc-prd` (`runnerScaleSetName` in `values/runners-<env>.yaml`). A job reaches them with `runs-on: arc-dev`; how the workflows choose is in [ci.md](ci.md#where-the-jobs-run).

### Cost safeguards

An autoscaling mistake must not be able to burn the credits. Every limit below is enforced in code,
in both environments, and changes only through a pull request.

| Safeguard | Value | Where |
|---|---|---|
| Maximum runner nodes | 2 | `runner_node_max_count` in `infra/foundation/<env>.tfvars`, used as `total_max_node_count` of `runner-pool` in `gke.tf` |
| Runner nodes when idle | 0 | `total_min_node_count` of `runner-pool` in `infra/foundation/gke.tf` |
| Maximum runners | 2 | `runner_max_count` in `infra/foundation/<env>.tfvars`, passed to ARC as `maxRunners` in `helm-arc.tf` |
| System node | 1, fixed, `e2-medium` | `node_count` of `system-pool` in `infra/foundation/gke.tf` |
| Runner machines | Spot `e2-medium` | `spot = true` on `runner-pool` in `infra/foundation/gke.tf` |
| Node auto-provisioning | off | `cluster_autoscaling { enabled = false }` in `infra/foundation/gke.tf` |
| Monthly budget | 20 EUR per project, alerts at 50 %, 90 %, 100 % and forecast 100 % | `infra/access/budget.tf`, `budget_amount` in `infra/access/<env>.tfvars` |

Two checks stop a wrong value before it reaches the cloud:

- `runner_node_max_count` and `runner_max_count` only accept a whole number from 1 to 3. Raising the
  ceiling above 3 means changing the validation in `variables.tf`, in its own pull request.
- A `precondition` in `helm-arc.tf` refuses a plan where `runner_max_count` is greater than
  `runner_node_max_count`: one runner fills one `e2-medium` node, so extra runners would stay Pending.

With node auto-provisioning off, the cluster autoscaler can only resize the two node pools declared in
`gke.tf`; it can never create a new pool without a size limit.

**Idle scale-down.** `minRunners` is set to 0 in `helm-arc.tf`, so ARC keeps no runner pod when no job
is queued. With no runner pod left, the cluster autoscaler removes the runner nodes down to
`total_min_node_count = 0`; the `OPTIMIZE_UTILIZATION` profile makes it remove idle nodes sooner. The
`runner-load-test` workflow starts a burst of jobs to observe the scale-up and the return to zero,
and `scripts/watch-runner-scaling.sh` records the runner nodes and pods as CSV meanwhile.

**What the safeguards do not cover.**

- The budget only sends alerts (see [Budget alerts](#budget-alerts)): it never stops a resource.
- Some costs run as long as the `foundation` stack exists, even with no job: the GKE cluster
  management fee, the `system-pool` node, Cloud NAT, and the cluster monitoring and logging. To stop
  them, run the manual destroy workflow (see [Clean Teardown](#clean-teardown)); the budgets and the
  human access stay, since they live in the `access` stack.

### Connecting & Operating the Cluster

To configure `kubectl` credentials locally for an environment:

```bash
# Connect to dev cluster
gcloud container clusters get-credentials teampasx-dev-vpc-gke \
  --zone europe-west1-b \
  --project teampasx-cloudnative-dev

# Connect to prd cluster
gcloud container clusters get-credentials teampasx-prd-vpc-gke \
  --zone europe-west1-b \
  --project teampasx-cloudnative-prd
```

Inspect cluster nodes, labels, and taints:

```bash
# List all nodes with their assigned roles and node pools
kubectl get nodes -L role,cloud.google.com/gke-nodepool

# Check runner taint on runner nodes
kubectl describe nodes -l role=runner | grep -E "(Taints|Allocated resources)"
```

### Runner Authentication (GitHub App)

The ARC runner controller registers with GitHub using an **organization-owned GitHub App** (Issue #151, [ADR-0016](adr/0016-external-secrets-operator.md)). Credentials never pass through Terraform or Helm values, preventing accidental exposure in state files or logs.

Both environments set `runner_auth_type = "app"` in `infra/foundation/<env>.tfvars` (the variable
also defaults to `app`). The `arc-secret` chart then copies the three App secrets into the
Kubernetes secret `arc-github`. With `token`, it copies the personal token of `arc-github-token`
instead; that mode is kept only as a rollback.

#### 1. GitHub App Permissions

The GitHub App `teampasx-arc-runners` is owned by the organization `R-PalaceOnDanse` and installed only on `R-PalaceOnDanse/Cloud-Native-DevOps`, with the permissions ARC needs for repository-level runners and nothing else:
- **Repository permissions**:
  - `Administration`: Read and write (to register the runner scale set and its runners)
  - `Metadata`: Read-only (mandatory default)
- **Webhook**: inactive (the listener polls GitHub; it receives no webhook).

#### 2. Storing Credentials in Secret Manager

The `access` stack creates three secrets in Google Secret Manager per environment with `prevent_destroy = true`:
- `arc-github-app-id`: Numeric GitHub App ID
- `arc-github-app-installation-id`: Numeric App installation ID on the repository
- `arc-github-app-private-key`: RSA Private Key (.pem format)

After applying `infra/access`, add the secret values once per environment:

```bash
# Set App ID
printf '%s' '<APP_ID>' | gcloud secrets versions add arc-github-app-id \
  --project=teampasx-cloudnative-dev --data-file=-

# Set Installation ID
printf '%s' '<INSTALLATION_ID>' | gcloud secrets versions add arc-github-app-installation-id \
  --project=teampasx-cloudnative-dev --data-file=-

# Set Private Key PEM
gcloud secrets versions add arc-github-app-private-key \
  --project=teampasx-cloudnative-dev --data-file=/path/to/private-key.pem
```

With `runner_auth_type = "app"`, External Secrets Operator (ESO) synchronizes these secrets into the Kubernetes secret `arc-github` (namespace `arc-runners`) every hour, populating `github_app_id`, `github_app_installation_id`, and `github_app_private_key`. With `token`, it copies `arc-github-token` into the key `github_token`.

#### 3. Private Key Rotation Runbook

To rotate the GitHub App private key without downtime:
1. **Generate a new private key**:
   - In GitHub organization settings: `Developer Settings > GitHub Apps > [Your App] > General > Private keys`.
   - Click **Generate a private key** and download the new `.pem` file. (Keep the old key active temporarily).
2. **Add the new key version to Secret Manager**:
   ```bash
   gcloud secrets versions add arc-github-app-private-key \
     --project=teampasx-cloudnative-dev --data-file=/path/to/new-private-key.pem
   gcloud secrets versions add arc-github-app-private-key \
     --project=teampasx-cloudnative-prd --data-file=/path/to/new-private-key.pem
   ```
3. **Trigger immediate synchronization in GKE**:
   ```bash
   kubectl annotate externalsecret arc-github --namespace arc-runners force-sync=$(date +%s) --overwrite
   ```
4. **Verify listener health and pod creation**:
   ```bash
   kubectl get externalsecret -n arc-runners arc-github
   kubectl get pods -n arc-systems
   kubectl get pods -n arc-runners
   ```
5. **Revoke old key**:
   - Once verified, return to GitHub App settings and delete the old private key.
   - Destroy old versions in Secret Manager:
     ```bash
     gcloud secrets versions destroy arc-github-app-private-key --version=<OLD_VERSION> --project=teampasx-cloudnative-dev
     ```

#### 4. Legacy Token Decommissioning

Once `runner_auth_type = "app"` is released in an environment, retire the personal access token (`arc-github-token`):
1. Confirm the runner listener is authenticated through the GitHub App:
   ```bash
   kubectl get externalsecret -n arc-runners arc-github          # SecretSynced
   kubectl get secret arc-github -n arc-runners -o jsonpath='{.data}' | grep -o 'github_app_[a-z_]*'
   kubectl get pods -n arc-systems                               # the listener is Running
   ```
   ARC may keep a listener started with the old secret. If it logs authentication errors, delete
   its pod and the controller recreates it with the new one:
   `kubectl delete pod -n arc-systems -l app.kubernetes.io/component=runner-scale-set-listener`.
2. Check that a pull request job runs on a runner of the scale set.
3. Revoke the personal access token on GitHub (`Settings > Developer Settings > Personal access tokens`, on the account that created it).
4. Destroy the secret versions in both projects. The secret itself stays: it has `prevent_destroy`, and the `token` mode reads it on a rollback.
   ```bash
   for P in teampasx-cloudnative-dev teampasx-cloudnative-prd; do
     for V in $(gcloud secrets versions list arc-github-token --project=$P --filter=state=enabled --format='value(name)'); do
       gcloud secrets versions destroy "$V" --secret=arc-github-token --project=$P --quiet
     done
   done
   ```

### Cluster Monitoring & Observability

Observability for the cluster and runners is integrated natively with Google Cloud Monitoring and
Cloud Logging ([ADR-0010](adr/0010-native-gcp-observability.md)):

- **Native GKE Metrics & Logs**:
  - `monitoring_config`: System components, API server, controller manager, and scheduler metrics are collected automatically.
  - `managed_prometheus`: Google Cloud Managed Service for Prometheus (GMP) is enabled on the cluster, scraping Prometheus metrics seamlessly without requiring an in-cluster Prometheus server.
  - `logging_config`: System and workload logs (including runner pods) are streamed into Cloud Logging.
- **Runner metrics** ([ADR-0021](adr/0021-prometheus-and-grafana-for-monitoring.md)): the runner controller and its listeners expose Prometheus metrics (jobs waiting, runners busy and registered), switched on in `helm-arc.tf`. A `PodMonitoring` from the local chart `charts/arc-metrics` tells Managed Prometheus to scrape them. Check it with `kubectl get podmonitoring -n arc-systems`.
- **Cluster Overview Dashboard** (`google_monitoring_dashboard.cluster`):
  - Declared declaratively in `infra/foundation/monitoring.tf`.
  - Visualizes active node count across node pools (verifying autoscaling and scale-to-zero of `runner-pool`), allocatable vs used CPU and memory, container resource usage per namespace (`arc-systems`, `arc-runners`, `external-secrets`), and container restart rates.
- **Alert Policies** (`google_monitoring_alert_policy`):
  - **Node High CPU**: Sustained allocatable CPU > 85% for 5 minutes.
  - **Node High Memory**: Sustained allocatable memory > 85% for 5 minutes.
  - **Container Restarts**: Elevated restart rates alerting operators to CrashLoopBackOff or runner failures.
  - **Runner jobs waiting**: jobs assigned but not running for 10 minutes, or every runner busy for 8 minutes (PromQL on the `gha_*` metrics of the runner controller). The second condition is needed because GitHub never assigns more jobs than `maxRunners`.
  - **Hello errors**: any 5xx response of the `hello` function.
  - Every policy emails the addresses of `alert_emails` in `<env>.tfvars` (one `google_monitoring_notification_channel` each).
### Grafana

Grafana shows the cluster, the runners and the functions in one place
([ADR-0021](adr/0021-prometheus-and-grafana-for-monitoring.md)). It runs on the system pool, has no
disk and no public address. Its one datasource is Cloud Monitoring, which also serves the Managed
Prometheus data; it reads it as its own Kubernetes service account (Workload Identity, role
`monitoring.viewer`, no key).

The admin password is in Secret Manager (`grafana-admin-password`, created by the `access` stack) and
copied into the cluster by External Secrets Operator. Add it once per environment, after the `access`
stack is applied:

```bash
openssl rand -base64 24 | tr -d '\n' | gcloud secrets versions add grafana-admin-password \
  --project=teampasx-cloudnative-dev --data-file=-
```

To open Grafana, read the password, then forward the port and browse to `http://localhost:3000` (user
`admin`):

```bash
gcloud secrets versions access latest --secret=grafana-admin-password --project=teampasx-cloudnative-dev
kubectl port-forward --namespace monitoring service/grafana 3000:80
```

To change the password, add a new version with the first command; the cluster picks it up within the
hour.

The dashboards are files in `infra/foundation/dashboards/`, loaded by Terraform with the project of the
environment filled in. **Cluster and runners** (`cluster.json`) shows:

- the nodes by pool, so the runner pool going from 0 up and back to 0 is visible, and the containers
  per namespace (the `arc-runners` line is the runners);
- CPU and memory, per node and per namespace, and the container restarts;
- the runner activity from the controller's metrics: jobs assigned and running (the difference is the
  jobs waiting) and runners registered, busy and wanted.

**Functions and gateway** (`serverless.json`) shows, one line per function (`discord-proxy`,
`web-draw-proxy`, `auth-callback`, `draw-worker`, `snapshot-notifier`, `hello`), the requests per second,
the share of 5xx, the latency (p50 and p95) and the instances (0 when idle, scaling out under load), and the
requests per second of the API gateway. Queue depth and dead letters are on the Cloud Monitoring dashboard
of the serverless stack (`infra/serverless/dashboards.tf`), with an instance count per function too.

The queries were checked against the Managed Prometheus API of dev, except the runner activity ones
(`gha_*`), which exist once the metrics of the controller are on. Dev had no traffic on `hello` and the
gateway yet, so those panels are accepted by the API but empty until a request goes through. To change a dashboard, edit it in
Grafana, export its JSON and replace the file; a change made only in Grafana is lost at the next deploy.

### Clean Teardown

The cluster and its node pools are declared without `prevent_destroy` or `deletion_protection`. Running `terraform destroy` on `infra/foundation` removes the runner node pool, system node pool, GKE cluster, subnets, and Cloud NAT cleanly in dependency order without leaving orphan cloud resources.

## Run it

Prerequisites: the tools of [development.md](development.md) (Terraform 1.9 comes from mise), and a
Google login that can read the project and the state bucket.

```bash
gcloud auth login
gcloud auth application-default login
```

Then, from the repository root, for one stack and one environment (`foundation` and `dev` here):

```bash
terraform -chdir=infra/foundation init -reconfigure -backend-config=backends/dev.hcl
terraform -chdir=infra/foundation plan -var-file=dev.tfvars
```

`-reconfigure` makes the switch to another environment or stack safe: run the same two commands
with `prd`, or with `infra/access`, to plan those. Use the Terraform version pinned by mise: a state written by a newer Terraform cannot
be read by an older one, and `required_version` in `providers.tf` refuses any other minor version.

Checks that must pass before a pull request, for each stack you changed:

```bash
terraform -chdir=infra/foundation fmt -check
terraform -chdir=infra/foundation validate
```

## GitHub Actions authentication

The `access` stack lets the pipelines act on a project without any key stored in GitHub, using
Workload Identity Federation ([ADR-0011](adr/0011-workload-identity-in-the-access-stack.md)). In
each project it creates:

- a workload identity pool `github` and a provider `github-actions` that trusts GitHub's OIDC
  tokens, and refuses every token that does not come from the repository named in
  `github_repository`;
- the service account `github-plan`, read-only, which any workflow of the repository may
  impersonate. Plans use it, including on pull requests. Its project roles are Viewer, Security
  Reviewer, Service Usage Consumer, API Keys Viewer (refreshing the gateway's API key reads its
  value), and the custom role `helmStateReader` (read the Kubernetes secrets where Helm stores its
  releases);
- the service account `github-apply`, which creates and changes resources using least-privilege
  predefined roles instead of Editor, and which only a job that runs in the GitHub environment of
  the same name as the Terraform environment (`dev` or `prd`) may impersonate. The list is
  `apply_project_roles` in `infra/access/main.tf`: Compute Network Admin, Kubernetes Engine
  Admin, Service Usage Admin, Service Account Admin, Service Account User, Project IAM Admin,
  Secret Manager Admin, Cloud Run Admin, Cloud Functions Admin, API Gateway Admin, Service
  Management Admin (#188, enables the gateway's managed service), API Keys Admin, Storage Admin,
  Monitoring Admin, Logging Admin, and for the serverless stack Pub/Sub Admin, Datastore Owner,
  Firebase Rules Admin, Firebase Admin, Identity Platform Admin and Artifact Registry Admin. It
  has no project-wide Service Account Token Creator: the serverless stack grants that role only on
  the service accounts that need it;
- the write access of both accounts to the state bucket, because Terraform locks the state even
  for a plan.

The three values a workflow needs for an environment are the stack's outputs
(`workload_identity_provider`, `plan_service_account`, `apply_service_account`); they are kept as
repository variables and passed to `google-github-actions/auth` with `id-token: write` permission. The pipelines that do so are described in [ci.md](ci.md).

The first `apply` of this stack is done by hand with the Google login of a project Owner, because
the pipeline cannot authenticate before this stack exists. After that, changes to it go through a
pull request like any other, but are still applied by hand, since this stack is the identity the
pipeline runs with.

`state_bucket` in `<env>.tfvars` repeats the bucket of `backends/<env>.hcl`, as Terraform cannot
read its own backend configuration: change both together.

## Human access

Human access to the GCP projects is managed as code in `infra/access/members.tf`. Keeping these permissions in the `access` stack guarantees that running `terraform destroy` on `infra/foundation` removes the networking infrastructure without ever locking team members or the instructor out:

- **Instructor**: `jeremie@jjaouen.com` is granted `roles/editor` on both `dev` and `prd` (`instructor_email` variable).
  The instructor's *Billing Account Viewer* role on the billing account of `billing_account` is
  also managed as code (`instructor_billing_viewer_account`). The binding on the previous billing
  account is only forgotten by Terraform (a `removed` block in `members.tf`), not deleted: a billing
  admin removes it by hand.
- **Team members**: `aurelienbara13@gmail.com`, `nicolaslouis320@gmail.com`, and `quaduval@gmail.com` are granted `roles/owner` on both projects (`team_members` variable).
  The prd project belongs to the organization `quaduval-org`, which refuses `roles/owner` for an
  account outside the organization until that account accepts an invitation
  (`ORG_MUST_INVITE_EXTERNAL_OWNERS`). For a new team member in prd, send the invitation from
  *IAM > Grant access* first, then apply the access stack.

## Create a state bucket

Done once per environment, by a member who is Owner of that environment's project, before the
first `terraform init`. Terraform cannot create the bucket that holds its own state. The bucket is
private, uniform-access, in the common region, and versioned so that an overwritten or deleted
state can be recovered:

```bash
gcloud storage buckets create gs://state_bucket_dev \
  --project=teampasx-cloudnative-dev --location=europe-west1 \
  --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://state_bucket_dev --versioning
```

Use `prd` and `teampasx-cloudnative-prd` for the other environment. Then put the bucket name in
`infra/<stack>/backends/<env>.hcl` of each stack and run `terraform init` as described above. Anyone who is
Editor or Owner of the project can read and write the state through the bucket's default
project-level roles; there is no bucket-specific access list. Bringing the buckets under Terraform
control is planned for the section 1 issues.

## Budget alerts

To prevent accidental credit burns from autoscaling or resource misconfigurations, each project has
a monthly budget with alerts. The budgets are defined in `infra/access/budget.tf` and managed as part
of the `access` stack (which is never destroyed). The billing account and monthly amount of each
environment are `billing_account` and `budget_amount` in `infra/access/<env>.tfvars`, the single
source for those values. Both `dev` and `prd` share the same billing account (`015B95-C1627B-339E15`).

| Threshold | Basis |
|---|---|
| 50 % | actual spend |
| 90 % | actual spend |
| 100 % | actual spend |
| 100 % | forecasted spend |

The budgets exclude credits (`credit_types_treatment = "EXCLUDE_ALL_CREDITS"`): while the free-trial
credits pay the bill, the net spend stays at 0 €, so a budget that counted them would never alert.
The thresholds follow the real usage instead (dev used 29 € in November 2026).

**Do not create a budget by hand** (`gcloud billing budgets create`): the budget is in the Terraform
state, and a second one would send every alert twice. To change an amount, change `budget_amount`
in the `tfvars` through a pull request. Changing or importing a budget requires the
*Billing Account Administrator* (`roles/billing.admin`) or *Billing Account Costs Manager*
(`roles/billing.costsManager`) role on the billing account of the project, which belongs to another
team member. Alert emails go to the billing account's administrators and users; every team member
is one of them, so every member receives the alerts.

Standard GCP budgets are notification-only and do not stop resources automatically. When an alert
fires, the team must inspect and downscale running workloads.

## Changing it

- A new variable gets a `description`, a `type`, and a value in both `<env>.tfvars`. Mark a
  variable `sensitive` only if it is a secret: a sensitive value is hidden from the plan that
  reviewers read.
- `.terraform.lock.hcl` is committed and covers `linux_amd64`, `darwin_arm64` and `darwin_amd64`.
  After changing a provider constraint, run `terraform providers lock` for those three platforms
  and commit the result.
- A new stack goes in its own folder under `infra/`, with its own `backends/` and `<env>.tfvars`
  and the prefix of its name.
