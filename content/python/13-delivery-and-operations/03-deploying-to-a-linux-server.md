---
title: Deploying to a Linux Server
summary: "How to run Python APIs on one Linux machine with systemd and Nginx: units, HTTPS, several apps by path, deploys without lost requests, memory, logs, and finding the cause of a 502 or 504."
level: advanced
tags: [linux, systemd, nginx, deployment, tls, operations]
checked: 2026-12-23
---

## Overview

The simplest production setup is one virtual machine, for example an EC2 instance, with three programs:

- **systemd** starts your app, restarts it after a crash, and collects its logs.
- **Uvicorn** runs the app on a local port that the internet can't reach.
- **Nginx** listens on port 443, handles HTTPS, and passes each request to the right app.

Many companies use containers and Kubernetes, so why learn this? Because the same questions return on every platform: who restarts the process, who ends TLS, how does new code replace old code, and what does a `502` mean? On one server you can see all the parts. It is also a good and cheap choice for a small product.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** on a phone, the operating system starts your app when a user taps it and kills it when memory is short. On a server, nobody taps. systemd is the part that says "this must always run", and you write the rules.

## How it works under the hood

### The path of a request

```mermaid
flowchart TD
  A["Phone: api.example.com"] --> B["Cloud firewall: only 443 and 80"]
  B --> C["Nginx: TLS, routing by path"]
  C -->|shop path| D["Uvicorn on 127.0.0.1:8000"]
  C -->|travel path| E["Uvicorn on 127.0.0.1:8001"]
  D --> F["Managed Postgres"]
  E --> F
```

The apps listen on `127.0.0.1`, an address that only programs on the same machine can reach. So Nginx is the only door.

### What systemd does

systemd is the first process of a modern Linux system. It reads **unit files**, small text files that describe a service. For each service it:

- starts the command as a given user, with given environment variables
- puts all its processes in one **cgroup**, so limits and stopping apply to the whole group
- restarts it by your rule when it exits
- sends everything it prints to the **journal**, the system log

`systemctl enable` and `systemctl start` are two different things. `start` runs the service now. `enable` runs it after the next reboot. `enable --now` does both.

### What Nginx does

One Nginx process handles thousands of connections with an event loop, much like asyncio. For your app it ends TLS, picks the target by host name and path, collects slow uploads, and writes an access log.

How the app learns the real client address and its public path prefix is explained in the WSGI, ASGI and Application Servers topic. Here we only use it.

### Restart, reload and lost requests

A **restart** stops the old process and then starts the new one. Between them nobody listens on the port, and Nginx answers `502`. For a Python app with many imports that gap is one to several seconds.

A **reload** keeps the port open. With `uvicorn --workers 2`, the signal `SIGHUP` tells the parent to replace its workers one by one: start a new one, wait until it is ready, then stop an old one. This needs `--workers 2` or more. A single Uvicorn process has no parent, and `SIGHUP` simply ends it.

A test on one small machine, with a tiny app and thousands of new connections per second, shows the difference:

| Way to deploy | Failed requests |
| --- | --- |
| Restart | more than 100, in a gap of a fraction of a second |
| Reload with 2 workers | 3 of about 50,000 |
| Restart, with the socket held open by another process, as systemd can do | 1 or 2 of about 20,000 |

So a reload is nearly perfect, but not mathematically zero. A connection can arrive at a worker in the moment it closes. Clients should retry safe requests anyway.

### Release folders and one symlink

Never change code in the folder that is running. Build each version in its own folder, then switch a symbolic link:

```text
/srv/shop/
  releases/
    4f2c9e1/        built yesterday, with its own .venv
    b81d033/        built today
  current -> releases/b81d033
```

The switch is one rename, so it happens completely or not at all. Rollback is the same step with the old folder.

This has a trap that costs people hours. The scripts in `.venv/bin`, such as `uvicorn`, have the full path of their Python in the first line, and that path is the **release** folder, not `current`. If systemd starts `current/.venv/bin/uvicorn`, a reload starts new workers with the **old** Python and the old code. Start it with `current/.venv/bin/python -m uvicorn`, and the reload follows the link.

The same happens if the code is imported from the working directory. A running process keeps its real folder, even when the link changes. Install the app into the environment instead, as `uv sync --no-editable` does.

## Code examples

### The service unit

`/etc/systemd/system/shop.service`:

