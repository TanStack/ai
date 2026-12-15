---
'@tanstack/ai-vercel-gateway': minor
---

Add speech, transcription, video, and rerank adapters for Vercel AI Gateway:

- `vercelGatewaySpeech` / `createVercelGatewaySpeech` for `generateSpeech()`.
- `vercelGatewayTranscription` / `createVercelGatewayTranscription` for `generateTranscription()`.
- `vercelGatewayVideo` / `createVercelGatewayVideo` for `generateVideo()`. The types check `size`, `duration`, and `resolution` for each model.
- `vercelGatewayRerank` / `createVercelGatewayRerank` for `rerank()`.

The package also exports generated model lists from the gateway catalog: `VERCEL_GATEWAY_SPEECH_MODELS`, `VERCEL_GATEWAY_TRANSCRIPTION_MODELS`, `VERCEL_GATEWAY_VIDEO_MODELS`, `VERCEL_GATEWAY_RERANKING_MODELS`, `VERCEL_GATEWAY_EVALUATION_MODELS`, and `VERCEL_GATEWAY_REALTIME_MODELS`.

`vercelGatewayDecider` now calls `POST /v4/ai/decision-model`, not `/v4/ai/evaluation-model`. Changes you can see:

- The model type accepts any id in `VERCEL_GATEWAY_EVALUATION_MODELS`, not only `typesafe-ai/jev`.
- `modelOptions.maxOutputTokens` and `modelOptions.reasoning` go to the request body. All other `modelOptions` keys go to `providerOptions`. Before, they went to the top level of the body.
- A refused question throws an `EvaluateError` with the code `refusal`.
- The `legend` of a score answer maps each level index to the level label that you sent.
- Error messages start with "Vercel Gateway decision" and not with "Vercel Gateway evaluate".
