# CI/CD for the infrastructure

How the Terraform code is checked, released and destroyed by GitHub Actions: which workflow does
what, with which identity, which variables it needs, how to run it, and how to rebuild it
elsewhere. Read by anyone who changes `infra/` or starts a release.

The choices are in [ADR-0012](adr/0012-terraform-pipelines.md); the identities are in
[ADR-0011](adr/0011-workload-identity-in-the-access-stack.md) and
[infra.md](infra.md#github-actions-authentication).

## The workflows

| Workflow | Starts when | Identity | What it does |
|---|---|---|---|
| `terraform-ci` | a pull request changes `infra/**`, `app/functions/**`, `.tflint.hcl`, the `terraform-init` action or this workflow | `github-plan`, read-only, **no** GitHub environment | For each stack (`foundation`, `access`, `serverless`): `fmt -check`, `validate`, `tflint`; then `plan` in dev and in prd |
| `terraform-deploy` | a tag `vMAJOR.MINOR.PATCH` is pushed | `github-apply` | Checks the tag is on `main`, applies `foundation` then `serverless` and deploys the frontend to **dev**, then, after a reviewer approves, does the same in **prd** |
| `terraform-destroy` | started by hand (*Run workflow*) | `github-apply` | Destroys `serverless` then `foundation` of one environment, after a confirmation |
| `terraform-run` | called by the two above | `github-apply` | Plans, then applies the saved plan, for the stack it is given. Not started by hand |
| `frontend-deploy` | called by `terraform-deploy` | `github-plan` to read the outputs, `github-apply` to deploy | Reads `frontend_build_env` and `container_deploy` from the serverless state, builds the `frontend` and `realtime` images from their Dockerfile, pushes them to Artifact Registry `services` and runs `gcloud run deploy --image`. Not started by hand ([frontend.md](frontend.md#9-build-and-deployment-issue-168-adr-0024)) |
| `containers-ci` | a pull request touching `app/realtime/**` or the frontend Dockerfile | none (no cloud access) | Tests `app/realtime` and builds both Dockerfiles; pushes nothing |
| `frontend-ci` | a pull request changes `app/frontend/**` or a frontend workflow | none (no cloud access) | `npm ci`, `npm test`, `npm run build` |
| `functions-ci` | a pull request changes `app/functions/**` or this workflow | none (no cloud access) | `npm ci`, `npm run build` (strict TypeScript) and the tests if the function has any, for each function |
| `auth-check` | a pull request changes `infra/access/**` or this workflow, or by hand | both | Proves the keyless authentication behaves as designed (see below) |
| `secret-scan` | a pull request, or a push to `main` | none (no cloud access) | gitleaks on the whole history, same version as `mise.lock` ([ADR-0015](adr/0015-secrets-in-secret-manager.md)). Its `gitleaks` job is the required check of the `main` ruleset |
| `register-discord-commands` | a pull request changes `scripts/register-discord-commands.*` or this workflow, or by hand | none (Discord repository secrets) | Unit tests and a dry run; registers the slash commands when started by hand ([serverless.md](serverless.md#discord-slash-commands-registration-issue-49)) |
| `runner-load-test` | started by hand | none (no cloud access) | Starts a burst of jobs on `arc-dev` or `arc-prd` to show the runner pool scaling (issue #75) |

One composite action, `.github/actions/terraform-init`, installs Terraform, authenticates and runs
`terraform init` for one stack and one environment, so the Terraform workflows cannot drift apart.

## Identities and variables

No key is stored in GitHub: each job exchanges a short-lived GitHub token for Google credentials
(Workload Identity Federation). The jobs read six **repository variables**, which are not secrets:

| Variable | Content |
|---|---|
| `GCP_WIF_PROVIDER_DEV`, `GCP_WIF_PROVIDER_PRD` | Full name of the workload identity provider of the project |
| `GCP_PLAN_SA_DEV`, `GCP_PLAN_SA_PRD` | Email of the read-only `github-plan` account |
| `GCP_APPLY_SA_DEV`, `GCP_APPLY_SA_PRD` | Email of the `github-apply` account |

They are repository variables, not environment variables, because the plan job runs **without** a
GitHub environment and a job can only read the variables of its own environment. The values are the
outputs of the access stack, so that is where to get them:

```bash
terraform -chdir=infra/access init -reconfigure -backend-config=backends/dev.hcl
terraform -chdir=infra/access output     # workload_identity_provider, plan_service_account, apply_service_account
```

Run it again with `backends/prd.hcl` for prd, and set each value without a space before or after:

```bash
gh variable set GCP_WIF_PROVIDER_DEV --body "<workload_identity_provider of dev>"
gh variable set GCP_PLAN_SA_DEV --body "<plan_service_account of dev>"
gh variable set GCP_APPLY_SA_DEV --body "<apply_service_account of dev>"
```

If a value is wrong, the authentication step fails with a message from `google-github-actions/auth`
or from Google (see *When something fails*).

## A pull request on the infrastructure

1. Open the pull request. `terraform-ci` runs by itself.
2. `static` must pass for each of the three stacks: formatting, validation and tflint.
3. `plan` runs for each stack in each environment. Open the run, then **Summary**: the text of each
   plan is there. Read it: it is what a release would change. A plan that wants to *destroy* or
   *replace* something is the thing to question in the review. Known open item: `plan (serverless,
   dev)` fails with a 403 because `github-plan` lacks `roles/firebaserules.viewer`.
4. The plan does not lock the state, so two pull requests can plan together. It can show a change
   that another merged pull request already made; re-run it after merging `main`.

To get the same result before pushing:

```bash
terraform -chdir=infra/foundation fmt -check
terraform -chdir=infra/foundation init -backend=false && terraform -chdir=infra/foundation validate
tflint --chdir=infra/foundation --config="$PWD/.tflint.hcl"
terraform -chdir=infra/foundation init -reconfigure -backend-config=backends/dev.hcl
terraform -chdir=infra/foundation plan -var-file=dev.tfvars
```

## Releasing

A release applies what is on `main` to dev, then to prd. From an up-to-date `main`:

```bash
git checkout main && git pull
git tag -s v0.1.0 -m "v0.1.0"
git push origin v0.1.0
```

`terraform-deploy` then runs, one release at a time and never cancelled halfway:

1. `check-tag` refuses a tag whose commit is not on `main`.
2. `foundation-dev`, then `serverless-dev`, each plan and apply **that saved plan** to dev. The jobs
   are in the GitHub environment `dev`, which is what allows them to use the `github-apply` account
   of dev.
3. `frontend-dev` builds the `frontend` image with the outputs of the serverless stack just applied,
   and the `realtime` image, and deploys both on Cloud Run in dev (`terraform output frontend_url`).
4. The prd jobs start only if all of dev succeeded, frontend included, and do the same in the
   environment `prd`: `foundation-prd`, `serverless-prd`, then `frontend-prd`. The environment `prd`
   requires a reviewer, so they wait until a team member approves them in *Review deployments*.

Every job that declares `environment:` creates a GitHub *deployment* for that environment, so one
release shows several deployments of `dev` and of `prd`.

Version numbers follow semantic versioning; a tag is never moved. To repeat a release that failed
halfway, use **Re-run failed jobs** on the run: it replays the same tag. To release a fix, merge it
and push the next tag.

The pipeline applies `foundation` and `serverless`, and deploys the frontend. The `access` stack is the identity the pipeline
runs with, so a pipeline that changed it could lock itself out: it is planned on every pull
request, and applied **by hand** by a project Owner after the pull request is approved
([infra.md](infra.md#github-actions-authentication)).

## Destroying

From the *Actions* tab, workflow `terraform-destroy`, *Run workflow* on `main`, or:

```bash
gh workflow run terraform-destroy.yml --ref main -f environment=dev -f confirm=dev
```

The environment is a choice between `dev` and `prd`, and `confirm` must repeat it exactly. The
workflow refuses to run from another branch. It plans the destruction, shows it in the summary, and
destroys `serverless`, then `foundation`. For prd, each job also waits for a reviewer's approval. The `access` stack, the state buckets and the projects
stay, so the pipeline can rebuild: push a new release tag (or use *Re-run all jobs* on the last
successful release) to recreate both. After a destroy nothing of them remains, so nothing of
them is billed.

Tested on prd on 2026-11-06 (run 42195805274, foundation only at that time) and rebuilt by the tag
`v0.2.2`. Not run on dev, by decision of the team.

## Proving the authentication

`auth-check` runs four checks, on every change to `infra/access` and on demand:

| Job | Expected |
|---|---|
| plan account, no environment, dev and prd | works |
| apply account, in its own environment, dev and prd | works |
| apply account, **no** environment, dev and prd | **refused** |
| prd apply account, from a job of the `dev` environment | **refused** |

The last two pass when the credentials are refused: they show that the apply account cannot be
reached by a pull request branch, nor across environments. The refusal comes when the credentials
are first **used**, as `Permission 'iam.serviceAccounts.getAccessToken' denied` (403): the
authentication action only prepares a credentials file and does not call Google, so a check that
looked at that step alone would pass whatever the rules are.

## Where the jobs run

The checks (`terraform-ci`, `frontend-ci`, `functions-ci`, `secret-scan`) run on the label held by the repository
variable `RUNNER_LABEL`, and on GitHub's `ubuntu-latest` when it is not set. The runners in the
clusters are `arc-dev` and `arc-prd` ([infra.md](infra.md#2-runner-node-pool-runner-pool)). Changing
it needs no commit:

```bash
gh variable set RUNNER_LABEL --body arc-dev   # the checks use the dev runners
gh variable delete RUNNER_LABEL               # back to GitHub's runners
```

A run reads the variable when it starts, so a run already queued keeps its label.

`terraform-deploy`, `terraform-destroy`, `terraform-run`, `frontend-deploy` and `auth-check` never
follow it: they stay on `ubuntu-latest`. The destroy deletes the cluster that would be running it, and a deploy must work
when the cluster is missing or broken.

What to know before setting it:

- At most two runners per cluster, on Spot nodes: a pull request's jobs queue behind each other,
  and a preempted node fails the job it runs (re-run it).
- If no runner exists (cluster destroyed, controller down), a job waits until it times out. Delete
  the variable.
- The runner image is bare: a step that needs a tool the image lacks fails. Fix the step or the
  image, or delete the variable.

## Repository protections

The repository is public, in an organization on the free plan
([ADR-0022](adr/0022-public-repository.md)), so environment reviewers and rulesets are available:

- the ruleset `protect-main` on `main` requires a pull request with one approving review, signed
  commits and the `gitleaks` check, and forbids force pushes and deletion;
- the environment `prd` requires one of the three team members to approve each deployment; `dev`
  has no protection rule;
- a release needs a tag on a commit of `main`, and prd waits for dev;
- a destroy needs a typed confirmation and runs from `main` only;
- the apply accounts are tied to the environment of the same name, so a job outside an environment
  cannot use them (proved by `auth-check`).

The environments have no branch restriction: anyone who can push a tag or start a workflow can
deploy to dev, and prd still needs a reviewer.

## When something fails

| Message or sign | Meaning | Fix |
|---|---|---|
| `must specify exactly one of "workload_identity_provider" or "credentials_json"` | A variable is empty | Set the repository variable (see above) |
| `Unable to acquire impersonated credentials` or a `403` on `iam.serviceAccounts.getAccessToken`, at the first command that uses the credentials | The provider and the account are not of the same project, or the job's environment is not the one the account accepts | Compare the three values with `terraform output` of the access stack for that environment |
| The authentication works but `plan` says `403` on the state bucket | The account lacks access to the state bucket | The access stack grants it; check that it has been applied in that project |
| `Error acquiring the state lock` | Another apply is running, or one was killed | Wait; if nobody is running, `terraform force-unlock <id>` after asking the team |
| `tflint` reports a rule | A real finding | Fix it, or discuss disabling the rule in `.tflint.hcl` in the pull request |
| `check-tag` fails | The tag is not on `main` | Delete the tag, merge the change to `main`, tag again |
| `frontend_build_env has no VITE_FIREBASE_PROJECT_ID` in `frontend-*` | The serverless state has no such output yet | Check that the `serverless-*` job of the same release applied, then re-run the failed job |
| `docker push` or `gcloud run deploy` says `403` | The apply account lacks `roles/artifactregistry.admin`, `roles/run.admin` or `roles/iam.serviceAccountUser` | The access stack grants them (`apply_project_roles`); check it has been applied |
| `gcloud run deploy` says the service does not exist | The serverless stack was not applied since ADR-0024 | Apply `serverless` first: it creates the `frontend` and `realtime` services |

## Rebuilding this elsewhere

For another repository or other projects: create the projects and the state buckets
([infra.md](infra.md#create-a-state-bucket)); put the real values in `infra/*/<env>.tfvars` and
`backends/<env>.hcl`; apply `infra/access` by hand in each project; create the GitHub environments
`dev` and `prd` (with required reviewers on `prd`); set the six repository variables from the access outputs; open a pull request to
see `terraform-ci` plan, run `auth-check`, then push a first tag.
