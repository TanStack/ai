---
'@tanstack/ai-cohere': patch
---

The Cohere embedding adapter's `allowUrlFetch` download now refuses more
internal targets and re-checks every redirect hop. `0.0.0.0/8`, the
`100.64.0.0/10` shared address space, `192.0.0.0/24` and `198.18.0.0/15`,
multicast/reserved IPv4, `localhost.` with a trailing dot, and IPv6
loopback/unique-local/link-local/site-local/multicast plus private addresses
embedded in IPv4-mapped (`::ffff:0:0/96`), NAT64 (`64:ff9b::/96`), and 6to4
(`2002::/16`) literals are blocked. Each redirect hop's literal host is checked
before fetching; DNS resolution is not validated, so hostnames that resolve to
private addresses are not blocked.
