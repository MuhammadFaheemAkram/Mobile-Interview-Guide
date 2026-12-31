---
title: Container Networking, Storage and Compose
summary: "How a packet reaches a container and why it can skip your firewall, where data really lives, a Compose file for one real server, and logs that don't fill the disk."
level: core
tags: [docker, networking, volumes, compose, logging]
checked: 2026-12-27
---

## Overview

The server has a firewall, and the rule is there. From a laptop in another network, the port should be dead:

```text
server$ sudo ufw status | grep 6379
6379/tcp        DENY        Anywhere

laptop$ printf 'PING\r\n' | nc 198.51.100.1 6379
+PONG
```

Redis answers. No password, open to the internet. The Compose file has `ports: ["6379:6379"]`, and that line did two things that nobody noticed. It published the port on **every** address of the server. And it told Docker to add its own rules, which are checked at a place where the firewall's rules never see the packet.

One Docker host is enough for many products, and it's how most small systems run. But the defaults are made for a laptop: ports open to everyone, logs without a limit, data in places that are easy to lose.

This page covers three questions. How do packets get in, out and between containers? What survives when a container is replaced? And how do you describe the whole thing in one **Compose** file that can stay up for a year?

Interviewers like it because it shows if you've only typed `docker compose up` or also been responsible for what runs afterwards. Typical questions: why can't the API reach `localhost:5432`? Why did the disk fill up? When is Compose no longer enough?

## How it works under the hood

### A bridge and a cable

Each container gets its own network namespace: its own interfaces, routes and ports. Docker connects it with a virtual cable. One end is `eth0` in the container, the other is plugged into a **bridge**, a network switch in software on the host.

```mermaid
flowchart TD
  OUT["Client outside"] --> HOST["Host address, port 8080"]
  HOST -->|rewritten| BR["Bridge 172.19.0.1"]
  BR --> A["api 172.19.0.2:8080"]
  BR --> B["db 172.19.0.3:5432"]
```

- **Out:** the container's private address is replaced by the host's address. This is **NAT**, network address translation, the same as in a home router.
- **In:** nothing can reach a container from outside unless you publish a port. `-p 80:8080` means "host port 80 goes to container port 8080".
- **Between containers** on one network: directly, on the container's own port. Published ports play no role.

That last point answers half of the beginner questions. The API talks to `db:5432`, whatever is written under `ports`.

### Names work only on your own networks

Containers get new addresses when they are replaced, so use names. On a network that you created, Docker runs a small DNS server at `127.0.0.11` inside each container:

```text
$ docker run --rm --network shop alpine:3 nslookup api
Server:    127.0.0.11
Name:      api
Address:   172.19.0.2
```

On the default network, called `bridge`, the same name gives an error:

```text
wget: bad address 'api:8080'
```

It's kept that way for old software. So never use the default network for more than one container. Compose creates a network per project, and there the service name is the host name.

### Why the firewall didn't see it

The kernel has two different paths for a packet. `INPUT` is for programs on the host itself. `FORWARD` is for packets that go on to somewhere else, and a container is somewhere else.

```mermaid
flowchart TD
  P["Packet for port 6379"] --> D{"Docker rule for this port?"}
  D -->|yes| F["Address rewritten, FORWARD path"]
  F --> C["Container"]
  D -->|no| I["INPUT path: ufw rules"]
  I --> H["Program on the host"]
```

Docker's rule rewrites the address before the choice is made. So the packet takes the `FORWARD` path, and `ufw`'s rules on `INPUT` are never asked. I repeated this with a rule that drops everything on `INPUT`: a plain web server on the host was unreachable, and Redis in a container still said `PONG`.

What works:

- **Don't publish** what only other containers need. Best and simplest.
- **Publish on one address:** `127.0.0.1:6379:6379`. In the same test the port was closed from outside and open on the host.
- **A firewall outside the server**, such as a cloud security group. Docker can't change that one.
- **The `DOCKER-USER` chain**, a place where Docker looks at your rules first. There, match the original port with `--ctorigdstport`, because the address is already rewritten.

### Other network modes

| Mode | What it means | Use |
| --- | --- | --- |
| `host` | No separation, the host's own ports | Highest packet rates, network agents |
| `none` | Only loopback | Jobs that need no network |
| `container:x` | Shares the network of another container | Debugging, sidecars |
| `overlay` | One network over several hosts | Docker Swarm |

A Kubernetes Pod is the third row as a principle: its containers share one network namespace and meet on `localhost`.

### Three places for data

