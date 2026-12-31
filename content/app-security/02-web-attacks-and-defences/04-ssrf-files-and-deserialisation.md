---
title: "SSRF, Files and Deserialisation"
summary: "Links, file names, archives, XML, images and stored objects that make your server fetch, overwrite or run something, with fixes that hold and a sandbox for the parsers you can't trust."
level: senior
tags: [ssrf, path-traversal, file-upload, xxe, deserialisation, sandboxing]
checked: 2026-12-27
---

## Overview

A security review asks: "Does any endpoint accept a URL?" The team answers no, and that's true. Two days later, an internal status server that only listens on `127.0.0.1` has this in its log:

```text
"GET /status HTTP/1.1" 200 - | WeasyPrint 70.0
```

WeasyPrint is the library that turns the shop's invoices into PDF files. One customer had written this into the field "delivery note":

```text
Ring twice. <img src="http://127.0.0.1:9100/status">
```

The note went into the invoice's HTML. The PDF library did what a browser does: it saw an image and fetched it. The request came from **inside** the server, where no firewall was in the way.

This page is about data that makes your server **do** something: open a connection, write a file, unpack an archive, build an object. The input is a document, and a complicated parser reads it.

Interviewers ask where a server can be made to send requests, why a check of the URL isn't enough, what can go wrong with an upload, and how you'd run a converter that you don't trust.

## How it works under the hood

### SSRF: borrowing your server's position

**Server-side request forgery (SSRF)** means that a stranger chooses where your server sends a request. The value is in the **position**. Your server can reach the admin port, the search cluster, other teams' services without login, and the cloud's metadata address.

In the OWASP Top 10 of 2025, SSRF no longer has its own number. It's part of A01, Broken Access Control. That fits: the server uses its own access for somebody else.

The obvious places are "import from URL" and webhooks. The less obvious ones are more interesting in a review:

- HTML to PDF, and office documents with linked pictures
- SVG and XML files, which can name other files
- Link previews in a chat
- Login settings of a business customer: the address of their identity provider
- A redirect: you checked the first address, and the answer points to a second one

### The metadata address

On a cloud server, `169.254.169.254` answers questions about the machine. On AWS it also hands out the temporary credentials of the server's role. So one forged `GET` could once turn into access to the cloud account.

The second version of the service (IMDSv2) changes the conversation. The client must first send a `PUT` with a special header and gets a token. Then it sends the token in a header with each `GET`. An image tag or a simple URL field can only cause a plain `GET` with no headers of its own, so it gets `401`.

Most new AWS launches require it, but older servers may still answer the old way. Google's and Azure's services ask for a fixed header for the same reason. Treat this as a second wall. It doesn't protect your own internal services at all.

### Why checking the URL text fails

Suppose that you refuse `localhost` and `127.0.0.1`. The name `img.example.com` can point to `127.0.0.1` in DNS. The address can be written as `[::ffff:127.0.0.1]`. And if you look up the name, check it, and then give the **name** to the HTTP client, the client asks DNS again and can get a second, different answer. That last one is called **DNS rebinding**.

So check at the last moment: the address is known, and the connection is about to open.

```mermaid
flowchart TD
  A["Address from a user"] --> B{"Known partner?"}
  B -->|yes| C["Fixed host from your list"]
  B -->|any site| D["Separate fetch service"]
  D --> E["Check the IP at connect"]
  E --> F["Network without internal routes"]
  C --> G["Limits: time, size, type"]
  F --> G
```

### Files: three different questions

An upload mixes up three things that need three answers.

1. **Where does it land?** The client's file name is text from a stranger. `../notes.txt` is a **path traversal**: it leaves your folder.
2. **What is it?** The `Content-Type` header and the file extension are claims by the sender. Only decoding tells you.
3. **How does it go out again?** A file that you serve from your own domain runs with your origin if the browser treats it as HTML or SVG. Then it's stored XSS. And in a folder where the server runs scripts, such as PHP, an uploaded script is run.

### Archives, XML and pictures: small in, large out

