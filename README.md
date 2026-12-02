# Cloud Native: DevOps, IaC & Serverless

Epitech module project, built by the team `teampasx` on Google Cloud (GCP): a Terraform + Helm
foundation (network, IAM, GKE with self-hosted GitHub Actions runners) and a serverless,
event-driven pixel canvas driven by a Discord bot and a real-time web frontend, in two
environments, `dev` and `prd`.

Status: the three Terraform stacks (`infra/foundation`, `infra/access`, `infra/serverless`), the
functions (`app/functions`) and the frontend (`app/frontend`) are in place. A signed tag on `main`
releases them to dev, then to prd after approval ([docs/ci.md](docs/ci.md)). Open work is tracked
in the GitHub issues.

## Get started

You need Linux, macOS or WSL2, Git, and a Google account that has access to the two GCP projects
(ask the repository owner).

**1. Clone the repository and enter it.**

```bash
git clone git@github.com:R-PalaceOnDanse/Cloud-Native-DevOps.git
cd Cloud-Native-DevOps
```

**2. Install mise**, the tool that installs the exact versions of Terraform, gcloud, kubectl, Helm,
Node, tflint and gitleaks used by the team ([why](docs/adr/0001-mise-for-local-tooling.md)), then
activate it in your shell (use `zsh` instead of `bash` if that is your shell):

```bash
curl https://mise.run | sh
echo 'eval "$(~/.local/bin/mise activate bash)"' >> ~/.bashrc
```

Open a new terminal. Do not install Terraform with `apt` or `snap`: you would get another version.

**3. Install the tools.**

```bash
mise run setup
terraform version     # must print Terraform v1.9.x
```

**4. Log in to Google Cloud**, once.

```bash
gcloud auth login
gcloud auth application-default login
```

**5. Check that everything works** by planning the dev network. Nothing is created.

```bash
terraform -chdir=infra/foundation init -reconfigure -backend-config=backends/dev.hcl
terraform -chdir=infra/foundation plan -var-file=dev.tfvars
```

Replace `dev` with `prd` for the other environment. The details, the rules about regions and
state, and how to change the code are in [docs/infra.md](docs/infra.md). The environments and their
GCP projects are detailed in [docs/environments.md](docs/environments.md).

**6. Run the application tests** (Node 22, installed by mise), after `npm ci` in `app/common`,
`app/frontend` and each function under `app/functions`:

```bash
npm test
```

The other checks run in CI on each pull request ([docs/ci.md](docs/ci.md)).

## Work on the project

1. Pick an issue and create a branch from `main`. Never commit to `main`.
2. Commit with a [Conventional Commit](https://www.conventionalcommits.org/) message
   (`feat: …`, `fix: …`, `docs: …`), signed with your GPG or SSH key
   ([docs/development.md](docs/development.md#commit-and-tag-signing)). `main` refuses unsigned
   commits.
3. Update the documents that describe what you changed, in the same pull request.
4. Open a pull request that contains `Closes #<issue>`. It needs one approval from a teammate and a
   green `gitleaks` check.

## Repository layout

| Path | Content |
|---|---|
| `infra/` | Terraform stacks, see [docs/infra.md](docs/infra.md) |
| `app/` | Shared code (`common`), frontend (`frontend`) and Cloud Run functions (`functions`) |
| `tests/` | Load test, see [docs/load-testing.md](docs/load-testing.md) |
| `docs/` | Documentation, starting at [docs/README.md](docs/README.md) |
| `docs/adr/` | Architecture decision records |
| `scripts/` | Discord command registration, runner scaling watch |
| `.github/` | Workflows, see [docs/ci.md](docs/ci.md) |
| `.mise.toml`, `mise.lock` | Pinned tool versions |

## Troubleshooting

- **`terraform: command not found`** (or another tool): mise is not activated in your shell. Do
  step 2 again and open a new terminal. `mise exec -- terraform version` works without activation.
- **`Error acquiring the state lock`**: someone is running Terraform, or a run was interrupted.
  Ask the team before running `terraform force-unlock`.
- **`Error 403` on the state bucket or the project**: your Google account does not have access, or
  `gcloud auth application-default login` was not done.
- **A pull request cannot be merged**: check that every commit is signed (**Verified** on GitHub),
  that the `gitleaks` check is green and that a teammate approved it.
