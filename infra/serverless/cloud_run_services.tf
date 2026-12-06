# Container services on Cloud Run (ADR-0024), built from a Dockerfile and deployed by the release:
# - frontend: the static web app (app/frontend/Dockerfile, nginx), replaces Firebase Hosting;
# - realtime: the SSE stream of canvas updates (app/realtime/Dockerfile), so no browser reads Firestore.
#
# Terraform owns the services, their identity, scaling, environment and access. The image is
# released by .github/workflows/frontend-deploy.yml (`gcloud run deploy --image`), so Terraform
# ignores it after creation; a first apply starts them on Google's placeholder image.

locals {
  placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
}

# Images of the container services, deleted with the stack (same policy as `functions`).
resource "google_artifact_registry_repository" "services" {
  repository_id = "services"
  location      = var.region
  format        = "DOCKER"
  description   = "Images of the Cloud Run container services (frontend, realtime), pushed by the release."

  cleanup_policy_dry_run = false
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 3
    }
  }
  cleanup_policies {
    id     = "delete-old"
    action = "DELETE"
    condition {
      older_than = "604800s" # 7 days
    }
  }

  depends_on = [google_project_service.serverless]
}

# ---------------------------------------------------------------------------------------------
# frontend
# ---------------------------------------------------------------------------------------------

# Serves static files only: an identity with no role, so it is not the default compute account.
resource "google_service_account" "frontend" {
  account_id   = "run-frontend"
  display_name = "Cloud Run frontend: runtime"
  description  = "Runs the nginx container of the web frontend. Has no role."
}

resource "google_cloud_run_v2_service" "frontend" {
  name                = "frontend"
  location            = var.region
  description         = "Web frontend: the Vite build served by nginx (app/frontend/Dockerfile)."
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account                  = google_service_account.frontend.email
    max_instance_request_concurrency = 250

    scaling {
      min_instance_count = 0
      max_instance_count = var.frontend_max_instances
    }

    containers {
      image = local.placeholder_image
      ports {
        container_port = 8080
      }
      resources {
        limits   = { cpu = "1", memory = "512Mi" }
        cpu_idle = true
      }
      startup_probe {
        http_get {
          path = "/health"
        }
      }
    }
  }

  lifecycle {
    # Released by the frontend-deploy workflow.
    ignore_changes = [template[0].containers[0].image, client, client_version]
  }

  depends_on = [google_project_service.serverless]
}

# A public website: anyone may load it. The data stays behind the gateway and the realtime service.
resource "google_cloud_run_v2_service_iam_member" "frontend_public" {
  name     = google_cloud_run_v2_service.frontend.name
  location = google_cloud_run_v2_service.frontend.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# ---------------------------------------------------------------------------------------------
# realtime
# ---------------------------------------------------------------------------------------------

resource "google_service_account" "realtime" {
  account_id   = "run-realtime"
  display_name = "Cloud Run realtime: runtime"
  description  = "Runs the realtime stream service. Reads Firestore, writes logs, nothing else."
}

resource "google_project_iam_member" "realtime" {
  for_each = toset([
    "roles/datastore.viewer",  # read chunks, config/system and ratelimits (no write)
    "roles/logging.logWriter", # structured logs
  ])

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.realtime.email}"
}

resource "google_cloud_run_v2_service" "realtime" {
  name                = "realtime"
  location            = var.region
  description         = "Pushes canvas updates to browsers over Server-Sent Events (app/realtime/Dockerfile)."
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account = google_service_account.realtime.email
    # A stream is one long request: the browser opens a new one when it ends (max 60 min on Cloud Run).
    timeout = "3600s"
    # Streams are mostly idle: one instance holds many of them.
    max_instance_request_concurrency = 1000

    scaling {
      min_instance_count = 0
      max_instance_count = var.realtime_max_instances
    }

    containers {
      image = local.placeholder_image
      ports {
        container_port = 8080
      }
      resources {
        limits = { cpu = "1", memory = "512Mi" }
      }
      env {
        name  = "GOOGLE_CLOUD_PROJECT"
        value = var.project_id
      }
      env {
        name  = "FRONTEND_ORIGIN"
        value = local.frontend_origin
      }
    }
  }

  lifecycle {
    # Released by the frontend-deploy workflow.
    ignore_changes = [template[0].containers[0].image, client, client_version]
  }

  depends_on = [google_project_service.serverless, google_project_iam_member.realtime]
}

# Reachable from the internet like the gateway: the service itself verifies the Firebase ID token of
# each stream (app/realtime/src/auth.ts). API Gateway is not used here: it does not stream responses.
resource "google_cloud_run_v2_service_iam_member" "realtime_public" {
  name     = google_cloud_run_v2_service.realtime.name
  location = google_cloud_run_v2_service.realtime.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