```ini
[Unit]
Description=Shop API
Wants=network-online.target
After=network-online.target

[Service]
User=shop
WorkingDirectory=/srv/shop
EnvironmentFile=/etc/shop/shop.env
ExecStart=/srv/shop/current/.venv/bin/python -m uvicorn shop.main:app \
    --host 127.0.0.1 --port 8000 --workers 2 --root-path /shop \
    --timeout-keep-alive 75 --timeout-graceful-shutdown 20
ExecReload=/bin/kill -HUP $MAINPID
Restart=always
RestartSec=3
TimeoutStopSec=30
MemoryMax=700M

[Install]
WantedBy=multi-user.target
```

- `EnvironmentFile` holds the settings as `NAME=value` lines. It is owned by root with mode `600`: systemd reads it before it changes to the user `shop`.
- `TimeoutStopSec` is longer than Uvicorn's own limit. After it, systemd sends `SIGKILL`.
- `MemoryMax` protects the other apps. If this one leaks, only this one is killed and restarted.
- `--timeout-keep-alive 75` is longer than Nginx's 60 seconds for idle connections, which avoids rare `502` errors.

A few more lines in `[Service]` limit the damage if somebody breaks into the app:

```ini
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
```

`ProtectSystem=strict` makes the filesystem read-only for the service. If the app must write files, add `StateDirectory=shop`, which gives it `/var/lib/shop`. `ProtectHome=yes` hides `/home`. If uv downloaded Python into a home folder, the service can't find it, so set `UV_PYTHON_INSTALL_DIR` to a place such as `/opt/uv-python`.

After every change of a unit file:

```bash
systemd-analyze verify /etc/systemd/system/shop.service
sudo systemctl daemon-reload     # read the unit files again
sudo systemctl enable --now shop
systemctl status shop
```

### Nginx for several apps

One site, two apps, chosen by path. The slash at the end of `proxy_pass` removes the prefix:

```nginx
upstream shop_api {
    server 127.0.0.1:8000;
    keepalive 16;
}

server {
    listen 443 ssl;
    http2 on;
    server_name api.example.com;
    ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;
    client_max_body_size 10m;

    location /shop/ {
        proxy_pass http://shop_api/;
        include snippets/api-proxy.conf;
    }
    location /travel/ {
        proxy_pass http://127.0.0.1:8001/;
        include snippets/api-proxy.conf;
    }
}
```

The shared lines live in one file, `/etc/nginx/snippets/api-proxy.conf`:

```nginx
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Host $host;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_connect_timeout 5s;
proxy_read_timeout 30s;
```

The first two lines let Nginx reuse its connections to the app. Since Nginx 1.29.7 that is the default, but the version in Ubuntu 26.04 is older. A WebSocket path needs its own `location` with the `Upgrade` and `Connection` headers and a longer read timeout.

Always test before you apply:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

A bad file plus a restart means that every app on the server is down. A reload with a bad file keeps the old configuration.

### HTTPS with Let's Encrypt

Let's Encrypt gives free certificates to a program that proves it controls the domain. **Certbot** is the common one:

```bash
sudo certbot --nginx -d api.example.com
sudo certbot renew --dry-run      # does the renewal really work?
systemctl list-timers | grep certbot
```

The `--nginx` option also edits the site file for you. Port 80 must be reachable for this kind of check. Nginx uses it only for the check and to redirect to HTTPS.

Certificates are getting shorter. Today they are valid for 90 days. From 10 February 2027 the default is 64 days, and in 2028 it becomes 45. Certbot renews when a third of the lifetime is left, so a normal setup continues to work. A hand-written "every 60 days" job does not.

### The deploy script

```bash
#!/usr/bin/env bash
set -euo pipefail               # stop at the first error
sha=$1
app=/srv/shop
release=$app/releases/$sha

mkdir -p "$release"
git -C "$app/repo" fetch --quiet origin
git -C "$app/repo" archive "$sha" | tar -x -C "$release"

cd "$release"
uv sync --locked --no-dev --no-editable
.venv/bin/python -m alembic upgrade head

ln -sfn "$release" "$app/current.new"
mv -T "$app/current.new" "$app/current"   # one atomic rename
sudo systemctl reload shop
```

- Everything slow happens before the switch. If a download or a migration fails, users notice nothing.
- `ln -sfn` directly on `current` would delete the link and create it again. The rename has no gap.
- The migration must work with the old code, which is still running.
- A `deploy` user owns the files and may run exactly one command with `sudo`. The app's user can only read them.

