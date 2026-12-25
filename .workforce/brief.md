# Product brief

The whole `workforce` team reads this before it starts. Only a human merges a change to this file.

- **Product**: `ticket-runner`, an npm command that runs the unattended half of the `mattpocock-skills` chain: it takes every ready GitHub issue to a merged pull request, with one Claude Code session to implement and a fresh one to verify. See `README.md`.
- **Customers**: developers who plan with `mattpocock-skills` and let a pipeline execute. So far mostly the maintainer.
- **What matters now**: trying new, experimental features that make a Run do more for its user. They are off by default, small, and easy to remove.
- **Not now**: existing issues and pull requests, which stay with the maintainer and their Runs; planning on the user's behalf (ADR-0001); trackers other than GitHub Issues (ADR-0003); GitHub Actions as a Host (ADR-0008).
- **Budget and limits**: one maintainer, and a Claude plan shared with other repositories. No paid service.
- **How to run it**: Node 22 or newer. `npm ci`, `npm run ticket-runner -- --help`, `npm run typecheck`, `npm test`.
- **Release and rollback**: merging publishes nothing. The maintainer cuts a version by merging a release PR into `main`, and rolls back with `npm deprecate` and a patch (`docs/process/PROCESS.md`).
- **Brand and tone**: English. Say results briefly, in plain words. How the documents and their Korean copies are written is in `docs/contributing/writing.md`.