A **zip bomb** is a small archive that unpacks to gigabytes. In a local test, 58 KB of zip became 60 MB, with nothing more than zeros. Pictures do the same: a PNG file of 10 KB with 9,000 × 9,000 pixels needs 243 MB as RGB in memory.

XML has its own version. A document can define **entities**, which are names for text, and an entity can point to a file or a URL. If the parser follows it, the file's content appears in the document. That's **XXE** (XML external entity).

### Deserialisation: when data names code

**Deserialising** builds an object again from bytes. Formats such as JSON hold only values. Formats such as Java serialisation, Python's `pickle` or PHP's `serialize` hold **class names** as well, and while loading they run code of these classes.

So the sender chooses which of your classes come to life. With enough libraries in the project, somebody can combine ordinary classes into something that starts a program.

This still happens. In December 2025, React Server Components had such a hole (CVE-2025-55182, called React2Shell). The server decoded a request in an unsafe way, and one request without a login could run code. Apps were affected even if their authors had written no server function at all.

## Code examples

### The invoice: two fixes, both needed

```python
from html import escape
from weasyprint import HTML
from weasyprint.urls import URLFetcher

only_inline = URLFetcher(allowed_protocols={"data"})

def invoice_pdf(number: int, note: str) -> bytes:
    page = f"<h1>Invoice {number}</h1><p>{escape(note)}</p>"
    return HTML(string=page, url_fetcher=only_inline).write_pdf()
```

`escape` repairs the cause: the note is text now, not HTML. The fetcher repairs the class: whatever gets into the page later, this process fetches nothing. Your logo goes in as a `data:` address.

The test starts a tiny server on `127.0.0.1`, puts its address into the note, and checks that the server was **never called**. Looking at the PDF isn't enough, because a failed image leaves no trace there.

### A client that can't connect inwards

In Go, a dialer has a hook that runs after DNS, for each connection, with the real address:

```go
func isPublic(ip netip.Addr) bool {
	ip = ip.Unmap() // ::ffff:127.0.0.1 is 127.0.0.1
	if !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, p := range refused { // 0.0.0.0/8, 100.64.0.0/10, 64:ff9b::/96 ...
		if p.Contains(ip) {
			return false
		}
	}
	return true
}

func onlyPublic(network, address string, _ syscall.RawConn) error {
	target, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	if !isPublic(target.Addr()) || target.Port() != 443 {
		return fmt.Errorf("refused address %s", target)
	}
	return nil
}
```

```go
dialer := &net.Dialer{Timeout: 3 * time.Second, Control: onlyPublic}
client := &http.Client{
	Timeout: 10 * time.Second,
	Transport: &http.Transport{Proxy: nil, DialContext: dialer.DialContext},
}
```

```text
Get "https://localhost/x": dial tcp 127.0.0.1:443: refused address 127.0.0.1:443
```

Each redirect opens a new connection and passes the same hook. A second DNS answer passes it as well. The list `refused` is there because "private" in the library doesn't include everything, for example `100.64.0.0/10`, which cloud providers use inside.

Test `isPublic` with a table of addresses, among them `169.254.169.254`, `::1` and `::ffff:10.0.0.5`. The Python version of this check, with a pinned address, is in the API Security topic of the Python track.

> [!SENIOR]
> Code like this is the second-best place. A separate fetch service in a network without routes to internal addresses still holds when somebody adds a library that fetches things by itself, like the PDF one did. If that network goes out through a proxy, the **proxy** must check the target: your hook sees only the proxy's own address.

### Paths: let the operating system hold the border

A common check joins the path and compares the beginning: `strings.HasPrefix(p, "/srv/reports")`. Next to it, what `os.Root` says about the same names:

```text
name                        text check    os.Root
may.txt                     allowed       ok
../reports-staff/pay.txt    allowed       path escapes from parent
link.txt (symbolic link)    allowed       path escapes from parent
```

`/srv/reports-staff` begins with `/srv/reports` too. And a symbolic link looks harmless as text. Go has a better tool, `os.Root` (since 1.24, its `ReadFile` since 1.25):

```go
root, err := os.OpenRoot("/srv/reports")
if err != nil {
	return err
}
defer root.Close()
data, err := root.ReadFile(name)
```