The script needs `DATABASE_URL` for Alembic. Use a separate database user that may change tables, so the running app doesn't have that right.

A reload returns at once, before the workers are replaced. So the last step is always a check that the **new** version answers:

```bash
for i in $(seq 20); do
  curl -fsS https://api.example.com/shop/healthz | grep -q "$sha" && exit 0
  sleep 1
done
echo "still not on $sha" >&2; exit 1
```

### Reading the access log

The default log doesn't tell who was slow. Add the time of the app next to the total time:

```nginx
log_format timed '$status total=$request_time app=$upstream_response_time '
                 '"$request"';
access_log /var/log/nginx/shop.log timed;
```

Now a few lines of Python can sort the failures by their likely cause:

```python
import re
from collections import Counter

LOG = """\
200 total=0.041 app=0.040 "GET /shop/orders HTTP/2.0"
502 total=0.000 app=0.000 "GET /shop/orders HTTP/2.0"
502 total=8.120 app=8.119 "POST /shop/reports HTTP/2.0"
504 total=30.002 app=30.001 "GET /shop/search?q=a HTTP/2.0"
499 total=10.004 app=10.003 "GET /shop/search?q=b HTTP/2.0"
413 total=0.012 app=- "POST /shop/photos HTTP/2.0"
"""
LINE = re.compile(r'(\d+) total=(\S+) app=(\S+) "(\w+) ([^ ?]+)')


def cause(status: str, app: str) -> str:
    match status:
        case "502" if float(app) < 0.05:
            return "app not listening"
        case "502":
            return "worker died during the request"
        case "504":
            return "app too slow for Nginx"
        case "499":
            return "client stopped waiting"
        case _ if app == "-":
            return "refused by Nginx itself"
    return "answered by the app"


found = Counter()
for status, _total, app, method, path in LINE.findall(LOG):
    found[status, cause(status, app), path] += 1
for (status, why, path), n in sorted(found.items()):
    print(n, status, path, "->", why)
```

```text
1 200 /shop/orders -> answered by the app
1 413 /shop/photos -> refused by Nginx itself
1 499 /shop/search -> client stopped waiting
1 502 /shop/orders -> app not listening
1 502 /shop/reports -> worker died during the request
1 504 /shop/search -> app too slow for Nginx
```

`499` is Nginx's own code: the client closed the connection first. Mobile apps create many of these, because of short timeouts and lost networks. Many of them on one path mean that the path is too slow.

### Keeping the socket open during a restart

Sometimes a reload is not enough, for example when a setting in the environment file changes. systemd can hold the port itself, in a second unit `shop.socket`:

```ini
[Socket]
ListenStream=127.0.0.1:8000

[Install]
WantedBy=sockets.target
```

The service then uses `--fd 3` in place of `--host` and `--port`, because systemd passes the open socket as file number 3. During a restart, new connections wait in the queue of the kernel. Users see a slower request, not an error.

## Pitfalls and interview traps

> [!TRAP]
> **A changed `.env` and a reload.** The new workers get their environment from the parent process, which still has the old values. After a change in `EnvironmentFile` you need a restart.

> [!TRAP]
> **A slow start and `SIGHUP`.** Uvicorn gives a new worker five seconds to become ready. If your app needs longer, the reload is cancelled and the old code keeps running, with only one line in the log. Raise `--timeout-worker-healthcheck`, and check the version after each deploy.

> [!TRAP]
> **`Start request repeated too quickly`.** With the default settings, five quick crashes in ten seconds make systemd stop trying, and the service stays down. Look for the first error with `journalctl -u shop`, fix it, then run `systemctl reset-failed shop`.

> [!TRAP]
> **Restarting before looking.** A restart often helps, and it also destroys the evidence. Take one minute first: `systemctl status`, the last 100 log lines, memory. Then restart.

> [!TRAP]
> **Swap as a solution for too little memory.** A small swap file prevents a sudden kill. But an API that really works from swap is so slow that most requests time out.

## Interview questions

### Q1. Why run the app with systemd and not with nohup or tmux?

With `nohup` or `tmux` the process runs until something happens. After a crash or a reboot, nobody starts it again, and I find out from a user.

systemd gives me a supervisor. It starts the app at boot, restarts it after a crash, runs it as a limited user, sets the environment, limits memory, and collects the logs. Stopping is clean too: it sends `SIGTERM`, waits, and only then kills.

