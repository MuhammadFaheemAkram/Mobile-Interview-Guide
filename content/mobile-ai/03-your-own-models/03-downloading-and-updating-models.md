---
title: "Downloading and Updating Models"
summary: "Getting a file of hundreds of megabytes onto a phone and replacing it later: Apple's asset packs, Play's AI packs or your own server, safe resuming, hash and signature, disk space, app and model that must match, and the way back."
level: senior
tags: [ai, on-device, downloads, background-assets, play, updates]
checked: 2026-12-31
---

## Overview

A van that does hearing tests in villages works without a network, so its app brings its own small language model. Before the tour, one tablet starts the download, pauses at lunch and resumes in the afternoon. It ends with exactly the right number of bytes. The model loads and writes nonsense.

```text
11:50  GET /model-latest      400,000,000 bytes, then pause
13:05  team trains again and uploads to the same address
14:20  GET /model-latest      Range: bytes=400000000-
       206 Partial Content    586,000,000 bytes: complete
```

The first two thirds belong to the old model, the rest to the new one. No request failed, the size is right, and an error handler has nothing to handle. One header on the second request would have prevented it, and one comparison after the download would have found it.

A model is the biggest thing your app ever downloads, and unlike a picture you can't see that it's broken. **Delivery** covers all of it: the offer to the user, the download, the check, the storage, the update and the way back.

Interviewers ask:

- Where do you host the model, and why not in the app itself?
- How do you update it without a moment in which the feature is gone?
- What happens when an old app meets a new model?

## How it works under the hood

### Why not simply in the app?

Then everybody carries the size, also people who never open the feature. Offer the download on the screen that introduces it.

A small classic model of 5 MB is a different case. Put it into the app.

### Three ways to deliver

| Way | Strong | Weak |
| --- | --- | --- |
| Apple-hosted asset packs | Free hosting, system does the download | Apple only, updates come by themselves |
| Play for On-device AI (AI packs) | Free, picks a variant by device | Android only, beta, tied to an app release |
| Your own server (CDN) | One way for both, full control | You build and pay for everything |

**Apple.** Background Assets can host up to 200 GB and 200 packs for an app (December 2026). A pack is **essential**, **prefetch** or **on demand**. An essential pack belongs to the installation and its progress bar. A prefetch pack starts there and may continue in the background. The last kind comes when your code asks. For a language model that's optional, take on demand.

**Google.** An **AI pack** travels in the app bundle, but outside the base app: at install, soon after it, or on demand. One pack may have up to 1.5 GB compressed, and one version of the app 4 GB in total. You can offer different packs by memory or chip. The page still said beta in December 2026.

**Your own server** is right when both platforms must get the same file on the same day, when enterprise devices have no store, or when you want to replace a model within an hour.

A public model hub is fine for a prototype. In a product, somebody else can then delete, rename or limit your file.

### The price of your own server

Suppose 586 MB, 200,000 downloads and 0.02 euros per gigabyte:

```text
586 MB x 200,000  =  117,200 GB
117,200 GB x 0.02 =  2,344 euros for ONE version
```

So a new version needs a reason.

### The manifest: small file, big decision

The app never asks for "the latest model". It asks for a **manifest**, a small list that says which files exist and for whom:

```json
{
  "id": "forms", "version": 7, "contract": 3,
  "url": "https://cdn.example.com/forms/7/model.litertlm",
  "bytes": 586000000,
  "sha256": "9f2c...",
  "min_ram_mb": 5500,
  "blocked": [5]
}
```

Three rules make it work:

- **The address contains the version, and a file never changes.** The mixed file from the opening can't happen then.
- **The hash finds broken files.** SHA-256 turns the whole file into 32 bytes. One wrong bit gives another result.
- **The signature finds changed files.** A hash from the same server is no protection against somebody who controls that server, because they change both. So sign the manifest with a private key that isn't on the server, and put the public key into the app.

With Apple's and Google's packs, the store handles transport and signing. A manifest is still useful for `contract` and `blocked`.

### From offer to ready

```mermaid
stateDiagram-v2
  [*] --> Offered
  Offered --> Loading: user says yes
  Loading --> Waiting: no free network
  Waiting --> Loading: network is back
  Loading --> Checking: all bytes here
  Checking --> Offered: wrong hash
  Checking --> Preparing: hash is right
  Preparing --> Ready: first load worked
```