Every step is checked while the file is opened, so there's no gap between check and use. In other languages: resolve the full path first, then ask whether it lies **inside** the folder, as path parts and not as text.

The best fix has no name from the client at all. The database row holds a key that you made, and the client sends an id.

### Zip slip

An archive contains file names, and those are a stranger's text too. This loop is in many code bases:

```python
for entry in archive.infolist():
    target = folder / entry.filename
    target.write_bytes(archive.read(entry))
```

An entry called `../notes.txt` overwrote a `notes.txt` next to the folder. That's **zip slip**. Python's own `extractall` drops the `..`, and since Python 3.14 `tarfile` refuses such an entry by default. A loop of your own does neither. If you need one, it has to check the path and count the bytes:

```python
MAX_FILES, MAX_BYTES = 1_000, 50_000_000

def unpack(archive, target: Path) -> int:
    target = target.resolve()
    total = 0
    with zipfile.ZipFile(archive) as z:
        entries = [e for e in z.infolist() if not e.is_dir()]
        if len(entries) > MAX_FILES:
            raise ValueError("too many files")
        for entry in entries:
            path = (target / entry.filename).resolve()
            if not path.is_relative_to(target):
                raise ValueError(f"outside the folder: {entry.filename}")
            path.parent.mkdir(parents=True, exist_ok=True)
            with z.open(entry) as source, path.open("xb") as out:
                while chunk := source.read(64 * 1024):
                    total += len(chunk)
                    if total > MAX_BYTES:
                        raise ValueError("too large when unpacked")
                    out.write(chunk)
    return total
```

It counts what really comes out, because the size in the archive's header is again a claim. Give it a new, empty folder and delete the folder when it fails.

### Pictures: decode, shrink, write new

```python
Image.MAX_IMAGE_PIXELS = 40_000_000

def clean_photo(data: bytes) -> bytes:
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"]) as image:
        if image.width * image.height > 40_000_000:
            raise ValueError("too many pixels")
        image = ImageOps.exif_transpose(image).convert("RGB")
        image.thumbnail((2048, 2048))
        image.info.clear()  # or a JPEG comment is copied
        out = io.BytesIO()
        image.save(out, "JPEG", quality=85)
        return out.getvalue()
```

`Image.open` reads only the header, so the pixel check happens before the memory is used. The check is written out, since Pillow only **warns** at its own limit and raises an error at twice the limit.

An SVG sent as `photo.jpg` fails. The new file has none of the old metadata, so the GPS position is gone.

### Serving what users uploaded

```http
Content-Type: application/octet-stream
Content-Disposition: attachment; filename="report.html"
X-Content-Type-Options: nosniff
Content-Security-Policy: sandbox; default-src 'none'
```

The browser downloads the file and doesn't show it. `nosniff` forbids it to guess another type. Best of all is a separate domain for user files, so that a mistake doesn't have your origin.

Test the header that leaves the server, not your code. In Express 5, set the type first and then call `res.attachment('report.html')`, and the response says `text/html`: `attachment` takes the type from the file name. The right order is `attachment` first, then the type.

### XML: switch the feature off

Java's standard parser still follows external entities by default. In Kotlin, with a temporary file as the "secret":

```kotlin
fun safeFactory() = DocumentBuilderFactory.newInstance().apply {
    setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
    isXIncludeAware = false
    isExpandEntityReferences = false
}
```

```text
input:    <!DOCTYPE o [<!ENTITY n SYSTEM "file:///tmp/wc.txt">]>
          <order><note>&n;</note></order>
default:  note = only on this server
safe:     DOCTYPE is disallowed when the feature "..." set to true.
```

### Old Java objects: an allow list

If you can't replace Java serialisation today, at least say which classes may appear:

```kotlin
fun readCart(data: ByteArray): Cart =
    ObjectInputStream(data.inputStream()).use { input ->
        input.setObjectInputFilter(
            ObjectInputFilter.Config.createFilter(
                "Cart;java.util.ArrayList;java.lang.Object;maxdepth=4;maxbytes=65536;!*"
            )
        )
        input.readObject() as Cart
    }
```

