# Documents and language

This page belongs to the contributing guide, which starts at [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## README

- `README.md` is for someone who has never seen the pipeline and is deciding in a few minutes whether it fits. Anything deeper goes in the wiki, and the README links the page by its full URL.
- `README.ko.md` translates it into Korean, saying the same things in the same order. `README.md` is the source: a change lands there first and is carried into `README.ko.md` in the same pull request.
- Every link in either is a full URL, because the npm page shows `README.md` alone and cannot follow a relative one.
- `README.md` links a wiki page by its neutral URL, which opens it in the reader's language, and `README.ko.md` by its `/ko/` URL.

## Wiki

- `wiki/` is the project wiki, a VitePress site that `.github/workflows/wiki.yml` builds on every pull request touching it and deploys to GitHub Pages from a version's tag when that version is cut, so the site describes what npm installs (ADR-0007). A change merged into `main` reaches the site at the next cut, and a fix to the wiki alone, a correction of a released version's page included, waits for it or for a patch cut for it. The deploy build points the pages' links into this repository's `main` at the tag; the sources keep `main`. It explains the pipeline in more depth than the README, for someone who does not read the source.
- The English pages, in `wiki/en/`, are the source. `wiki/ko/` translates each of them into Korean, in the same order and with the same headings, and a change lands in both in the same pull request.
- Every page has three URLs: `/en/…` and `/ko/…`, which never redirect, and a language-neutral one without a prefix, which the build generates from the page list and which sends the reader to the language they last picked from the language menu, else to Korean when their browser ranks it above English, else to English. Only the neutral URL picks, because a link that names a language is followed by someone who chose it (Google advises against redirecting between language versions); the wiki's own pages never link a neutral URL.
- Its text is rewritten by hand when behaviour it describes has changed, not with each version, and what a cut deploys is the text that version's tag holds. Where it and the code disagree, the code is right. Its reader does not read the source, so the prose cites none; each page ends with a References list of the files it drew on, and only the internals page, whose subject is the modules, links them in its body.
- Each fact is told once, on its home, and other pages link it. A term's home is `GLOSSARY.md`, which a page glosses in a few words where it first uses the term; a decision's reasons and history are its ADR's, summarised in the internals page's ADRs in brief; a mechanism's is the one page whose subject it is. Beside the link, a page keeps only the line its own reader acts on.
- `GLOSSARY.md` says what each term is and where it ends, never how the pipeline does it. How it does it is the code's, and the page whose subject is that mechanism is where a reader finds it, in both languages. A change in behaviour edits that page, and another page only where what its reader does changes; `GLOSSARY.md` changes only when a term's boundary does.

## Language

Repo documents, issues, commits and code comments are in English so every agent session reads one vocabulary. The Korean README and the wiki's Korean pages are the exception: translations of an English source, kept by the README and Wiki rules above. Conversation with the maintainer is in Korean.

In that Korean text, git's terms are written in English, never transliterated (`merge됩니다`, `commit하지 않습니다`), `worktree`, `checkout` and `remote` among them, and so are the glossary's terms and `pull request`. Each keeps its own case, a glossary term capitalised and any other word lowercase, even where it opens a heading or a table cell. A word the glossary does not list stays in English where English is what people working in the field say, and any other is written in Korean that reads as Korean rather than as a translation. The words the glossary once listed and no longer does are written this way:

| English | Korean text |
|---|---|
| base branch | base branch |
| verify Stage, conflict Stage | verify Stage, conflict Stage |
| Run lock | Run lock |
| Stage mark, session mark | Stage 표시, session 표시 |
| Target readiness | Target 준비 상태 |
| state file, state | state file, state |
| progress comment, progress cell | 진행 상황 코멘트, 진행 상황 칸 |
| subscription, API key (for credential) | 구독, API key |
| fix budget | fix 기회 |
| verdict | 판정 |
| guard | guard |
| candidate | 후보 |
| claim | claim |
| spend | 사용 금액 |
| execution | 실행 |
| version | 버전 |
| release PR (once version PR) | 릴리스 PR |
| release notes (once version notes) | 릴리스 노트 |

The two renamed words, release PR and release notes, are set phrases, and neither is the Release the glossary lists, which is capitalised in prose.

Commands, program output and the strings it prints, such as labels and progress cells, stay as they are; a comment in a code block is translated, its code is not. The prose of the wiki and the READMEs, in either language, uses no em-dash (—), and an empty cell in a table's body is an en dash (–).

In English and Korean text alike, prose says pull request, never PR; PR stays only where space is tight — a `PR #<n>` reference, a table cell, a label, a name — and in the set phrase release PR.

What a `ticket-runner` command prints on standard output or standard error, to a terminal, a log or a pipe, is written in plain words, as `--help` is, for someone who has not read the glossary: a glossary term is said in ordinary words (an issue, the repository, this machine, left to a human) or written in lowercase (run, lanes, stage), never capitalised, and the glossary's _Avoid_ lists do not bind these words. A line that opens in lowercase stays so, and the first word of a sentence keeps its capital, a term's included (`Frontier empty.`). Names such as GitHub, Claude Code and npm keep their own case. What the pipeline writes on GitHub (comments, issue and pull request bodies, labels), the files `init` writes into a Target, and the Stage prompts keep the glossary's terms capitalised.
