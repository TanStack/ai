---
'@tanstack/ai-client': patch
---

Check `abortSignal` before opening the socket and during the WebSocket handshake in `webSocket().send()` so aborted runs do not transmit `RunAgentInput`.