Without the filter, an object of a different class ran its own `readObject` code **before** the cast failed with a `ClassCastException`. With it, the answer is `filter status: REJECTED` and nothing runs. The `!*` at the end means "nothing else".

### A box for parsers

Image, video, font and office parsers are large programs, often in C, and they read hostile files. Expect a hole in them, and run them where a hole is worth little:

```bash
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 10001:10001 \
  --memory 256m --cpus 1 --pids-limit 64 --tmpfs /tmp:size=64m \
  -v "$PWD/job:/in:ro" converter:1.4 /in/upload.docx > result.pdf
```

The converter writes to standard output, since it can't write anywhere that lasts. This is what a download and a write look like from inside such a box:

```text
wget: can't connect to remote host (192.0.2.10): Network unreachable
touch: /in/x: Read-only file system
```

One job, one container, and a time limit from outside. The worker has no database password and no cloud role.

## Pitfalls and interview traps

> [!TRAP]
> **"We have no URL parameter, so no SSRF."** Look for every library that fetches: PDF, SVG, XML, office files, link previews, webhooks, login settings.

> [!TRAP]
> **Checking the name, then connecting by name.** DNS can answer differently the second time, and a redirect leads elsewhere. Check the address that you really connect to.

> [!TRAP]
> **"IMDSv2 solves SSRF."** It protects the metadata credentials from simple requests. Your internal admin page needs no such token.

> [!TRAP]
> **Trusting `Content-Type`, the extension or the first bytes.** A file can be a valid picture at the start and something else later. Decode it and write a new one.

> [!TRAP]
> **"It's only an internal queue, so pickle or Java objects are fine."** Then whoever can write to the queue or the cache can run code in every service that reads it.

## Interview questions

### Q1. What is SSRF, and why is it worse in the cloud?

SSRF means that a user decides where my server sends a request. The server stands inside the network, so it reaches things that the user can't: admin ports, databases with an HTTP interface, internal services that trust everybody inside.

In a cloud there's one more: the metadata address `169.254.169.254`. It can hand out the credentials of the server's role. One forged request could then become access to storage and queues.

I defend in layers. The best is not to fetch: the user uploads the file. If the targets are known, I use a list of hosts. If it must be any website, a separate service does it. It checks the IP at the moment it connects, and its network has no routes to internal systems.

And I require IMDSv2 and give the role few rights.

### Q2. You validate the URL and refuse private addresses. How can the check still fail?

In at least four ways. **Redirects**: the first address is public, and it answers with a `302` to an internal one. **DNS rebinding**: I resolve the name and check it, then the HTTP client resolves it again and gets another answer. **Other spellings**: IPv6 forms of an IPv4 address, or `0.0.0.0`. And **gaps in "private"**: ranges such as `100.64.0.0/10` or link-local are easy to forget.

So I don't check the text. I check the resolved address in the hook that runs right before the connection, for every connection, redirects included. In Go that's the dialer's `Control` function. In other languages I resolve once and connect to that exact IP, with the original name for TLS.

And because I might still forget a range, the network should refuse it too.

### Q3. Your PDF export takes HTML from a template. Which attacks would you check?

First, whether user text gets into the HTML without encoding. If it does, a note with an `img` tag makes the renderer fetch any address: SSRF, although no endpoint takes a URL.

Second, the protocol. Many renderers also open `file:` addresses, so local files could end up in the PDF.

Third, scripts. If the renderer is a headless browser, injected JavaScript runs inside our network.

Fourth, resources: a table with a million rows or a huge picture can fill the memory.

I'd encode all values, give the renderer a fetcher that allows only our own assets, and run it in a container without network and with limits on time and memory. My test puts an address of a local test server into each user field, and fails if that server is called.

### Q4. What is wrong with this upload handler?

```python
@app.post("/avatars")
async def upload(file: UploadFile):
    if not file.content_type.startswith("image/"):
        raise HTTPException(400)
    path = f"/srv/static/avatars/{file.filename}"
    with open(path, "wb") as out:
        out.write(await file.read())
    return {"url": f"/static/avatars/{file.filename}"}
```

