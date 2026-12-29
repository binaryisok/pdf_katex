# pdf_katex

Renders question HTML with inline KaTeX to PDF. Called only by website_backend. Source: TotalEducationn/pdf_katex (read-only).

Stack: Node 22 / Express / puppeteer-core.

## Rules for every agent working here
- Read `docs/plan.md` first; if it is a stub, write the full plan before spawning any sub-agent.
- One task, one commit on main, green CI. A task is done when its tests exist and pass, not when the code is written.
- Tests: unit on domain code, contract tests against the OpenAPI or protocol, integration against real containers where the service has a database or queue.
- Never talk to another service's database. Cross-service calls are versioned HTTP with a contract.
- No secrets in the repo, in logs or in test fixtures. Read them from the environment.
- Keep modules small: if a file passes ~600 lines it is split before the next task lands.

## Repo-specific rules
- auth fails closed: no AUTH_KEY means the process refuses to start
- every render has a timeout and a memory ceiling; the queue has a deadline
- outputs are content-addressed so identical inputs render once
- boot-time browser check; health endpoint reports pool state

## Context
The platform is a JEE study product rebuilt from the TotalEducationn org repos, which stay read-only as reference.
Product surface: AI tutor over text and voice, question bank with pgvector search, PYQ papers, answer-script
evaluation with AI grading, lessons and roadmap, mastery tracking, SRS flashcards, generated worksheets.
The shared contracts (OpenAPI, socket protocol, error envelope, job model) live in website_backend and are the
only source of truth for shapes.
