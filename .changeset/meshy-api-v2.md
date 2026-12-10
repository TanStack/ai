---
'@tanstack/ai-meshy': minor
'@tanstack/ai': minor
---

The Meshy adapter now calls the Meshy API v2. Meshy stops the v1 endpoints that have a v2 version on March 15, 2027. New in `@tanstack/ai-meshy`:

- `meshy3dModel('text-to-3d')` makes a textured model from a prompt in one job.
- `'meshy-t3-preview'` makes quad meshes on `text-to-3d` and `image-to-3d`.
- `'meshy-7.5'` and the `add_low_poly` option. The low-poly copy is in `files` with the new `Model3dFileRole` `'low-poly'` from `@tanstack/ai`.
- `meshy3dModel('model-edit')` changes the shape of a mesh from a text prompt.
- `meshy3dMotion('video')` makes a motion clip from a video URL.

Changes for existing code:

- `retexture` sends its model as `texture_model`, and defaults to `'meshy-7'`. A single image goes to `texture_image_url` and the text to `texture_prompt`. `art_style` and `enable_original_uv` are removed. Use `uv_mode`.
- On a textured `image-to-3d`, `multi-image-to-3d`, or `text-to-3d` job, the adapter sends `texture_model: 'meshy-7'` (`'meshy-6-lite'` with that model). Meshy v2 rejects a textured job with no texture model.
- The options that Meshy v2 rejects are removed: `model_type` on `image-to-3d`, `alpha_thumbnail` on `image-to-3d`, `multi-image-to-3d`, `retexture`, `remesh`, and `print-repair`, `name` on `rigging` and `animation`, and the size options on `remesh`. Use `resize` to change the size.
- `text-to-3d-preview` and `text-to-3d-refine` still work, but are deprecated. Meshy stops them on March 15, 2027.
- Status, result, and cancel read every task at `/v2/tasks/<id>`, so a task from any endpoint reads with any adapter.
