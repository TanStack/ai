---
title: Code Mode Process Isolation
id: code-mode-process-isolation
order: 6
description: "Run each Code Mode execution under its own Linux user id, so code that escapes the sandbox cannot read your server's memory, environment, or private files."
keywords:
  - tanstack ai
  - code mode
  - process isolation
  - linux
  - uid
  - docker
  - kubernetes
  - multi-tenant
---

Set the `linux` option of the [child process driver](./code-mode-isolates#child-process-driver). Then each execution runs under its own Linux user id. Code that escapes the sandbox cannot read your server's memory or environment. It cannot read files that only your server's user can read. It cannot reach the other executions either.

This page is for the person who deploys the server. You need Linux, a container, and about 10 minutes.

## Why a user id

Linux processes with the same user id can read each other's environment and signal each other. They can often read each other's memory. A child process that shares the user id of your server can read your API keys, even when its own environment is empty.

A child with its own user id cannot do this. Two children that run at the same time also cannot reach each other.

## Set it up

1. Pick a range of user ids that nothing else uses, for example `200000` to `249999`. The container must map these ids. For example, rootless Podman maps `1` to `1000000`.
2. Make sure that the image has `setpriv`, `choom`, `prlimit` (package `util-linux`), and `nice` (package `coreutils`). The Debian-based Node.js images have them.
3. Add an entry script. It starts as root, then drops to an unprivileged user that keeps only the three capabilities that the driver needs:

```sh
#!/bin/sh
# entrypoint.sh
set -eu
exec setpriv --reuid=1000 --regid=1000 --clear-groups \
  --inh-caps=-all,+setuid,+setgid,+kill \
  --ambient-caps=-all,+setuid,+setgid,+kill \
  --bounding-set=-all,+setuid,+setgid,+kill \
  --no-new-privs "$@"
```

4. Start the container as root with those capabilities. `SETPCAP` lets the script shrink the capability set:

```sh
docker run --init --user 0 --cap-drop ALL \
  --cap-add SETUID --cap-add SETGID --cap-add KILL --cap-add SETPCAP \
  --entrypoint /entrypoint.sh my-app node server.js
```

5. Give the range to the driver:

```typescript
import { createProcessIsolateDriver } from '@tanstack/ai-isolate-process'

const driver = createProcessIsolateDriver({
  linux: { uidBase: 200000, uidCount: 50000 },
})
```

Start the server. If the process lacks a capability, `createProcessIsolateDriver` throws an error that names it. It also throws when `/proc` is mounted with `hidepid`, because the cleanup must see every process. Now each execution runs under its own user id.

`--init` matters. It reaps zombie processes, which would otherwise fill the process table.

## What each execution gets

- A user id of its own from the range. No two executions that run at the same time share one.
- No capabilities, no extra groups, and `no_new_privs`. The code cannot become root.
- A lower priority (`nice` 10), an OOM score of 1000 (the kernel stops it before your server), and at most 128 processes.
- A cleanup after the run. The driver kills every process of that user id and deletes its files in `/tmp`, `/var/tmp`, and `/dev/shm`, also on file systems mounted below them.
- A user id that is free again only when nothing it owned is left. If a process or a file survives the cleanup, the driver never uses that user id again.

## Block the network

By default, the child can open network connections. To block them, add a firewall rule for the whole range to the entry script. Put it before the `setpriv` line:

```sh
iptables  -I OUTPUT -m owner --uid-owner 200000-249999 -j REJECT
ip6tables -I OUTPUT -m owner --uid-owner 200000-249999 -j REJECT
```

The rule needs the `NET_ADMIN` capability. Add `--cap-add NET_ADMIN` to the `docker run` command. The `setpriv` line removes the capability before your server starts.

## Know the limits

- **Files that other users can read stay readable.** A user id of its own protects a file only when the file's permissions keep other users out. Give secret files to your server's user with mode `600`.
- **The kernel is shared.** A kernel bug can break the isolation. For code that you must contain even then, use a driver with a virtual machine, such as [Daytona or E2B](./code-mode-isolates).
- **Kubernetes needs the right profile.** The Baseline [Pod Security Standard](https://kubernetes.io/docs/concepts/security/pod-security-standards/) allows `SETUID`, `SETGID`, `KILL`, and `SETPCAP`. It does not allow `NET_ADMIN`, so you cannot add the firewall rule in the pod. The Restricted profile allows none of them. There, use a driver that runs the code outside your pod.
- **Do not set a CPU limit.** A CPU limit (`--cpus` or `limits.cpu`) makes the kernel throttle the whole container. Busy children then slow your server. Set a CPU request, and keep the limit empty.
- **Shared memory is not cleaned.** The cleanup does not remove System V shared memory or message queues.
- **Give each server process its own range.** After a run, the driver kills everything that the user id owns. Two server processes with the same range would kill each other's executions. In one server process, `createProcessIsolateDriver` throws when the range overlaps the range of another driver that is not closed.
