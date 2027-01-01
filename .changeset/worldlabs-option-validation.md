---
'@tanstack/ai-worldlabs': patch
---

Reject an empty `images` list, a non-finite `azimuth`, and an invalid `pollIntervalMs` before a world generation job is created. An empty `images` list still selected the multi-image prompt type, a non-finite `azimuth` serialised to `null`, and a `pollIntervalMs` of Infinity or above 2^31 - 1 was clamped by `setTimeout` to about 1 ms, turning polling into a busy loop against the operations endpoint after the job had already been created.
