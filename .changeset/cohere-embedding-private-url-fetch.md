---
'@tanstack/ai-cohere': patch
---

The Cohere embedding adapter's `allowUrlFetch` download now refuses more
internal targets and re-checks every redirect hop. `0.0.0.0/8`, the
`100.64.0.0/10` shared address space, multicast/reserved IPv4, `localhost.`
with a trailing dot, and IPv6 loopback/unique-local/link-local/multicast and
IPv4-mapped private addresses are blocked, and a public image URL can no
longer redirect the download to a private address.
