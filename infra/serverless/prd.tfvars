project_id = "teampasx-cloudnative-prd"
region     = "europe-west1"

# Alert recipients, same as infra/foundation.
alert_emails = [
  "aurelienbara13@gmail.com",
  "nicolaslouis320@gmail.com",
  "quaduval@gmail.com",
]

# Discord application (public ID). Secret values are in Secret Manager (docs/serverless.md).
discord_client_id = "1563124060290949170"

# Discord IDs of the admins (/admin, /snapshot).
admin_user_ids = [
  "322819052403818517",
  "967701064314941451",
  "381061076243972097",
]

# The only channel where the bot answers.
discord_allowed_channel_ids = ["1576602648852045955"]
