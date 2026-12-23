---
'@tanstack/ai-anthropic': patch
'@tanstack/ai-elevenlabs': patch
'@tanstack/ai-openrouter': patch
---

Make the newly synced models work. `chat({ reasoning })` now has levels for `claude-opus-5-6` and `claude-sonnet-5-6`, and `toolChoice` no longer sends them a forced tool, which they reject. `eleven_ttv_v4` now type-checks, because `@elevenlabs/elevenlabs-js` is at 2.85, and it accepts reference audio. OpenRouter `:variant` ids with their own catalog row, such as `nvidia/nemotron-3-ultra-550b-a55b:free`, no longer claim the combined tools and `outputSchema` support of their base model.