It also makes the setup visible. The unit file is in the repository, so the next person can read how the service runs. A command typed into a terminal six months ago is known by nobody.

### Q2. What happens between a phone's request and your endpoint?

The phone asks DNS for the address and opens a TCP connection to port 443. The cloud firewall lets it pass. Then comes the TLS handshake with Nginx, which shows the certificate.

Nginx reads the request, chooses the `server` by host name and the `location` by path, and sends the request over plain HTTP to `127.0.0.1:8000`. It adds headers with the client's address and the scheme.

One Uvicorn worker accepts it, turns it into an ASGI call, and FastAPI runs the middleware, the dependencies and my function. The answer goes back the same way.

I like to explain it in this order, because it is also my checklist when something is broken: DNS, firewall, TLS, Nginx, process, app, database.

### Q3. What is the difference between restart and reload?

A restart ends the process and starts a new one. Memory, connections and the listening port are gone for a moment.

A reload asks the running process to apply something new without stopping. What this means depends on the program, because systemd only runs the command in `ExecReload`. Nginx reads its configuration and starts new workers, while the old ones finish their requests. Uvicorn with several workers replaces them one by one.

So I reload for new application code or a changed Nginx file. I restart when the parent process itself must change: new command options, new environment variables, or a new Uvicorn or Python version. `systemctl daemon-reload` is a third thing. It only reads the unit files again.

### Q4. How do you deploy to a single server without downtime?

New code must be ready before old code stops. I build the release in a new folder, with its own environment, run the migration, switch a symlink, and reload. Uvicorn then replaces its workers one at a time. The parent holds the port the whole time.

If I need a real restart, systemd can hold the socket, so connections wait for a moment instead of failing. Or I run two copies on two ports: start the new one, check it, point Nginx to it, reload Nginx, stop the old one. That needs memory for both, and it gives the quickest way back.

The code is the easier half. During the switch both versions use one database, so each migration has to be compatible with the old code.

To be honest about limits: one server still goes down for a kernel update or a hardware failure. Real availability needs two servers and a load balancer.

### Q5. You deployed, the reload was successful, but the old version still answers. Why?

`systemctl reload` only tells me that the signal was sent. So I look at the log of the service.

If it says that the new worker was not ready in time, the app crashed at start or needs more than five seconds. Uvicorn then keeps the old workers.

If the workers were replaced and the code is still old, the new processes load it from the old place. With release folders there are two usual reasons. The unit starts `.venv/bin/uvicorn`, a script with a fixed path to the old release in its first line. Or the code is imported from the working directory, and the parent process is still in the old folder.

I check with `readlink /proc/<pid>/exe` and `/proc/<pid>/cwd`. The fix is `python -m uvicorn` through the symlink, with the app installed in the environment. And the deploy script should compare the version, so this never needs a person to notice.

### Q6. Users get 502. Walk me through your debugging.

A `502` means that Nginx reached no working app. So I start at Nginx and move inward.

1. `tail /var/log/nginx/error.log`. "Connection refused" means nobody listens. "Prematurely closed connection" means the app died or closed during the request.
2. `systemctl status shop`. Is it running, since when, and how did it end the last time?
3. `journalctl -u shop -n 100`. A missing environment variable or an import error is visible here.
4. `curl http://127.0.0.1:8000/healthz` on the server. If this works, the problem is in Nginx: wrong port or wrong file.
5. If the process was killed: `journalctl -k | grep -i oom`.

I also ask what changed. If there was a deploy ten minutes ago, I roll back first and study it later.

### Q7. And what if it is a 504?

A `504` means the app was reached but gave no answer within Nginx's `proxy_read_timeout`. The process is alive, so restarting is usually not the answer.

I look at which paths are affected. One path means a slow query or a slow external API. All paths together mean something shared: the event loop is blocked, the connection pool is empty, or the database is waiting for a lock.

To see it live I use `py-spy dump` on the worker, which shows the current line of each thread, and `pg_stat_activity` in Postgres, which shows long and waiting queries.

I don't simply raise the timeout. The user has given up long before, and more slow requests pile up behind it. Work that needs a minute belongs in a background job, and the API answers `202` at once.

> [!SENIOR]
> Say that timeouts must fit together: the phone waits longest, then Nginx, then the app's own calls to the database and other services. If the inner limit is longer than the outer one, the app continues to work for a user who has already left.

### Q8. What is wrong with this unit file?

