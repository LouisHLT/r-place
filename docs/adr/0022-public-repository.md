# ADR-0022 — Keep the repository public

- **Status**: Accepted
- **Date**: 2026-11-29
- **Deciders**: project owner; team approval through pull request review

## Context

Subject §1.2 asks for a **private** repository. The repository `R-PalaceOnDanse/Cloud-Native-DevOps`
belongs to an organization on GitHub's **free plan**. On that plan, rulesets and environment protection
rules are only enforced on **public** repositories. Making the repository private would therefore
silently switch off:

- the ruleset `protect-main`: pull request required, one approval, signed commits, `gitleaks` check
  required, no force push, no deletion;
- the required reviewers of the `prd` environment (the three members), which gate every production
  apply.

These controls are what the subject grades in §5.3 (branch protection, review before deploy) and C04
(protected production). See [defense-checklist.md](../defense-checklist.md) and
[security-walkthrough.md](../security-walkthrough.md#4-repository-and-workflow-controls).

## Options considered

1. **Private, free plan** — meets §1.2, but loses the ruleset and the prd reviewers. Only `check-tag`,
   the environment-bound apply account and the destroy confirmation would stay.
2. **Private, GitHub Team** (for example through GitHub Education) — meets §1.2 and keeps every control,
   but depends on getting the plan approved before the delivery, which is not possible in time.
3. **Public** — every control stays enforced; deviates from §1.2.

## Decision

Option 3: the repository **stays public**. We prefer controls that are actually enforced over a
private repository whose protections are not.

## Consequences

- The deviation from §1.2 is stated at the defense, with this trade-off; a deduction on §1.2 is accepted.
- Nothing secret is in the repository: no cloud key (Workload Identity Federation, ADR-0011), secrets
  in Secret Manager (ADR-0015), `gitleaks` on every pull request and push (ADR-0003). The public code
  only reveals project IDs and resource names, which do not grant access.
- Self-hosted runners and a public repository: a pull request from a fork could run code on our runners.
  Workflows from forks require a maintainer's approval (*Settings → Actions → General → Fork pull
  request workflows*), set to **all external contributors**.
- Repository access (members, the instructor's account Kloox in read) is managed by hand in the GitHub
  settings, not by Terraform: the `access` stack has no GitHub provider, and adding one before the
  delivery was judged too risky. The GCP access of the instructor is in code (`infra/access/members.tf`).
- If the organization moves to GitHub Team, make the repository private and supersede this ADR.