The file name comes from the client. `../` in it leaves the folder, and two users with `me.jpg` overwrite each other.

`content_type` is a claim by the client. `image/svg+xml` even passes honestly, and an SVG can contain scripts. It's then served from our own domain, so that's stored XSS.

`file.read()` loads everything into memory with no limit. There is no login. And the GPS position in a phone photo gets published.

I'd limit the size first, decode the picture with a list of formats and a pixel limit, write a new JPEG under a random name, and store it in object storage. User files are served from a separate domain with `nosniff`.

### Q5. How do you design file uploads for a mobile app with large files?

The files shouldn't pass through my API servers. The app asks the API for an upload. The API checks the user and the quota, creates a random key and returns a presigned upload for this key, valid for a few minutes. On S3 I use the presigned `POST` form, because its policy can limit the size. The app sends the file straight to a **quarantine** bucket. For very large files I use a multipart upload with one signed link per part, so a lost connection repeats one part only.

An event starts a small job that copies the file to a decoder without network access. The decoder checks limits and returns a clean version. The job writes that to the real bucket and marks the row as ready. Until then the app shows "processing", and nobody else can open the file.

Downloads get short-lived signed links after an ownership check, from another domain.

People forget a lifecycle rule that deletes unfinished uploads. The price of this design is that an upload isn't visible at once, so the app needs that state.

### Q6. What is path traversal, and why isn't removing `../` enough?

The client gives a name, my code joins it to a folder, and the result lies outside: `../settings.ini`. The user reads or overwrites files that I never offered.

Removing `../` fails because there are other ways to say it. After one pass, `....//` becomes `../` again. An absolute path needs no dots at all, and in Python or Node's `path.resolve` it simply replaces the base. Some layers decode `%2e%2e` after my check. A symbolic link has a harmless name.

So I compare the **result**: resolve the full path, then ask whether it's inside the folder, by path parts. `startswith("/srv/reports")` would accept `/srv/reports-staff`. Go has `os.Root`, which holds the border while opening.

Best is not to use names: the client sends an id, and the storage key is in my database.

### Q7. What is unsafe deserialisation, and how do you get rid of it in an old Java system?

The bytes contain class names, and loading them runs code of those classes. The sender chooses the classes. A cast afterwards comes too late, because the code has already run.

I first find the places: `ObjectInputStream`, session storage, message queues, caches, remote calls. Then I ask who can write there. Anything reachable from outside comes first.

As a quick step I set a filter with an allow list of classes and limits, for the whole process if possible. I start in logging mode to learn which classes are really used, then refuse the rest.

The real repair is a data format: JSON or Protobuf with explicit types. For a queue, that means two releases. First, consumers read both formats. Then producers write the new one. When no old message is left, the old path is deleted.

### Q8. What is XXE, and where does XML still appear in a modern product?

An XML document can define an entity that points to a file or a URL. If the parser resolves it, the content of a local file lands in the document, or the server sends a request. So it's file reading and SSRF in one.

Many teams say "we only use JSON". But XML is inside other things: SAML logins of business customers, office files such as DOCX and XLSX, SVG images, RSS feeds, invoices and bank files.

The fix is a setting: forbid `DOCTYPE`. In Java the default parser still allows it, so I put a safe factory into one shared helper and let a CI rule forbid the direct constructor. Python's current `lxml` refuses external entities by default, unless somebody turned them on.

### Q9. A partner wants webhooks to an address that they choose. How do you keep that safe?

They choose the target, so it's SSRF by design. I limit it.

When they register the address, I accept only `https`, port 443, and a host name. Then I send a test event with a random value, and the partner has to return it. That proves that they control the receiver.

But the DNS entry can change tomorrow. So the check must happen at each delivery. A separate sender service connects only to public addresses, follows no redirects, stops after five seconds and reads at most a few kilobytes of the answer. It has no way into our network.

In the partner's dashboard I show the status, not the full answer. Otherwise it becomes a window to whatever the sender can reach.

Each event is signed, so that the partner can check that it's from us. Each partner has its own queue, so a slow one blocks nobody.