Two states are often forgotten. **Waiting** isn't an error: "Continues on Wi-Fi". And **Preparing** is real work. Core AI prepares a model for the exact chip on first use, and other runtimes build a cache. If the bar stands at 100 percent for a minute, people close the app.

Write to a file with another name, such as `model.part`, and rename it only after the check. Renaming inside one folder is a single step for the file system. So the final name means "complete and checked", also after a crash.

### Space on the disk

The app needs more room than the download. During an update, three things can exist together: the old model, the new file, and a prepared copy of the new one. With 586 MB each, that's 1.8 GB for a feature that the button calls "600 MB".

Ask the system before you start. On iOS there is `volumeAvailableCapacityForImportantUsageKey` for something the user asked for. On Android, `getAllocatableBytes()` includes space that the system can win back from other apps' caches, and `allocateBytes()` reserves it.

If only one copy fits, tell the user and let them choose: delete the old model first and be without the feature for a while, or update later.

### Two versions, one switch

An update is never "overwrite the file". The old model may be open at this moment, and the new one may not even load on this phone.

1. Download the new version next to the old one, and check it.
2. Prepare it and run one short test question with a known form of the answer.
3. Change the pointer: "current is 7". That's a small value on disk.
4. New sessions use 7. A session that's still open keeps 6.
5. Delete 6 after 7 has worked for a few days, or at once if space is short.

Going back is then step 3 with another number. And if version 7 turns out bad for everybody, add it to `blocked`. Each app reads the manifest, moves the pointer back or shows the version without a model.

### App and model must match

A model isn't only a file. The prompt, the chat template, the names of the fields and the limits around it belong together. A new model may write `"unit": "dB"` where the old one wrote `"dB HL"`, and an app from last spring doesn't know it.

Give this agreement a number, the **contract**. The app says "I understand contract 3", the manifest offers a model for it. A better model with the same contract may go to all apps. A changed one gets a new number and only reaches apps that know it.

How that looks depends on the way of delivery:

- **AI packs** come with a release of the app, so app and pack match. The price: a new model needs a new release.
- **Apple's packs** aren't tied to a build. One version of a pack is live in the App Store, and **every** installed version of your app gets it, the oldest too. The system replaces downloaded packs in the background, so the switch from above isn't in your hands. Give each contract its own pack id, `forms-c3` and `forms-c4`, and leave the old pack in place while old apps are alive.
- **Your own server** does exactly what your manifest says.

> [!SENIOR]
> Old apps don't disappear. If 6 percent of users are on versions older than a year, contract 2 must stay downloadable, or those apps need a dignified end: "Please update to use this feature". Decide that when you publish contract 3, and write down who may delete the old file and when.

### What the system deletes

Ask at **every** start whether the model is there. A flag "downloaded = true" lies sooner or later:

- Android may delete files in the cache folder when space is short. A model that the user waited for belongs in the app's files folder.
- Google says not to remember the path of an AI pack between launches, because an update can change it.
- Apple's system keeps asset packs until your app removes them. So deleting is **your** job.
- A copy prepared by Core AI becomes invalid with **each** system update. Under its default policy, the system may also remove it when space is short. If you deleted the original, an offline user then has nothing.

Leave the model out of the backup. On a new phone, the app then offers the download again, whatever the restored settings say.

### Mobile data and consent

The user should decide with three facts: the size, the need for Wi-Fi, and how to delete it. "Download (586 MB, on Wi-Fi). You can remove it in Settings." If your app can't work at first launch without the download, Apple's review guideline 4.2.3 demands the size and a question before it starts (read on 31 December 2026).

Play waits by itself when a pack is larger than 200 MB and there's no Wi-Fi, until the user agrees in a dialog or Wi-Fi returns (December 2026). With your own download on iOS, set `allowsExpensiveNetworkAccess` and `allowsConstrainedNetworkAccess` to false and `waitsForConnectivity` to true. "Constrained" is the Low Data Mode that the user switched on. That's a wish, so respect it.

Wi-Fi isn't always free: it can be the hotspot of another phone. So ask for "not expensive" or "unmetered", and not for the kind of radio.

