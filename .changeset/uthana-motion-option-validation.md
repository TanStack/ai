---
'@tanstack/ai-uthana': patch
---

Reject a `duration` that is not a finite number greater than 0, an `fps` other than 24, 30, or 60, and a `formats` list that is empty, has duplicates, or holds anything but `'fbx'` and `'glb'` before a motion job is created. A non-finite duration serialised to `null` and Uthana used its default length, and an unsupported `fps` or `formats` value was silently dropped at download time, so the billed clip was not the one the caller asked for.