### Q10. You learn that a critical remote-code hole in your web framework was published last night. It needs no login. What do you do?

I assume that scans have started already. First: which of our apps have the affected version, and which of them are on the internet? The lock files or the SBOM answer that. I don't trust "we don't use this feature". With React2Shell in December 2025, apps were affected without a single server function of their own.

Then I patch the exposed apps, today, with only this one change. If a patch takes hours, I use a rule at the edge or take the app offline for that time.

After that comes the uncomfortable part: were we hit before the patch? I look at new processes, unknown outgoing connections and changed files, and I replace the containers rather than clean them. If we were open for a day, I rotate every secret that the process could read.

And I read the advisory again a week later, because the first patch isn't always complete.

### Q11. Your thumbnail service was taken over through a prepared video file. What should have limited the damage?

I'd start from "the parser will have a hole again" and ask what an attacker finds in that process.

There should be no network: it receives a file and returns one, so it needs no way out. No secrets: no database password, no cloud role, no shared volume with other customers' files. A read-only file system, a normal user, no capabilities, and limits for memory, time and processes. One job per container, so that nothing survives into the next customer's file.

A service that fetches from storage and also decodes breaks this rule. I split it: a small trusted part moves files, and the sandbox only computes.

Containers share the host's kernel, so for very hostile input I'd add gVisor or a small virtual machine, for this one step only.

Afterwards I'd alert on anything that this worker should never do, such as a DNS query.

## Problem solving

### Problem 1: School photos in one archive

A school uploads a ZIP with class photos. Your job unpacks it, reads `list.xml` in it, which says which photo belongs to which pupil, makes thumbnails and shows them on the website. List what can go wrong and order your defences.

#### Solution

Follow the file, step by step:

| Step | What can go wrong | Defence |
| --- | --- | --- |
| Upload | Too large, not your school | Size limit, login, owner |
| Unpack | Zip slip, zip bomb | `unpack` with path and byte limits |
| `list.xml` | XXE, wrong pupil | No `DOCTYPE`, ids checked against this school |
| Thumbnails | Pixel bomb, parser hole | Format list, pixel limit, sandbox |
| Show | HTML or SVG in disguise | New JPEG, own domain, `nosniff` |
| Names | A pupil's name with a tag | Encode on output |

The most expensive mistake is the line "wrong pupil": the XML may contain ids of **another** school. The import must look up each id within the school of the person who is signed in.

Delete the original archive after a few days: these are pictures of children.

### Problem 2: The preview service

Your chat shows a preview (title and picture) for each link. The service is part of the main API process. Last week somebody posted a link to a file of 4 GB, and the API stopped for everybody. Redesign it.

#### Solution

The main process fetches what strangers write. Move it to a worker with its own queue and its own network. The API stores the message at once and sends a job. The preview arrives later as an update, or never, and the chat still works.

The worker uses the client with the connect hook, three redirects at most, five seconds in total. It reads at most 512 KB for the HTML and 5 MB for the picture, and stops the stream there. It doesn't trust `Content-Length`, which can be missing or wrong. The picture goes through `clean_photo`, and the app loads **our** copy. So readers don't show their IP address to the linked site.

Tests: a server on `127.0.0.1` that must not be reached, one that redirects to it, and one that never stops sending.

For groups with private links there's one more question. Should the server open them at all? A link can hold a one-time login token, and your visit would use it up. End-to-end encrypted chats let the **sender's** phone make the preview for this reason.

## Recap

- SSRF uses your server's position. Look for every library that can fetch, not only for URL fields.
- Check the address at the moment of connection, for each redirect as well. Then let the network refuse it too.
- IMDSv2 protects cloud credentials, not your internal services.
- Use ids and keys that you made, never the client's file names.
- Compare resolved paths by parts, not as text. An archive's names and sizes are claims.
- Decode pictures with format and pixel limits and write a new file.
- Serve user files from another domain with `attachment` and `nosniff`.
- Forbid `DOCTYPE` in XML. Load only formats that hold data, not classes.
- Run big parsers without network, secrets or write access, one job at a time.
