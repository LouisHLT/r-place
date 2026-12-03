/**
 * Application Observability Dashboard (Issue #86)
 *
 * Displays end-to-end metrics for the serverless collaborative canvas pipeline:
 * - Invocations (Requests/sec per function)
 * - Error rate (5xx per function)
 * - Execution latency (p95 ms)
 * - Pub/Sub queue depth (undelivered messages)
 * - Pub/Sub oldest unacked message age (seconds)
 * - Dead-letter queues (DLQ): messages waiting in both inspection subscriptions
 * - Instances per function (serverless scaling, C08 §8)
 */

resource "google_monitoring_dashboard" "serverless_app" {
  project = var.project_id
  dashboard_json = jsonencode({
    displayName = "Canvas Serverless Application Dashboard (${var.project_id})"
    gridLayout = {
      columns = "2" # a string, as the API returns it: a number shows a change on every plan
      widgets = [
        {
          title = "Cloud Functions Invocations (Requests / sec)"
          xyChart = {
            dataSets = [
              {
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "metric.type=\"run.googleapis.com/request_count\" resource.type=\"cloud_run_revision\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_RATE"
                      crossSeriesReducer = "REDUCE_SUM"
                      groupByFields      = ["resource.label.service_name"]
                    }
                  }
                }
              }
            ]
          }
        },
        {
          title = "Cloud Functions Errors (5xx)"
          xyChart = {
            dataSets = [
              {
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "metric.type=\"run.googleapis.com/request_count\" resource.type=\"cloud_run_revision\" metric.label.response_code_class=\"5xx\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_RATE"
                      crossSeriesReducer = "REDUCE_SUM"
                      groupByFields      = ["resource.label.service_name"]
                    }
                  }
                }
              }
            ]
          }
        },
        {
          title = "Cloud Functions Execution Latency (p95 ms)"
          xyChart = {
            dataSets = [
              {
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "metric.type=\"run.googleapis.com/request_latencies\" resource.type=\"cloud_run_revision\""
                    aggregation = {
                      alignmentPeriod  = "60s"
                      perSeriesAligner = "ALIGN_PERCENTILE_95"
                      groupByFields    = ["resource.label.service_name"]
                    }
                  }
                }
              }
            ]
          }
        },
        {
          title = "Pub/Sub Queue Depth (Unacknowledged Messages)"
          xyChart = {
            dataSets = [
              {
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "metric.type=\"pubsub.googleapis.com/subscription/num_undelivered_messages\" resource.type=\"pubsub_subscription\""
                    aggregation = {
                      alignmentPeriod  = "60s"
                      perSeriesAligner = "ALIGN_MEAN"
                    }
                  }
                }
              }
            ]
          }
        },
        {
          title = "Pub/Sub Oldest Unacked Message Age (seconds)"
          xyChart = {
            dataSets = [
              {
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "metric.type=\"pubsub.googleapis.com/subscription/oldest_unacked_message_age\" resource.type=\"pubsub_subscription\""
                    aggregation = {
                      alignmentPeriod  = "60s"
                      perSeriesAligner = "ALIGN_MAX"
                    }
                  }
                }
              }
            ]
          }
        },
        {
          title = "Dead-Letter Queues (messages parked for inspection)"
          xyChart = {
            dataSets = [
              {
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "metric.type=\"pubsub.googleapis.com/subscription/num_undelivered_messages\" resource.type=\"pubsub_subscription\" resource.label.subscription_id=one_of(\"${google_pubsub_subscription.dlq_inspection.name}\", \"${google_pubsub_subscription.snapshot_dlq_inspection.name}\")"
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_MAX"
                      crossSeriesReducer = "REDUCE_SUM"
                      groupByFields      = ["resource.label.subscription_id"]
                    }
                  }
                }
              }
            ]
          }
        },
        {
          # Serverless scaling (C08 §8): instances per function, idle and active, to show the functions
          # scaling out under load and back to zero, while Pub/Sub absorbs the burst (queue depth above).
          title = "Cloud Functions Instances (scaling per function)"
          xyChart = {
            dataSets = [
              {
                plotType   = "STACKED_AREA"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "metric.type=\"run.googleapis.com/container/instance_count\" resource.type=\"cloud_run_revision\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_MAX"
                      crossSeriesReducer = "REDUCE_SUM"
                      groupByFields      = ["resource.label.service_name"]
                    }
                  }
                }
              }
            ]
          }
        }
      ]
    }
  })
}