> [!NOTE]
> **Coming from mobile or backend:** a database migration has the same shape. Old clients live on, you add before you remove, and you plan the way back first.

## Code examples

### The mixed file, and the header that prevents it

A small server that supports ranges and `If-Range`. Two "models" of 3 MB stand in for real ones.

```python run=dl
import hashlib, random, threading, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

def model(version):
    return random.Random(version).randbytes(3_000_000)

class Files(BaseHTTPRequestHandler):
    current = model(1)

    def do_GET(self):
        body = Files.current
        tag = '"' + hashlib.sha256(body).hexdigest()[:12] + '"'
        wanted = self.headers.get("Range")          # "bytes=2000000-"
        same = self.headers.get("If-Range", tag) == tag
        start = int(wanted[6:-1]) if wanted and same else 0
        self.send_response(206 if start else 200)
        self.send_header("ETag", tag)
        self.end_headers()
        self.wfile.write(body[start:])

    def log_message(self, *args):
        pass
```

The client stops after 2 MB. Before it goes on, the file on the server is replaced.

```python run=dl
server = HTTPServer(("127.0.0.1", 0), Files)
threading.Thread(target=server.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{server.server_port}/model-latest"
direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))

def get(headers={}):
    with direct.open(urllib.request.Request(URL, headers=headers)) as reply:
        return reply.status, reply.headers["ETag"], reply.read()

def sha(data):
    return hashlib.sha256(data).hexdigest()

_, tag, data = get()
part = data[:2_000_000]                    # paused here
Files.current = model(2)                   # same address, new file

status, _, rest = get({"Range": "bytes=2000000-"})
mixed = part + rest
print(status, len(mixed), sha(mixed) in (sha(model(1)), sha(model(2))))

status, _, body = get({"Range": "bytes=2000000-", "If-Range": tag})
print(status, len(body), sha(body) == sha(model(2)))
```

```text output
206 3000000 False
200 3000000 True
```

The first try has the right size and is neither of the two models. `If-Range` says "continue only if this is still the file with this ETag". The server answers 200 and sends everything from the start, so the client must throw the part away. A client that still appends has the next bug.

Apple's `URLSessionDownloadTask` does this for you: it resumes only if the file hasn't changed, and needs an `ETag` or `Last-Modified` header and support for ranges. Check that your CDN sends them, or each pause means a start from zero.

### May this phone have this version?

Keep the decision free of platform code and test it with a table.

```python run=choose
def choose(m, app_contracts, ram_mb, free_mb, installed):
    if m["version"] in m["blocked"]:
        return "none: version is blocked"
    if m["contract"] not in app_contracts:
        return "none: app must be updated"
    if ram_mb < m["min_ram_mb"]:
        return "none: phone not supported"
    if installed == m["version"]:
        return "up to date"
    if free_mb < 2 * m["mb"] + 200:            # file, prepared copy, air
        return "ask user: not enough space"
    return "offer update" if installed else "offer download"

forms = dict(version=7, contract=3, mb=586, min_ram_mb=5500, blocked=[5])
print(choose(forms, {2, 3}, 7600, 9000, None))   # -> offer download
print(choose(forms, {2, 3}, 7600, 9000, 6))      # -> offer update
print(choose(forms, {2, 3}, 7600, 1100, 6))      # -> ask user: not enough space
print(choose(forms, {2}, 7600, 9000, 6))         # -> none: app must be updated
print(choose(forms | {"blocked": [7]}, {3}, 7600, 9000, 7))
# -> none: version is blocked
```

"None" doesn't mean "delete the old one". An app with contract 2 keeps its working model.

### With the stores

The Swift parts follow Apple's documentation of December 2026 and were only compiled. The project also needs the downloader extension from Xcode's template. `ensureLocalAvailability` returns quickly if the pack is there, and otherwise downloads and waits.

```swift
import BackgroundAssets

func prepareModel() async throws {
    let manager = AssetPackManager.shared
    let pack = try await manager.assetPack(withID: "forms-c3")
    try await manager.ensureLocalAvailability(of: pack)
}

func deleteModel() async throws {
    try await AssetPackManager.shared.remove(assetPackWithID: "forms-c3")
}
```

If your app needs iOS 27 anyway, Xcode calls `manager.assetPack(withID:)` deprecated. The new way goes through the manifest: `try await manager.manifest.assetPack(withID:)` returns nil for a pack that it doesn't know.

