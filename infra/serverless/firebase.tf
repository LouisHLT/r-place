# Firebase in the GCP project (ADR-0009): Authentication for the web users, and the web app whose
# public configuration the frontend is built with. The frontend is served by Cloud Run, not Firebase
# Hosting, and browsers do not read Firestore (ADR-0024, cloud_run_services.tf).
#
# Sign-in flow: Discord OAuth2 -> auth-callback mints a custom token for discord:<id> -> the browser
# signs in with it -> its Firebase ID token is verified by API Gateway (/draw) and by the realtime service.
# Firebase Auth has no sign-in provider enabled here: only auth-callback can create a session.

resource "google_firebase_project" "this" {
  provider = google-beta
  project  = var.project_id

  depends_on = [google_project_service.serverless]
}

# Initialises Firebase Authentication (Identity Platform) so that custom tokens can be exchanged.
# Cannot be deleted by the API: a destroy only forgets it, and it costs nothing without users.
resource "google_identity_platform_config" "this" {
  project = var.project_id

  authorized_domains = distinct([
    "localhost",
    "${var.project_id}.firebaseapp.com",
    trimprefix(local.frontend_origin, "https://"),
  ])

  depends_on = [google_firebase_project.this]
}

resource "google_firebase_web_app" "canvas" {
  provider        = google-beta
  project         = var.project_id
  display_name    = "Pixel canvas"
  deletion_policy = "DELETE"

  depends_on = [google_firebase_project.this]
}

data "google_firebase_web_app_config" "canvas" {
  provider   = google-beta
  project    = var.project_id
  web_app_id = google_firebase_web_app.canvas.app_id
}

# The default Firebase Hosting site served the frontend until ADR-0024. A default site cannot be
# deleted: Terraform only forgets it. Nothing is deployed to it any more.
removed {
  from = google_firebase_hosting_site.default

  lifecycle {
    destroy = false
  }
}
