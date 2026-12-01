locals {
  principal_prefix = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}"

  required_apis = [
    "cloudresourcemanager.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
    "cloudbilling.googleapis.com",
    "secretmanager.googleapis.com",
  ]

  # Reads everything and the IAM policies, so that terraform plan can refresh the state.
  plan_project_roles = [
    "roles/viewer",
    "roles/iam.securityReviewer",
    "roles/serviceusage.serviceUsageConsumer",
    # The serverless stack has an API key: refreshing it reads its value.
    "roles/serviceusage.apiKeysViewer",
    # The serverless stack deploys the Firestore rules: Viewer cannot read a rules release.
    "roles/firebaserules.viewer",
  ]

  # Scoped administrative roles following least-privilege principles, replacing the broad roles/editor:
  apply_project_roles = [
    # Network infrastructure (VPC, subnets, secondary ranges, Cloud Router, Cloud NAT)
    "roles/compute.networkAdmin",
    # GKE clusters, node pools and Kubernetes engine operations
    "roles/container.admin",
    # Service enablement for declarative google_project_service resources
    "roles/serviceusage.serviceUsageAdmin",
    # Service accounts management for workloads and runners
    "roles/iam.serviceAccountAdmin",
    "roles/iam.serviceAccountUser",
    # IAM policy bindings on project and resources
    "roles/resourcemanager.projectIamAdmin",
    # Secret Manager management (runner tokens, secrets, IAM policies)
    "roles/secretmanager.admin",
    # Cloud Run and serverless function administration
    "roles/run.admin",
    "roles/cloudfunctions.admin",
    # API Gateway and the API key the gateway checks (serverless stack)
    "roles/apigateway.admin",
    "roles/servicemanagement.admin", # enable the API Gateway managed service (*.apigateway.*.cloud.goog)
    "roles/serviceusage.apiKeysAdmin",
    # Storage bucket management
    "roles/storage.admin",
    # Cloud Monitoring dashboards, metric descriptors, alert policies
    "roles/monitoring.admin",
    # Cloud Logging log sinks and configurations
    "roles/logging.admin",
    # Serverless stack (infra/serverless): without these the release fails once Editor is gone
    "roles/pubsub.admin",           # topics, subscriptions, dead-letter grants
    "roles/datastore.owner",        # Firestore database
    "roles/firebaserules.admin",    # Firestore security rules
    "roles/firebase.admin",         # Firebase project and web app
    "roles/identityplatform.admin", # Firebase Authentication configuration
    "roles/artifactregistry.admin", # images repository of the functions, deleted with the stack (#171)
  ]
}

resource "google_project_service" "required" {
  for_each = toset(local.required_apis)

  service            = each.value
  disable_on_destroy = false
}

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  description               = "Short-lived credentials for the pipelines of ${var.github_repository}."

  depends_on = [google_project_service.required]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-actions"
  display_name                       = "GitHub Actions OIDC"

  attribute_mapping = {
    "google.subject"        = "assertion.sub"
    "attribute.repository"  = "assertion.repository"
    "attribute.environment" = "assertion.environment"
  }

  # Tokens issued for any other repository are refused before any service account is considered.
  attribute_condition = "assertion.repository == \"${var.github_repository}\""

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "plan" {
  account_id   = "github-plan"
  display_name = "GitHub Actions: terraform plan"
  description  = "Read-only identity for plans. Any workflow of the repository may use it."

  depends_on = [google_project_service.required]
}

resource "google_service_account" "apply" {
  account_id   = "github-apply"
  display_name = "GitHub Actions: terraform apply and destroy"
  description  = "Identity that changes resources. Only jobs of the ${var.environment} GitHub environment may use it."

  depends_on = [google_project_service.required]
}

resource "google_project_iam_member" "plan" {
  for_each = toset(local.plan_project_roles)

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.plan.email}"
}

# Helm keeps the record of each release in a Kubernetes secret of its namespace, so refreshing a
# helm_release in a plan lists and reads secrets. Viewer excludes them; this role adds only that.
resource "google_project_iam_custom_role" "helm_state_reader" {
  project     = var.project_id
  role_id     = "helmStateReader"
  title       = "Helm state reader"
  description = "Read the Kubernetes secrets where Helm stores its releases, for terraform plan."
  permissions = ["container.secrets.get", "container.secrets.list"]
}

resource "google_project_iam_member" "plan_helm_state" {
  project = var.project_id
  role    = google_project_iam_custom_role.helm_state_reader.id
  member  = "serviceAccount:${google_service_account.plan.email}"
}

resource "google_project_iam_member" "apply" {
  for_each = toset(local.apply_project_roles)

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.apply.email}"
}

# Terraform writes a lock object even for a plan, so both identities need to write in the state bucket.
resource "google_storage_bucket_iam_member" "plan_state" {
  bucket = var.state_bucket
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.plan.email}"
}

resource "google_storage_bucket_iam_member" "apply_state" {
  bucket = var.state_bucket
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.apply.email}"
}

resource "google_service_account_iam_member" "plan_from_repository" {
  service_account_id = google_service_account.plan.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.principal_prefix}/attribute.repository/${var.github_repository}"
}

resource "google_service_account_iam_member" "apply_from_environment" {
  service_account_id = google_service_account.apply.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "${local.principal_prefix}/attribute.environment/${var.environment}"
}
