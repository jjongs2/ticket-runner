# Acceptance Criteria come from authors with write access

A checkbox was an Acceptance Criterion by its shape alone, wherever on the issue it stood. On a public Target anyone can comment, so a stranger could add an unticked box to a `ready-for-agent` Ticket and a Run would implement it, have verify grade it and merge it: the criteria are the one part of an issue the pipeline acts on rather than reads. A checkbox now counts only when it is in the body of an issue opened by a trusted author, or in a comment one posted. A maintainer adopts an outside issue by posting its criteria in a comment of their own.

Trusted means the login GitHub's collaborator-permission endpoint answers with `permission` `admin` or `write` for, which is what may push to the Target and so what could merge the change by hand anyway. The Run's own login is trusted without asking. A Bot, as REST reports the account's type, and a body or comment GitHub reports with no user are untrusted without asking; a 404 from the endpoint is untrusted. Any other failure of the lookup fails the reading as a failed read of the issue does, so an outage never quietly turns a maintainer's criteria into a stranger's.

The question is asked only where criteria are read: at the claim, where the guards, the numbered list every Stage is given and the fix for criteria added since a hand-off all come from the same reading, and at the tick after the merge, which reads the issue again and edits only text a trusted author wrote. An untrusted checkbox takes no number, so trusted ones keep the numbers they would have without it. The adapter only reports the permission; deciding what it trusts is the pipeline's, beside the rest of what makes a Ticket usable.

## Considered options

**Author association** — the `author_association` REST puts on every issue and comment, `OWNER`, `MEMBER` or `COLLABORATOR` — costs no extra call and was turned down. It describes a relation to the repository, not a permission in it: `MEMBER` is any member of the owning organization, whether or not they can write here, and `COLLABORATOR` includes someone invited with read or triage access. A permission check answers the question the threat asks, whether this person could have changed the code anyway.

**Reading every author but warning** about an untrusted checkbox was turned down: a Run is unattended, so a warning nobody reads before the merge protects nothing.

## Threat note

This narrows what an outsider can make a Run do; it does not close every way in. An outsider's prose still reaches the Stages: the Ticket's body and comments, theirs included, are read by the implement, verify and fix Stages as context, so an instruction written there can still steer a Stage within the criteria a trusted author set, and the verify Stage, and the CI the Target runs, are what stand behind it. Criteria a Bot or `ghost` wrote are dropped with the rest: a criterion an App posted, or one whose author's account was deleted, no longer counts, and a maintainer who wants it graded posts it again.