| Where | Lives until | Good for |
| --- | --- | --- |
| Writable layer | The container is removed | Nothing you need |
| **Volume** | You delete it by name | Databases, uploads |
| **Bind mount** | It's just a host folder | Source code in development, config files |
| `tmpfs` | The container stops, it's in memory | `/tmp`, secrets |

A volume is a folder too, below `/var/lib/docker/volumes`, but Docker manages it. Two differences cause real bugs:

- An **empty volume is filled** with what the image has at that path. An **empty host folder hides** it. Mount an empty folder on Nginx's web root and the welcome page is gone.
- If the host path of a bind mount doesn't exist, `-v` creates it, as a **folder**, owned by root. So `-v ./app.conf:/etc/app.conf` with a typing error gives your app a folder where it expects a file. The long form `--mount type=bind,...` stops with an error, and I prefer it for that reason.

A new named volume belongs to root when the image has no such folder. An app that runs as user 1000 then gets `Permission denied`. Create the folder with the right owner in the Dockerfile, and a fresh volume takes it over.

### Where the logs go

A container writes to standard output, and a **logging driver** stores it. The default driver, `json-file`, has no limit. A test container that wrote two million short request lines left one file of 248 MB. A busy API writes that much in an hour or two.

With a limit of 10 MB and three files, the same output took 29 MB. The `local` driver has limits by default and a smaller format, and Docker's own documentation recommends it. Set it for all containers in `/etc/docker/daemon.json`:

```json
{
  "log-driver": "local",
  "log-opts": { "max-size": "20m", "max-file": "5" },
  "live-restore": true
}
```

Existing containers keep their old setting until they are created again. A restart isn't enough. `live-restore` lets containers run on while the Docker service itself is updated.

## Code examples

### One server, one file

A clinic's booking API and its database. First the API:

```yaml
name: clinic

services:
  api:
    image: registry.example.com/clinic-api:4f2c9e1
    ports: ["127.0.0.1:8080:8080"]
    environment:
      DATABASE_URL: postgres://app:${DB_PASSWORD:?set it in .env}@db:5432/clinic
    networks: [front, back]
    depends_on:
      db: { condition: service_healthy, restart: true }
    healthcheck:
      test: ["CMD", "node", "-e",
        "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(+!r.ok))"]
      interval: 10s
      timeout: 2s
      start_period: 15s
      start_interval: 1s
    restart: unless-stopped
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    init: true
    mem_limit: 256m
    cpus: 0.5
    pids_limit: 200
    logging: &logs
      driver: local
      options: { max-size: 10m, max-file: "3" }
```

Now the database and the shared parts:

```yaml
  db:
    image: postgres:18
    environment:
      POSTGRES_USER: app
      POSTGRES_DB: clinic
      POSTGRES_PASSWORD: ${DB_PASSWORD:?set it in .env}
    volumes: ["pgdata:/var/lib/postgresql"]
    networks: [back]
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "app", "-d", "clinic"]
      interval: 5s
      timeout: 3s
      retries: 10
      start_period: 30s
      start_interval: 1s
    restart: unless-stopped
    mem_limit: 512m
    shm_size: 128m
    stop_grace_period: 60s
    logging: *logs

networks:
  front:
  back:
    internal: true

volumes:
  pgdata:
```

The lines that people ask about:

- **`${DB_PASSWORD:?...}`** refuses to start without the value. A plain `${DB_PASSWORD}` would only warn and pass on an empty value. Use letters and digits, because the password also stands inside a URL.
- **`back` is `internal`.** Containers there reach each other, but not the internet. A database rarely needs it. From `db`, a connection to the outside ends with `Network is unreachable`.
- **`start_interval`** checks every second during the start, and `interval` takes over later. So the stack is up quickly without checking every second for ever.
- **`shm_size`** gives Postgres more shared memory. Docker's default is 64 MB, and parallel queries can fail with "could not resize shared memory segment".
- **`stop_grace_period`** gives the database a minute for a clean stop instead of ten seconds.

In front of the API stands a proxy that ends TLS. It's the only service that publishes ports 80 and 443 to everyone.

### Start, and wait until it works

```bash
docker compose up -d --wait
docker compose ps
```

```text
NAME            STATUS                    PORTS
clinic-api-1    Up 1 second (healthy)     127.0.0.1:8080->8080/tcp
clinic-db-1     Up 3 seconds (healthy)    5432/tcp
```

`--wait` ends with an error if a service doesn't become healthy. In a deploy script that's the difference between "started" and "works". In the second line, `5432/tcp` without an arrow means that the port isn't published.

`docker compose down` removes containers and networks and keeps the volume. `docker compose down -v` removes the volume too, and with it the database. It doesn't ask, and there's no undo.

### A health check that says yes too early

