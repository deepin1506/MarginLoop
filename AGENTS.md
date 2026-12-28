# MarginLoop: rules for AI coding agents

MarginLoop tells a small Indian marketplace seller why profit per order fell, and whether the change they tried helped. Read [README.md](README.md) for how it works. Every planned phase is built, merged into `main` and live, so take the current task from the user. [docs/phase-2-brief.md](docs/phase-2-brief.md) is finished and kept only as a record: don't follow it.

**The main rule: application code computes every number. Gemini drafts, explains and classifies. A person approves anything that changes the seller's business.**

## Don't change these without asking the user

- The calculations in `packages/core/src`: `profit.ts`, `forecast.ts`, `verify.ts`, `shipping.ts`, `analyze.ts` and `analysis/contribution.ts`.
- The validation in `packages/core/src/dataset.ts`. If data fails a check, show the seller why. Don't loosen the check.
- The draft checks in `apps/server/src/guardrails.ts`.
- One ticket per trial, and approval only of the exact draft the seller saw (`workflow.ts`).
- The read-only MCP tools and the `/mcp` key (`apps/server/src/mcp`). Never add an MCP tool that approves a ticket.
- The sample data in `fixtures/`. The tests and the demo depend on its numbers.

## How to work

- One TypeScript backend, `apps/server`. Don't add a second service or a Python backend.
- Tests never call the real Gemini API. Use `FakeDrafter` or a stub client, as in `apps/server/test/gemini.test.ts`.
- Never delete or weaken a test to make it pass. If one looks wrong, stop and ask.
- Before calling anything done, run `npm run typecheck`, `npm test` and `npm run build`, and report the real output.
- Never write an API key into a file, a log, a test or a commit. Keys come from environment variables.
- Work on a branch. Don't push, merge or deploy unless the user asks.
- Say what you didn't finish or couldn't check.
