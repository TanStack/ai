---
'@tanstack/ai-harness': minor
---

`createHarnessHandler` takes a `signal`. When it aborts, the open SSE streams of the handler close (`GET events`, `GET host-events`, and the streams of `POST run` and `GET run`), so their clients connect again, for example to another server. Then a request for a stream gets 503 `{ error: 'unavailable' }`. The other routes still answer, and the sessions and their running turns go on. So a server that stops can end its streams first, and close the host later with `host.close()`.