Look at `-h 127.0.0.1` in the database check. Most examples leave it out. On the first start, the Postgres image starts a temporary server to create users and run your scripts, stops it, and starts the real one. The temporary one listens only on a local socket. I added an init script that sleeps four seconds and asked both ways:

```text
socket                      127.0.0.1
accepting connections       no response
accepting connections       no response
accepting connections       accepting connections
```

Without `-h`, the check is green while the real server isn't there. The API starts, connects and gets "connection refused", but only on a fresh machine, for example in CI.

### Find what eats the disk

```bash
docker system df                     # images, containers, volumes, cache
docker ps -as --format '{{.Names}} {{.Size}}'     # writable layers
sudo du -xh -d1 /var/lib/docker/containers | sort -h | tail -4    # logs
```

Then remove what you understand. `docker image prune` removes images without a name. `docker image prune -a --filter until=168h` also removes every image that no container uses and that is older than a week, which may include the one you wanted for a rollback. `docker builder prune` empties the build cache.

> [!WARNING]
> `docker system prune -a --volumes` on a server deletes every stopped container, then every image and anonymous volume that nothing uses any more. A database that somebody stopped for ten minutes loses its data this way if it had no named volume. Name what you delete.

### Back up the volume

A running database's files change while you copy them. So don't archive the volume of a live Postgres. Ask the database for a dump:

```bash
docker compose exec -T db pg_dump -U app -Fc clinic > "clinic-$(date +%F).dump"
```

Send it to another place, and restore it once a month into an empty container. For uploads and other plain files, a small container that mounts the volume read-only and writes an archive is fine.

## Pitfalls and interview traps

> [!TRAP]
> **`localhost` inside a container.** It means this container. The database on `localhost:5432` is only true on your laptop, where you published the port. Between containers use the service name. To reach a program on the Linux host itself, add `extra_hosts: ["host.docker.internal:host-gateway"]`.

> [!TRAP]
> **"The firewall closes it."** A published port doesn't pass the `INPUT` rules that ufw writes. Test from another network, not on the server itself.

> [!TRAP]
> **`unhealthy` restarts the container.** It doesn't. Docker only marks it. A restart policy reacts when process 1 **ends**. So a frozen process stays frozen. The app must exit when it can't recover, or something outside has to act.

> [!TRAP]
> **Testing the restart policy with `docker kill`.** Docker treats that as your decision and leaves the container stopped. Kill the process instead, with `kill` on the host. From inside the container, `kill -9 1` does nothing.

> [!TRAP]
> **`depends_on` as a guarantee.** It orders the start and nothing else. The database can restart at any time later, and then the API has to reconnect by itself.

## Interview questions

### Q1. How do two containers on the same host talk to each other?

They need a common network that I created, or one from Compose. Docker connects each container to a bridge with a virtual cable, gives it a private address and registers its name in a small DNS server. The API then connects to `db:5432`, with the service name and the port that the database listens on inside.

Published ports aren't involved. They're only for clients outside of Docker.

If it doesn't work, I check in this order. Are both on the same network, with `docker network inspect`? Does the name resolve? The default `bridge` network has no names, a classic trap. Does the server listen on `0.0.0.0` and not on `127.0.0.1`? With `nsenter` or `docker exec` and `ss -tlnp` I see that in a second.

### Q2. What does `-p 8080:80` do exactly, and what is risky about it?

It publishes container port 80 on port 8080 of the host. Docker adds a rule that rewrites the destination address of arriving packets to the container's address, and another one that lets them pass.

The risk is in what I left out. Without an address, it listens on all interfaces of the host, the public one included. And because the packet is forwarded and isn't delivered to the host itself, simple host firewalls such as ufw don't filter it. People have put databases on the internet that way, with a firewall rule that says "deny".

So I publish only what outsiders need, normally one proxy. For access from the host I write `127.0.0.1:8080:80`. And I keep a second wall outside, for example the cloud provider's security group. Then I test from outside.

### Q3. Volume or bind mount?

A volume is storage that Docker manages by name. A bind mount is a folder of the host that I show to the container.

For data in production I take volumes. They don't depend on folders on the server, they're filled from the image when empty, and it's harder to delete them by accident. On Docker Desktop they're also faster than shared folders, because they live inside the Linux VM.

Bind mounts are right when the host owns the files: source code during development, or one config file that I mount read-only.

The typical problems with bind mounts are ownership and hiding. The container writes with its own user id, so files on a Linux host can belong to root. And a host folder covers whatever the image had at that path, which is why `node_modules` disappears when somebody mounts the project folder over `/app`.

### Q4. The disk of a Docker server is full. What do you do?