Progress comes from `statusUpdates(forAssetPackWithID:)`. Since iOS 26.4, a second version of the method takes `requireLatestVersion`. With `true`, it waits for an update first. Don't do that at the moment when somebody opens the feature without a network.

On Android, `AiPackManager` has `fetch`, `getPackStates`, `getPackLocation` and `removePack`. The states include `WAITING_FOR_WIFI` and `REQUIRES_USER_CONFIRMATION`. For both, `showConfirmationDialog` asks the user. `getPackLocation` gives null when the pack isn't there, and that isn't an error: show the offer again.

## Pitfalls and interview traps

> [!TRAP]
> **An address like `model-latest`.** A file that changes under the same address mixes with half-finished downloads and with caches on the way. Put the version into the address and never replace a file.

> [!TRAP]
> **Checking only the size.** The mixed file has the right size. Compare the SHA-256 with the one from a signed manifest, and only then give the file its final name.

> [!TRAP]
> **Changing a model in an Apple-hosted pack "for the new app version".** Old app versions get it too. Test the pack with them, or use a new pack id.

## Interview questions

### Q1. How do you deliver a 600 MB model to a mobile app?

Not inside the app package, because then everybody pays for it at each update. I offer it on the screen where the feature is introduced, with the size, and download it only after a yes.

For the delivery I have three choices. Apple's Background Assets and Play's AI packs are free and the system does the download. My own CDN works the same on both platforms and lets me replace a model at any time, but I build the resuming, the checks and the cleaning up.

Whatever I choose, the steps are the same: check space, download to a temporary name, compare the hash, rename, prepare the model for the device, run one test question, and only then mark it as ready. The feature must also work without the model, because many users will never download it.

### Q2. How do you make a large download resumable, and what can go wrong?

HTTP has ranges for this: the client asks for the bytes from the place where it stopped. The danger is that the file changed in between. Then you glue two versions together. The size may even be right.

So I send `If-Range` with the ETag of the first response. If the file is still the same, the server answers 206 with the rest. If not, it answers 200 with the whole file, and I throw my part away.

Better still, the address contains the version, and files never change. At the end I compare a SHA-256 of the whole file with the manifest.

### Q3. Why do you need a signature if you already have TLS and a hash?

They protect against different things. TLS protects the way: nobody between server and phone can change the file. The hash finds damage: a broken or mixed file.

Neither helps if somebody can write to the bucket or the CDN account. They replace the model and the hash next to it, and TLS delivers both safely.

So I sign the manifest, which contains the hash. The private key lives in the build system or a key service, not on the file server. The public key is in the app. A changed model then has the wrong hash, and a changed manifest has a wrong signature.

One hole remains: somebody can serve last year's manifest, whose signature is still valid. So the manifest has a serial number that only rises, and the app refuses one that's older than the last it saw. Going back to an old model is then a **new** manifest.

### Q4. How do you update a model without a gap?

Two versions side by side and one pointer. The new file is downloaded next to the old one, checked, prepared and tested with one short question. Then I change the value "current version". New sessions use the new model, and an open one keeps the old until it ends.

I delete the old one only when the new one has worked on this phone for some days. If it fails, the pointer goes back.

The cost is space. If there isn't room for both, I ask whether to remove the old one first.

### Q5. What is wrong with this update code?

```python
def update(url, path):
    data = http_get(url)          # 586 MB
    open(path, "wb").write(data)
    settings["model_ready"] = True
```

It holds the whole file in memory, so a phone may end the app before it writes a byte. Downloads go to disk in pieces, best by the system's download service, which continues while the app is closed.

It opens the old model's path for writing. From this moment, the old model is gone. If the app is ended in the middle, there's half a file under the final name, and `model_ready` may still be true from the last time.

There's no check of the content, and a full disk isn't handled.

I'd write to a temporary name, compare the hash, rename, test the load and then change the pointer. And "ready" isn't a stored flag. It's the answer to "is the checked file there now?".

### Q6. How do you handle an old app version and a new model?

With a number for the agreement between them. The prompt, the field names, the chat template and the limits form a contract. The app knows which contracts it understands, and each model declares one.

A better model with the same contract goes to everybody. If the output changes, the number goes up, and old apps keep getting the last model of their contract.