```ini
[Service]
Environment=JWT_SECRET=9f1c0a7e
ExecStart=/bin/bash -c "source .venv/bin/activate && uvicorn main:app \
    --host 0.0.0.0 --reload"
```

- No `User=`, so the app runs as root. One bug in the app gives away the whole server.
- The secret is in the unit file. Every local user can read it with `systemctl show`. It belongs in a protected `EnvironmentFile`.
- `--reload` is a development tool. It watches files, runs only one worker, and can restart in the middle of a deploy.
- `0.0.0.0` opens the port to the network, so clients can go around Nginx and TLS if the firewall allows it.
- There is no `Restart=`, so a crash is final.
- There is no `[Install]` part, so it can't be enabled and won't start after a reboot.
- `source ... activate` is not needed. The full path to the Python of the environment is enough.
- `.venv` is relative and there is no `WorkingDirectory`. systemd starts in `/`, so this doesn't even start.

### Q9. How do you host five APIs on one server?

Each app gets its own system user, its own release folder, unit file, environment file and port on `127.0.0.1`. Nginx routes to them by path or by subdomain.

I prefer subdomains, such as `shop.example.com`. The app then doesn't need to know a prefix, cookies are separate, and I can move one app to another server by changing DNS. Paths need only one certificate and one DNS name, which is fine for small internal services.

Then I protect the neighbours from each other. `MemoryMax` for each unit, log limits, and separate database users. I add up the memory and the database connections of all apps, because they share both.

What they still share is the machine. If it is down, all five are down. So a payment service and an experiment shouldn't be neighbours.

### Q10. How do HTTPS certificates stay valid without anybody thinking about them?

A timer runs Certbot twice a day. It does nothing until a third of the lifetime is left. Then it proves control of the domain again, gets a new certificate, and Nginx is reloaded.

Automation fails silently, so I check it from outside. A monitor connects to the site every day and alerts when fewer than about 14 days are left. The usual causes are a firewall rule that closed port 80, a changed DNS entry, or Nginx still using the old file because nobody reloaded it.

It matters more now. Let's Encrypt goes from 90 to 64 days in February 2027 and to 45 days in 2028. A manual process that somehow worked four times a year will not work eight or ten times.

On AWS with a load balancer, I would let the platform manage the certificate and remove Certbot completely.

### Q11. You get a fresh Ubuntu server with a public address. What do you do before the first deploy?

First, access. SSH only with keys, no password login, no login as root. Better: no open SSH port at all, and access through AWS Session Manager, where each login is tied to a person and logged.

Second, the firewall. Only 443 and 80 from everywhere. Never 5432, 6379 or 8000.

Third, updates. Automatic security updates are on, and there is a plan for reboots, because a new kernel needs one.

Fourth, rights. The app runs as its own user without a shell. The server uses an IAM role for S3 and secrets, so there are no access keys on the disk.

Fifth, visibility. Monitoring for disk, memory, CPU and the public URL.

And I write all of it as code, with cloud-init, Ansible or Terraform. Then the second server is the same as the first.

### Q12. The app disappears every few hours, and the logs show no error. What do you think of?

Something killed it from outside. A Python error would leave a traceback. My first suspect is memory: the kernel ends a process with `SIGKILL`, and no Python code can log that.

`systemctl status shop` shows `Result: oom-kill` or `signal=KILL`, and `journalctl -k` shows the numbers of the kernel. Without a limit in the unit, the kernel chooses a victim on the whole machine. So the killed app isn't always the guilty one.

As a quick measure I set `MemoryMax` and let Uvicorn replace workers after some thousands of requests, with `--limit-max-requests`. Then I look for the cause: too many workers, a large file read completely into memory, a cache without a limit, or a real leak.

If memory is fine, I check who else can stop it: a deploy script, a cron job, a person, or the cloud provider's maintenance.

### Q13. The disk is full and nothing works. What now?

I first find what is big: `df -h`, then `sudo du -xh / --max-depth=2 | sort -h | tail`. The usual suspects are logs, old releases, Docker images, and uploads that should be in object storage.

For quick space I delete old releases, or shrink the journal with `journalctl --vacuum-size=500M`. If I delete a log file that a process still has open, the space is not free until that process reopens it. So for a log I use `truncate -s 0`.

Then I check the damage. A local Postgres stops when it can't write. I never delete files in its data folder to get space.

To prevent it: `SystemMaxUse=` for the journal, logrotate for Nginx, the deploy script keeps only the last five releases, and an alert comes at 80%. Every full disk was visible in a graph for weeks.

