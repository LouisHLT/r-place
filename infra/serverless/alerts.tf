/**
 * Serverless Alert Policies & Notification Channels (Issue #87)
 *
 * Implements real-time alerting for critical application problems:
 * 1. Cloud Functions 5xx responses above 0.05 per second for 60s, per function
 * 2. Pub/Sub Dead-Letter Queue (DLQ) Active Messages (>0)
 * 3. Pub/Sub Message Backlog Age (>60s oldest unacknowledged message)
 */

# One email channel per team member (same list as the foundation stack): every alert reaches all of them.
resource "google_monitoring_notification_channel" "email" {
  for_each     = toset(var.alert_emails)
  project      = var.project_id
  display_name = "Alert email ${each.value}"
  type         = "email"

  labels = {
    email_address = each.value
  }

  depends_on = [google_project_service.serverless]
}

resource "google_monitoring_alert_policy" "cloud_functions_error_rate" {
  project      = var.project_id
  display_name = "Cloud Functions High Error Rate (5xx > 0.05/s)"
  combiner     = "OR"

  conditions {
    display_name = "5xx HTTP Error Rate on Serverless Functions"
    condition_threshold {
      filter          = "metric.type=\"run.googleapis.com/request_count\" resource.type=\"cloud_run_revision\" metric.label.response_code_class=\"5xx\""
      duration        = "60s"
      comparison      = "COMPARISON_GT"
      threshold_value = 0.05

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_RATE"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["resource.label.service_name"]
      }
    }
  }

  notification_channels = [for channel in google_monitoring_notification_channel.email : channel.id]

  documentation {
    content   = "A Cloud Function returned more than 0.05 5xx responses per second for 60s. Inspect logs filtered by `severity>=ERROR` or correlation ID in Cloud Logging."
    mime_type = "text/markdown"
  }
}

resource "google_monitoring_alert_policy" "pubsub_dlq_messages" {
  project      = var.project_id
  display_name = "Pub/Sub Dead-Letter Queue Active Messages"
  combiner     = "OR"

  conditions {
    display_name = "Unacknowledged messages on Dead-Letter Subscription"
    condition_threshold {
      filter          = "metric.type=\"pubsub.googleapis.com/topic/send_request_count\" resource.type=\"pubsub_topic\" resource.label.topic_id=one_of(\"pixel-draw-events-dlq\", \"snapshot-ready-dlq\")"
      duration        = "0s"
      comparison      = "COMPARISON_GT"
      threshold_value = 0

      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_RATE"
      }
    }
  }

  notification_channels = [for channel in google_monitoring_notification_channel.email : channel.id]

  documentation {
    content   = "One or more poison pill messages were routed to a Dead-Letter Queue (`pixel-draw-events-dlq` or `snapshot-ready-dlq`) after exhausting delivery retries."
    mime_type = "text/markdown"
  }
}

resource "google_monitoring_alert_policy" "pubsub_message_age" {
  project      = var.project_id
  display_name = "Pub/Sub Draw Queue Backlog (Age > 60s)"
  combiner     = "OR"

  conditions {
    display_name = "Oldest unacknowledged message age > 60s"
    condition_threshold {
      filter          = "metric.type=\"pubsub.googleapis.com/subscription/oldest_unacked_message_age\" resource.type=\"pubsub_subscription\" resource.label.subscription_id=\"draw-worker-sub\""
      duration        = "60s"
      comparison      = "COMPARISON_GT"
      threshold_value = 60

      aggregations {
        alignment_period   = "60s"
        per_series_aligner = "ALIGN_MAX"
      }
    }
  }

  notification_channels = [for channel in google_monitoring_notification_channel.email : channel.id]

  documentation {
    content   = "The draw worker subscription `draw-worker-sub` has messages older than 60 seconds, indicating worker backpressure or worker scaling limits."
    mime_type = "text/markdown"
  }
}