First I find out who it is. `df -h` for the filesystem, then `docker system df` for images, volumes and build cache, and `du` on `/var/lib/docker/containers` for the logs.

The usual answer is logs. The default driver writes a JSON file without any limit. To get space at once I can empty the file with `truncate -s 0`. I don't delete it, because Docker has it open and the space wouldn't come back.

Then the cause: size limits in `daemon.json`, and the containers created again, since old ones keep their setting. And I ask why the app writes so much.

If it's images, I remove old ones but keep the last versions for a rollback. If it's a writable layer, somebody stores uploads or temporary files in the container. That's a design bug, and it needs a volume or a cleanup.

An alert at 80% belongs to the fix.

### Q5. What is wrong with this Compose file?

```yaml
services:
  api:
    build: .
    ports: ["8080:8080"]
    environment: { DB_HOST: localhost, DB_PASSWORD: secret }
    depends_on: [db]
  db:
    image: postgres:latest
    environment: { POSTGRES_PASSWORD: secret }
    ports: ["5432:5432"]
```

`DB_HOST: localhost` points to the API container itself. It has to be `db`.

The database is published on every interface with a password that's in the repository. No other machine needs it, so I'd remove `ports`, and take the password from a file or variable that isn't committed.

The database has no named volume. The image declares one, so the data goes to an anonymous volume, and after `down` and `up` there's a new, empty one.

`postgres:latest` jumps to a new major version one day, and that version can't read the old data folder.

`depends_on` in the short form waits only until the database process has started. I'd add a health check and `condition: service_healthy`. For a server I'd also add restart policies, memory limits and log limits, and use a built image with a version instead of `build`.

### Q6. How do you make sure the API starts only when the database is ready?

In Compose I give the database a health check, usually `pg_isready`, and the API waits with `condition: service_healthy`. For Postgres I check over TCP with `-h 127.0.0.1`. During the first initialisation the image runs a temporary server that only answers on the local socket, and a check on the socket would say "ready" too early.

Migrations are a separate one-time service, and the API waits until it has completed successfully.

But I'd say clearly that this is comfort for the start. In production the database fails over or restarts while the API runs, and no start order helps. So the app needs connection timeouts, a pool that replaces dead connections, retries with a growing delay, and a health endpoint that tells the truth. If the app can do that, start order hardly matters.

### Q7. When is Docker Compose enough for production, and when not?

It's enough when one server is enough: enough capacity, and the business accepts some minutes of downtime if it fails. Internal tools, an early product, a system with a few hundred users. One file, one command, and everybody understands it. With backups, monitoring and a restart policy it runs for years.

What it doesn't have: a second server that takes over, a rolling update, automatic scaling, and moving work away from a sick machine. `docker compose up` stops the old container and then starts the new one, so a deploy has a gap of seconds.

I'd leave it when an outage of one machine costs more than running a cluster. The next step isn't always Kubernetes. A managed container service such as ECS with Fargate or Cloud Run gives two copies in two zones with much less to learn.

The mistake that I'd avoid is Kubernetes for one API because it might grow one day.

### Q8. How would you deploy with Compose and without downtime?

Compose alone replaces a container, so there's always a short gap. If a few seconds are acceptable, I make the gap safe: the client retries, and the server finishes its open requests on `SIGTERM`.

If not, I need two copies and something in front that knows which one is ready. The simple version is a reverse proxy such as Caddy, Traefik or Nginx and two services, blue and green. I start the new version next to the old one, wait for its health check, switch the proxy, wait until the old one has no more requests, and stop it. That's about thirty lines of script, and the database changes must work with both versions.

At that point I'd ask the honest question: how much of an orchestrator am I writing here? If the script gets a second server or a rollback, I'd stop and use a managed service that has both.

### Q9. Large responses hang inside containers, small ones work. What do you suspect?

The packet size. The **MTU** is the largest packet that a link carries. Docker's bridges use 1500 bytes by default. If the host's own network has less, for example 1450 with a VPN or a cloud overlay, full-size packets are too big further on.

Normally the router answers "too big, send less". If a firewall drops that message, the sender never learns it. Small requests and the TCP handshake work, and everything large hangs until a timeout. A TLS handshake with its certificates is a typical victim.

I'd compare `ip link` on the host and in the container, and test with `ping -M do -s 1422` and larger values to find the limit.

The fix is to give the Docker network the right MTU, with the driver option `com.docker.network.driver.mtu` on the network or `mtu` in the daemon's settings for the default bridge. Then I'd look for the firewall that blocks these ICMP messages.

### Q10. After installing Docker on a server, a colleague can't reach it through the VPN any more. Why?

