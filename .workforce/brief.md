# Product brief

The whole `workforce` team reads this before it starts. Only a human merges a change to this file.

- **제품**: `ticket-runner`, an npm command that runs the unattended half of the `mattpocock-skills` chain: it takes every ready GitHub issue to a merged pull request, with one Claude Code session to implement and a fresh one to verify. See `README.md`.
- **고객**: developers who plan with `mattpocock-skills` and let a pipeline execute. So far mostly the maintainer.
- **지금 중요한 것**: a Run that finishes what it starts and loses no work; documents that say what the code does. (A default the autopilot was prepared with, for the Product Owner to correct.)
- **지금 하지 않을 것**: planning on the user's behalf (ADR-0001); trackers other than GitHub Issues (ADR-0003); GitHub Actions as a Host (ADR-0008).
- **예산과 제한**: one maintainer, and a Claude plan shared with other repositories. No paid service.
- **실행 방법**: Node 22 or newer. `npm ci`, `npm run ticket-runner -- --help`, `npm run typecheck`, `npm test`.
- **배포와 되돌리는 방법**: merging publishes nothing. The Product Owner cuts a version by merging a release PR into `main`, and rolls back with `npm deprecate` and a patch (`docs/process/PROCESS.md`).
- **브랜드와 말투**: plain words in what a command prints, glossary terms in the documents, English as the source and Korean copies beside it (`docs/contributing/writing.md`).
