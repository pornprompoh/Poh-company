---
id: devops-clean-release-pr
roles: devops_release
stacks: any
triggers: git, release, pr, branch, commit, deploy, gitignore
priority: 10
---
# Clean Release & Pull Request Discipline
- Never push directly to `main` or `master`; always commit and open/update Pull Requests from an isolated feature branch.
- Keep repositories clean of `node_modules`, `.env`, `worker-run.log`, and local memory/temp artifacts via `.gitignore`.
- Write concise, accurate PR descriptions summarizing actual commits, QA gate results, and Deterministic Playwright 1440px/390px verification metrics.
