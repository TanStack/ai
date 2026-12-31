# MCP server

You want a host to call your tools, a file, and a prompt. This app serves all three over MCP. The page imports the server object, so the tool name, the resource URI, and the prompt arguments stay typed. The page calls the server in the same process. A host calls it over HTTP at `/api/mcp`.

## Run it

1. From the repo root, run `pnpm install`.
2. Run `pnpm --filter mcp-server dev`.
3. Open http://localhost:3100.
4. Click Call the server.

The forecast, the city guide, and the trip brief come from the MCP server.

The server is `src/mcp-server.ts`. The route is `src/routes/api.mcp.ts`. The page is `src/routes/index.tsx`.

## Watch the lists change

Open [Live MCP lists](http://localhost:3100/live). The two clients connect to the same HTTP server at `/api/live`.

1. Ask the travel desk as Alice.
2. Turn on **Guide search** and ask again. The client calls `search_guides` and shows the opening time.
3. Turn on **Kyoto guide** and **Day planner**. Only Alice gets the resource and prompt.
4. Turn off **Guide search**. The tool disappears while both clients stay connected.

The switches change the sample data for all tabs in this process. The demo uses a preset question and two public test identities. In a real app, verify each caller before you pass `authInfo` to `server.handle`.
