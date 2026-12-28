---
'@tanstack/ai': minor
---

`lazyToolsConfig.catalog: 'search'` and `searchLazyTools()` find the right tool more often in a large catalog. The ranking is now BM25: a query word scores more when few tools have it, and when it is in the tool name. Most singular and plural words match, such as "query" and "queries". Before, each query word was worth one point, so words that many tools share filled the 10 places. In a catalog of 1,000 MCP tools, the 10 results have every tool that a request needs for 65.5% of the requests. Before, it was 20%.
