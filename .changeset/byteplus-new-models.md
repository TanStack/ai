---
'@tanstack/ai-byteplus': minor
---

Add the new BytePlus models:

- `byteplusAudio('dola-seed-audio-1-5-261128')`: a new adapter for `generateAudio()`. It makes dialogue, ambience, sound effects and music in one clip, and it also does track separation and video dubbing through `modelOptions.content`. It uses the Ark key.
- `byteplusSpeech('dola-seed-tts-3.0')`: Seed TTS 3.0, with its own typed `modelOptions` and voice ids. `seed-audio-1.0` stays for dialogue, voice cloning and `wav` output.
- `byteplusVideo('dreamina-seedance-2-5-flash-261115')`: the faster Seedance 2.5 model, at `480p` and `720p`.
- `dreamina-seedance-2-5-260628` now accepts `4k`, `draft` and `omni_reference_task_type`.