I'd guess that the addresses overlap. Docker takes private ranges for its networks: `172.17.0.0/16` first, then the next ones, a new one for each Compose project. If the VPN or an office network uses, say, `172.19.0.0/16`, the server now has a more direct route for those addresses. The answer to my colleague goes into a Docker bridge and is lost.

`ip route` shows it: two networks that claim the same range. And it can appear weeks later, when somebody starts one more project and gets the next range.

To repair it at once, I remove or renumber that network. For good, I set `default-address-pools` in `daemon.json` to a range that nobody else uses, with small networks such as `/24`, and I write this range into our address plan.

It's a good example for why the network plan of a company has to include Docker and Kubernetes ranges.

### Q11. You inherit a server with 14 containers, started by hand over three years. No Compose file, no notes. How do you take it over?

Slowly, and backups first. I'd find the state: `docker ps -a`, and for each container `docker inspect`. It shows image, environment, mounts, ports and restart policy. Then which volumes and host folders hold real data, and I back those up and restore them once somewhere else.

Next, I'd write a Compose file from the inspect output, one service at a time, starting with the least important. I start it on a second machine from the backup and compare. Images that exist only on that server get pushed to a registry first, because `docker image prune` would be the end of them.

I'd check for the usual dangers on the way: ports open to the world, logs without limits, no memory limits, old base images.

Then a planned move, service by service, with the old container stopped but not deleted for some days. I'd tell the team from day one that nobody starts anything by hand there now. Without that agreement I'd be chasing a moving target.

## Problem solving

### Problem 1: The upload that was there yesterday

Users of a school app upload photos. They're stored in `/app/uploads`. After each deploy, all photos from before are gone. A colleague adds `volumes: ["./uploads:/app/uploads"]`. Now uploads fail with `EACCES: permission denied`. The image ends with `USER 1000`. Explain both effects and propose something that lasts.

#### Solution

First effect: without a volume, the photos were in the writable layer of the container. A deploy creates a new container with a new, empty layer.

Second effect: `./uploads` didn't exist on the server, so Docker created it, owned by root. The app is user 1000 and can't write there.

The quick repair is to give the folder to that user, once, on the server:

```bash
sudo chown 1000:1000 uploads
```

A named volume is a bit better. If the Dockerfile creates the folder with the right owner, a new volume takes the owner over:

```dockerfile
RUN mkdir -p /app/uploads && chown 1000:1000 /app/uploads
USER 1000
VOLUME /app/uploads
```

What lasts is object storage. With files on one server's disk, you can't start a second copy of the API, a lost server loses the photos, and the backup is your job. With S3 or similar, the API only signs upload addresses, and the container has no state at all. I'd do the quick repair today, move old files with a small script, and plan the change for this month.

### Problem 2: Read the evidence

An API container restarts every few minutes. You get this:

```text
$ docker inspect -f '{{.State.ExitCode}} {{.RestartCount}}' api
1 212
$ docker logs --tail 3 api
Error: connect ECONNREFUSED 127.0.0.1:5432
$ docker inspect -f '{{json .NetworkSettings.Networks}}' api | jq 'keys'
["bridge"]
```

The database container `db` runs and is healthy, on the network `clinic_back`. What's wrong, how many mistakes are there, and what do you type?

#### Solution

There are two mistakes, and fixing one shows the next.

The address is `127.0.0.1`, so the API looks for the database in its own container. Exit code 1 and the message agree: nobody killed it, the app gave up.

The second is hidden: the API is on the default `bridge`, and `db` is on another network. Even with the right name it would fail, now with a DNS error, because the default network has no names and there's no path.

It looks like a container that was started by hand and not by Compose. To confirm with little risk, test the name from a throwaway container on the right network. Don't repair the old one with `docker network connect`: while it is restarting, that command can fail.

```bash
docker run --rm --network clinic_back postgres:18 pg_isready -h db
```

If it says `accepting connections`, start the API through Compose with `db` in its configuration, and remove the hand-made container.

And 212 restarts without anybody noticing is a third finding. Alert on the restart count.

## Recap

- Containers on one network use names and the inner port. `ports` is only for the outside.
- A published port listens on all addresses and passes by ufw. Don't publish, or publish on `127.0.0.1`.
- Names don't work on the default bridge. Create a network or use Compose.
- The writable layer dies with the container. Databases need a named volume and a tested dump.
- Empty volumes are filled from the image, empty host folders hide it, missing ones are created by root.
- Set log limits before the first deploy. Old containers keep the old setting.
- `unhealthy` is a label, not an action. Restart policies react to the end of process 1.
- Compose is fine for one server. When one server isn't enough, look at a managed container service first.