Play's AI packs solve part of this, because a pack belongs to a release of the app. Apple's live asset pack goes to every version of the app, so I use a separate pack id for each contract. On my own server, the manifest decides.

I also watch how many users are on each contract. Below an agreed limit, the old one gets an end date and the app asks for an update.

### Q7. The app says the model is installed, but the feature fails. What could have happened?

The flag and the disk disagree. Several normal events cause that. The file was in the cache folder and the system deleted it to win space. The user moved to a new phone, and the settings were restored but not the file. A pack's path changed with an app update. Or a copy prepared for the old system version became invalid after a system update.

So I don't store "installed". At start, or when the feature opens, I ask: is the file there, with the expected size, and does the runtime accept it? A full hash each time is too slow for hundreds of megabytes, so I do that once after the download.

### Q8. (Senior) The new model was released this morning and produces wrong values. What do you do?

First stop the spread: I mark the version as blocked in the manifest. New downloads get the previous one. Apps that already have the new version read the manifest at the next start and go back to the old model if it's still there. That's why I keep it for some days. The others show the version without a model. In an Apple-hosted pack, I submit the old content as a new version, and until it's live the app must refuse the bad one itself.

If the values are dangerous, I switch the feature off with the remote flag. That's faster than any download.

Then who is affected? Every saved result carries the model version, so I can list them, and the user can be asked to check those entries.

Afterwards I ask why it got out. Which case was missing in the test set, and why did it go to everybody at once? The next model starts with 5 percent, and somebody looks at the number of corrections by users before it grows.

### Q9. (Senior) Apple's and Google's delivery, or your own CDN: how do you decide?

I look at four things. **Speed of change:** a pack at Google needs a release of the app, my own server doesn't. If I must be able to replace a model within hours, that matters. **Same on both platforms:** with a CDN there's one file, one manifest and one set of tests. **Work:** the stores take over transport, hosting, compression and background downloads. **Reach:** company devices without a store can only use my server.

For most apps I'd start with the stores and an own small manifest for contract and blocking. If the app hides the delivery behind a small interface, moving to a CDN later is possible.

### Q10. (Senior) Only 48 percent of started model downloads finish. How do you find out why?

I log each step without personal data: offered, accepted, started, paused with reason, bytes complete, check passed, prepared, first answer. Then I look for the step where people disappear, split by network, free space, device type and size.

Typical findings: the download only runs while the app is open, and people leave. Or it waits for Wi-Fi, and nobody told them. Or it reaches 100 percent and then prepares for a minute without a text. Or the disk is full at the end, because only the size of the file was checked.

I'd also test the resuming. If each pause starts from zero, users with a weak network never finish.

## Problem solving

### Problem 1: Plan the space

A phone has 1,500 MB free. Version 6 of the model (586 MB) and its prepared copy (assume the same size) are installed. Version 7 has the same size. You want 200 MB to remain free. Can you update without a gap? If not, what are the choices?

#### Solution

```python run
free, size, reserve = 1500, 586, 200
side_by_side = 2 * size                    # new file and its prepared copy
print("left after download:", free - size)
print("left after preparing:", free - side_by_side)
print("enough:", free - side_by_side >= reserve)
print("after deleting v6 file first:", free + size - side_by_side)
```

```text output
left after download: 914
left after preparing: 328
enough: True
after deleting v6 file first: 914
```

It fits, with 328 MB left. Check again right before preparing, not only at the start.

With 1,300 MB free, it would leave 128 MB, too little. Then there are two honest choices. Delete the original file of version 6 and keep only its prepared copy, if your runtime can load it without the original (Core AI can, with a persistent cache entry and a saved bookmark). Or ask the user: update now with a short time without the feature, or later.

## Recap

- Offer the model where the feature is introduced, with size and a way to delete it.
- Apple's asset packs, Play's AI packs or your own server: the steps after the download are the same.
- Put the version into the address, and never change a file. Resume with `If-Range`.
- A hash finds damage, a signature finds tampering. Rename the file only after the check.
- Update with two versions and a pointer. Going back means changing a number.
- App and model share a contract with a number. Old apps keep getting a model that they understand.
- Ask at each start whether the model is there.
- Respect Low Data Mode, and call waiting "waiting", not "error".
