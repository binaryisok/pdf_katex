# pdf_katex

Renders question HTML with inline KaTeX to PDF. Called only by website_backend. Source: TotalEducationn/pdf_katex (read-only).

Stack: Node 22 / Express / puppeteer-core

See AGENTS.md for the rules agents follow here, and docs/plan.md for the milestone plan.

## Local operation

Use Node 22.18+ on Linux with Chromium and procps. Run
`npm install --no-audit --no-fund` and `npm run check`. Supply a nonblank
`AUTH_KEY` through the environment and run `npm start` after building.
`PORT` defaults to 3000 and `CHROME_PATH` to /usr/bin/chromium.
The process prints a probe PDF in memory before opening GET /health.
Run containers with a hard memory cap and support for the Chrome sandbox.
Only isolated CI runs should set CHROME_NO_SANDBOX=1.

## Internal job API

Create one `new Jobs(render)` per process using src/jobs.ts and src/browser.ts.
`await jobs.submit(questionHtml)` returns a versioned SHA-256 id and a private
PDF buffer named `pdf`. Input is limited to 32 KiB. Use $...$ or \\(...\\)
for inline math and $$...$$ or \\[...\\] for display math within a text node.
Malformed math rejects the job. The queue holds eight waiting jobs for up
to ten seconds each. One render runs at a time with a 15 second deadline
and a 768 MiB Chromium PSS watchdog (RSS fallback). Identical pending jobs share work.
The process caches up to 16 MiB of PDF bytes. Call `await jobs.drain()`
to stop admission and wait for accepted work.

Only the health probe is exposed over HTTP. The backend has yet to publish
a PDF job contract. Its worksheet jobs belong to the backend.