### Q14. When is one server no longer enough, and what would you do next?

I look for reasons, not for fashion. There are three good ones: we can't accept the downtime when this machine fails, the load doesn't fit on a reasonable size, or several people deploy and get in each other's way.

Before that, one server goes far. A larger instance is a few minutes of work, and Postgres should already be on a managed service, so that the machine holds nothing that can't be replaced.

The next step is two small servers behind a managed load balancer. That gives real zero-downtime deploys and survives the loss of one. To get there the app must be stateless: no sessions, uploads or scheduled jobs that depend on one machine. That is the actual work.

At this point I'd compare it with a container platform such as ECS or Cloud Run, because it does the same with less to maintain. I would choose Kubernetes only with enough services and people to pay for it.

> [!SENIOR]
> A strong sign of experience is the question "could we rebuild this server today?". If the honest answer is no, fix that first. Treat a server as something you can delete, and test it once.

## Problem solving

### Problem 1: Do three APIs fit on 2 GB?

A server has 2 vCPUs and 2 GB of memory. You want to run three FastAPI services. In a test one worker of each needs 160, 190 and 240 MB under load. Postgres is on a managed service. How many workers do you run, and which limits do you set?

#### Solution

Start with what is not yours: Ubuntu, systemd, Nginx and an agent for monitoring need about 400 MB. Keep another 300 MB free for the page cache, deploys and surprises. About 1.3 GB remain.

| Service | Per worker | With 1 | With 2 |
| --- | --- | --- | --- |
| A | 160 MB | 160 | 320 |
| B | 190 MB | 190 | 380 |
| C | 240 MB | 240 | 480 |
| Total | | 590 MB | 1180 MB |

Two workers each fit, but just barely. During a reload one more worker of a service exists for a moment: up to 240 MB more, so 1420 MB. That is over the budget and eats into the reserve. It works if you never reload two services at the same time.

CPU decides as well. Six workers on two cores don't give more CPU than two. The second worker is there for the reload and for one blocked loop, not for speed.

A sensible answer: two workers for the service that needs clean deploys, one for each of the others, and systemd sockets for those two. That is 590 plus the second worker, so 750 to 830 MB, with real room. Set `MemoryMax` to about 1.5 times the normal use of each service, add 1 GB of swap as an airbag, and write down the next step: 4 GB, when the monitor shows less than 20% free for a week.

### Problem 2: 502 after a reboot

After a kernel update the server restarts. Nginx answers, but every API gives `502`. `systemctl status shop` says `inactive (dead)`, and `systemctl start shop` fixes it. A second service says `failed`, and its log shows that it couldn't resolve the database host name. Explain both and make the next reboot boring.

#### Solution

**The first service was never enabled.** Somebody ran `start` and forgot `enable`. It worked until the first reboot. `systemctl is-enabled shop` answers `disabled`. Fix it with `systemctl enable shop`. This also needs the line `WantedBy=multi-user.target` in the unit.

**The second one started too early.** The network was not ready, the app connected to the database at start-up, failed, and crashed several times. Then systemd reached its start limit and gave up.

Two changes for that one:

- In the unit: `Wants=` and `After=network-online.target`, plus `Restart=always` with `RestartSec=3`, so that five quick failures don't use up the limit.
- In the app: don't die because the database is away for a moment. Create the engine at start, connect at first use, and let the readiness check answer `503` until it works.

**Make it boring.** Reboot on purpose, on a quiet morning, and watch. A reboot that was never tested is an incident that waits for its date. Then add an external check on each public URL, because `systemctl status` on a server that nobody looks at tells nobody anything.

## Recap

- systemd keeps the app running, Nginx is the only door, and the app listens on `127.0.0.1`.
- `start` is for now, `enable` is for the next boot. Test a reboot on purpose.
- Build each release in its own folder, switch a symlink, then reload. Start with `current/.venv/bin/python -m uvicorn`.
- A restart loses requests. A reload with several workers, or a socket held by systemd, almost never does.
- A reload doesn't read a changed environment file. After each deploy check the version, not only the status.
- `502`: no working app behind Nginx. `504`: the app is too slow. `499`: the client left.
- Set `MemoryMax` for each service, and count workers, reloads and neighbours before you choose a server size.
- Certificates are getting shorter. Automate the renewal, and monitor the date from outside.
- Keep nothing on the server that you can't rebuild.
