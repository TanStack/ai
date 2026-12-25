# Workflow listing

You want a product listing that stays stored while a person approves it and the catalog confirms publication.

## Run it

1. Copy `.env.example` to `.env.local` and put your OpenAI key in it.
2. From the repo root, run `pnpm install`.
3. Run `pnpm --filter workflow-listing dev`.
4. Open http://localhost:3100.
5. Click Draft, then Approve, then Catalog published.

The workflow is in `src/routes/api.chat.ts`. The page is in `src/routes/index.tsx`.
