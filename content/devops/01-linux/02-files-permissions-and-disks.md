---
title: "Files, Permissions and Disks"
summary: "Why a half-empty disk can be full, why a readable file can be refused, and what inodes, links, mounts and file descriptors have to do with it."
level: core
tags: [linux, filesystem, permissions, inodes, storage]
checked: 2026-12-27
---

## Overview

Uploads to a photo service fail with "No space left on device". One engineer wants to order a bigger disk. The other says that the disk isn't even half full. Both have proof:

```text
$ touch thumbs/new
touch: cannot touch 'thumbs/new': No space left on device
$ df -h thumbs
Filesystem      Size  Used Avail Use% Mounted on
/dev/loop0      179M   79M   87M  48% /srv/thumbs
$ df -i thumbs
Filesystem     Inodes IUsed IFree IUse% Mounted on
/dev/loop0      20000 20000     0  100% /srv/thumbs
```

A filesystem can run out of two things: room for data, and room for **files**. This service makes many tiny thumbnails, and it has used every entry in the file table. A bigger disk would help by accident, and deleting old thumbnails helps for a week.

This page is about the small set of ideas behind such moments:

- A file is an **inode**, a numbered record on disk. A name is only a pointer to it.
- **Permissions** are checked on every folder along the path, not only on the file.
- A **mount** hangs a disk into the folder tree.
- A **file descriptor** is the number that a process uses for a file it has open.

Interviewers ask about the full disk in some form almost always. They also like hard links against soft links, "permission denied, but I am the owner", and what happens when you delete a log file that is still being written.

## How it works under the hood

### A name is not the file

An inode holds everything about a file except its name: type, owner, permissions, size, times, and where the data blocks are. A folder is a table with two columns: name and inode number.

```mermaid
flowchart TD
  A["Name: report"] --> I["Inode 1360030"]
  B["Name: hard"] --> I
  S["Name: soft"] -->|text of a path| A
  P["Open file in a process"] --> I
  I --> D["Data blocks"]
```

This picture explains a lot of behaviour:

- **Hard link** (`ln a b`): a second name for the same inode. Both names are equal. It works only inside one filesystem and not for folders.
- **Soft link** (`ln -s a b`): a small file that contains a path. It can point anywhere, also to nothing.
- **Delete** (`rm`) removes a name. The data goes away when no name **and** no open file point to the inode.
- **Rename** (`mv` on the same filesystem) only changes the table. It's instant and atomic: readers see the old file or the new one, never half of one.
- **`mv` to another filesystem** can't do that. The kernel answers `EXDEV`, and `mv` copies the data and deletes the original.

Here is the difference between the links when somebody replaces the original with `mv new report`:

```text
$ cat hard soft
v1
v2
```

The hard link still holds the old inode. The soft link follows the name and finds the new one.

> [!TIP]
> This is the safe way to replace a file that others read: write `config.new` in the **same folder**, then `mv config.new config`. If the content must survive a power cut, the program also calls `fsync` before the rename, because a finished write may still be only in memory.

### Permissions, folder by folder

Each inode has an owner, a group and nine bits: read, write and execute for the owner, the group and everybody else.

| Bit | On a file | On a folder |
| --- | --- | --- |
| `r` = 4 | Read the content | List the names |
| `w` = 2 | Change the content | Create, rename and **delete** entries |
| `x` = 1 | Run it | Pass through to what is inside |

Two rules decide most interview questions here.

**The path counts.** To open `/srv/app/config` you need `x` on `/`, `/srv` and `/srv/app`, and then `r` on the file. `namei -l` shows the whole chain:

```text
$ cat /srv/app/config
cat: /srv/app/config: Permission denied
$ namei -l /srv/app/config
drwxr-xr-x root root /
drwx------ root root srv
drwxr-xr-x root root app
-rw-r--r-- root root config
```

The file is readable for everybody. The folder `/srv` lets only root through.

**The first match counts.** The kernel checks owner, then group, then others, and stops at the first that fits. A file with mode `077` that belongs to you is closed to you and open to the rest of the world.

Deleting is about the folder, not the file. In a folder with mode `777`, any user can delete a file that belongs to root. That's why `/tmp` has mode `1777`: the extra **sticky bit** says that only the owner of a file may remove it.

### Umask, special bits, ACLs and sudo

New files start from `666` and new folders from `777`. The **umask** takes bits away: `022` gives `644` and `755`, `077` gives `600` and `700`. If a deploy script creates files that the app can't read, compare the umask of the two.

| Bit | Seen as | Effect |
| --- | --- | --- |
| setuid | `-rwsr-xr-x` | Runs with the rights of the file's owner. `passwd` needs it |
| setgid on a folder | `drwxrwsr-x` | New files get the folder's group. Good for shared folders |
| sticky | `drwxrwxrwt` | Only the owner may delete |

When one owner and one group aren't enough, an **ACL** adds rights for more names: `setfacl -m u:backup:r file`. `ls -l` shows a `+` at the end of the mode, which is easy to miss.

**sudo** runs one command as another user and logs it. Give narrow rights in `/etc/sudoers.d/`, and edit with `visudo`, which refuses a broken file:

```text
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl reload dispatch
```

A right to run an editor, a pager or a shell script that `deploy` can change is a right to become root, because each of them can start other commands.

### From disk to folder

A disk goes through some layers before you can write a file:

1. **Block device**: `/dev/nvme1n1`, a long row of numbered blocks.
2. **Partition**, sometimes: a slice of the device.
3. **LVM**, sometimes: joins several devices into one pool and cuts flexible volumes out of it. You can grow a volume, or take a snapshot.
4. **Filesystem**: ext4 or XFS, made with `mkfs`. It brings the inodes and folders.
5. **Mount**: `mount /dev/nvme1n1 /srv/photos`. From now on, this folder shows that filesystem.

`/etc/fstab` lists the mounts for the next boot. A wrong line there can stop a server from starting at all, and in the cloud you may have no screen to fix it. Use the option `nofail` for data disks, name them by `UUID=`, and run `sudo findmnt --verify` and `sudo mount -a` before any reboot.

A mount **covers** what was in the folder. If a service started before its disk was mounted, it wrote into the root disk. Later the mount hides those files: `df` counts them on `/`, and `du` can't see them.

> [!WARNING]
> When the kernel meets a serious error on ext4, it may turn the filesystem read-only to protect the data. Every write then fails with "Read-only file system" although nobody changed anything. Read `dmesg` first. Remounting it writable by force can make the damage worse.

### Three ways to be full

"No space left on device" has three common causes. This order finds them in a minute:

```mermaid
flowchart TD
  A["No space left on device"] --> B{"df -h at 100%?"}
  B -->|no| C["df -i: inodes used up"]
  B -->|yes| D{"du finds it?"}
  D -->|yes| E["Logs, images, old releases"]
  D -->|no| F["Deleted open file, or hidden under a mount"]
```

**Inodes.** ext4 fixes the number of inodes when the filesystem is made: one for every 16 KB by default, and fewer on volumes of 4 TB or more. So 100 GB gets about 6.5 million. If your average file is smaller than 16 KB, inodes end first. XFS creates inodes as needed, so it rarely has this problem.

**A deleted file that is still open.** The name is gone, the process still holds the inode, and the blocks stay used.

**Reserved blocks.** ext4 keeps 5% for root by default. A normal user gets "no space" while root can still write. On a data disk of 2 TB that is 100 GB, and `tune2fs -m 1` reduces it.

### File descriptors and /proc

When a process opens a file, a socket or a pipe, it gets a number: a **file descriptor**. 0, 1 and 2 are input, output and errors. The rights are checked at the moment of opening. If you take a right away later, a process that already has the file open keeps reading.

Each process has a limit. systemd gives services a soft limit of 1,024 and a hard limit of 524,288 by default. At the soft limit, `open` and `accept` fail with "Too many open files". A busy proxy needs more: set `LimitNOFILE=65536` in the unit.

`/proc` isn't on a disk. The kernel answers when you read it. The most useful entries:

| Path | What it tells |
| --- | --- |
| `/proc/PID/fd/` | Every open file and socket |
| `/proc/PID/limits` | The limits that really apply |
| `/proc/PID/exe`, `cwd` | Which program, from which folder |
| `/proc/PID/environ` | Its environment at start |

## In practice

### The disk is full and du can't find it

`df` asks the filesystem for its used blocks. `du` walks through the names and adds sizes. When they disagree, something uses blocks without a name.

```text
$ df -h /srv/logs | tail -1
/dev/loop0      265M  221M   24M  91% /srv/logs
$ rm /srv/logs/api.log
$ df -h /srv/logs | tail -1
/dev/loop0      265M  221M   24M  91% /srv/logs
$ du -sh /srv/logs
20K     /srv/logs
```

The delete freed nothing. `lsof +L1` lists open files with fewer than one name. The `a` in `+aL1` limits the list to one filesystem. Without it, `lsof` shows the deleted files of the whole machine:

```text
$ sudo lsof +aL1 /srv/logs
COMMAND   PID USER   FD   TYPE DEVICE  SIZE/OFF NLINK NODE NAME
api     29008 root    3w   REG    7,0 230686720     0   12 /srv/logs/api.log (deleted)
```

The clean way is to make the process open its file again, with a reload or a restart. If it can't be restarted now, you can empty the file through the descriptor:

```bash
sudo ls -l /proc/29008/fd/3        # is it really that log?
sudo sh -c ': > /proc/29008/fd/3'  # set its size to zero
```

Read the first line before you run the second. The number after `fd/` must be the log and not a database file. A wrong number destroys data.

### Rotate logs without this problem

**logrotate** renames the log, and then the program must open a new one. Without that signal, the program keeps writing into the renamed file:

```text
/var/log/shop/*.log {
    daily
    maxsize 200M
    rotate 7
    compress
    delaycompress
    missingok
    sharedscripts
    postrotate
        systemctl kill --kill-whom=main -s USR1 shop.service
    endscript
}
```

Two details bite here. `USR1` **ends** a program that has no handler for it, so check first what yours expects. And `maxsize` is only looked at when logrotate runs, which is once a day on most systems. For a log that can grow by gigabytes in an hour, run it every hour. `sharedscripts` sends the signal once, not once per file.

If the program can't reopen its log, `copytruncate` copies the file and sets the original to zero. A few lines can be lost in between. It also needs a program that opened the file for appending. One that didn't continues at its old position and leaves a hole:

```text
1956K -rw-r--r-- 1 root root 5860K  w.log   opened with "w", then truncated
1956K -rw-r--r-- 1 root root 1954K  a.log   opened with "a", then truncated
```

The first number is the real use on disk, the second the size that `ls` shows. The best answer for a service is to have no log file and let journald or the container runtime do this work.

### Find what is big, and what is many

```bash
df -h; df -i                                    # which filesystem, which limit
sudo du -xh --max-depth=2 /var | sort -h | tail  # biggest folders
sudo du -x --inodes --max-depth=2 /srv | sort -n | tail
```

`-x` stays on one filesystem. Without it, you walk into other disks and `/proc`.

Deleting a million small files is slow. `find thumbs -type f -mtime +30 -delete` works through them without the "Argument list too long" error that `rm thumbs/*` gives.

### Make a disk bigger without stopping

In the cloud, you grow from the outside to the inside: the volume, then the partition, then the filesystem.

```bash
lsblk                                  # the disk shows the new size already
sudo growpart /dev/nvme1n1 1           # partition 1, only if there is one
sudo resize2fs /dev/nvme1n1p1          # ext4
sudo xfs_growfs /srv/photos            # XFS: takes the mount point
```

Growing works while the disk is in use. Making it smaller is another matter: XFS can't shrink like that, ext4 only when unmounted, and AWS volumes not at all. So don't grow far more than you need. AWS also allows only four changes per volume in 24 hours (December 2026), so steps that are too small can lock you out.

## Pitfalls and interview traps

> [!TRAP]
> **`rm` on a big log that is in use.** The space isn't freed until the process closes the file. Now you can't even see it. Use `truncate -s 0 api.log`, or rotate and send the signal.

> [!TRAP]
> **`chmod -R 777` as a fix.** It "works", and now every user and every broken web app can change or delete the files. SSH even refuses keys that others can read. Find the folder that says no with `namei -l`, and fix that one.

> [!TRAP]
> **Looking only at the file's own mode.** The denial often comes from a parent folder, an ACL, SELinux or AppArmor, or a read-only mount. If the modes look right, check `getfacl`, `findmnt -T FILE` and the kernel log.

> [!TRAP]
> **"I added the user to the group and it still fails."** Groups are read at login. Running processes keep the old list. Log in again, and restart the service.

> [!TRAP]
> **`ulimit -n 65536` in your shell, for a systemd service.** The limit belongs to a process and its children. The service isn't a child of your shell. Set `LimitNOFILE=` in the unit, and prove it with `/proc/PID/limits`.

## Interview questions

### Q1. What is an inode?

An inode is the record of a file on disk. It has the type, owner, permissions, size, times, and the places of the data blocks. It doesn't have the name. Names live in folders, and a folder is a table from name to inode number.

That explains several things at once. A file can have two names, which are hard links. A rename is instant for a file of any size, because only the table changes. And deleting a file means removing one name. The data goes when the last name is gone and no process has it open.

On ext4 the number of inodes is fixed when the filesystem is made. So a disk full of tiny files can refuse new ones while half of the space is free. I check that with `df -i`.

### Q2. Hard link or soft link: what is the difference, and when do you use which?

A hard link is a second name for the same inode. Both names are equal, and the data lives until the last one is deleted. It can't cross filesystems and can't point to a folder.

A soft link is a small file that contains a path. It can point to folders and to other disks. If the target is gone, the link stays and is broken.

I use soft links for switching: `current` points to a release folder, and a deploy moves the link. I use hard links rarely by hand, but backup tools do it a lot. A daily snapshot can share all unchanged files with the day before and cost almost nothing.

The danger with that: a hard-linked copy is not a second copy. If a program changes the file in place, both "backups" change.

### Q3. The disk is 100% full. How do you proceed?

First, which filesystem and which limit: `df -h` and `df -i`.

If it's space, I look for the big folders with `du -xh --max-depth=2 / | sort -h | tail`. Usually it's logs, old container images, old releases, core dumps, or uploads that don't belong there. If `du` finds much less than `df`, I check `lsof +L1` for deleted files that are still open, and think of files hidden under a mount.

For quick room I take the safest thing: compressed old logs, the journal with `journalctl --vacuum-size`, unused images. I don't delete anything I can't name, and never files in a database folder.

Then I check who suffered. A database may have stopped, and some programs don't recover alone.

Last comes the cause: a limit for the logs, a clean-up job, and an alert at 80% that also looks at the growth per day.

### Q4. `df` says the disk is full, but `du` finds only a fraction of it. Why?

`df` reads the counters of the filesystem. `du` adds up the files it can reach by name. So the missing part is used by something without a name.

Most often it's a deleted file that a process still has open, typically a log that somebody removed by hand. `sudo lsof +L1` shows it with its size and process. A restart or reload of that process frees the space at once.

The second reason is a mount that covers files. A service wrote to `/data` before the disk was mounted there. The files are still on the root disk, below the mount. I can see them with a bind mount of `/` to another folder.

Smaller reasons: I ran `du` without root and it skipped folders, or the filesystem's own reserve of 5% on ext4.

### Q5. A user gets "Permission denied" for a file with mode 644. How is that possible?

644 says that everybody may read the file. But to reach it, the user needs the execute right on every folder in the path. One folder with mode 700 is enough to stop them. `namei -l /full/path` prints all of them in one list.

If the folders are fine, I go through the other layers. An ACL can take rights away. SELinux or AppArmor can refuse although the modes allow it, and they write it to the kernel or audit log. For writing, the filesystem may be mounted read-only.

There's also a time effect. If the right comes from a group that was added today, a running session or service still has the old group list.

I test as the real user, for example `sudo -u app cat /srv/app/config`. As root I'd see nothing, because root passes these checks.

### Q6. Can a user delete a file that belongs to root?

Yes, if the user can write to the folder. Deleting changes the folder's table, not the file. The mode of the file doesn't matter. `rm` may ask a question for a protected file, but that is only politeness of the tool.

In shared folders everybody can write. So `/tmp` has the sticky bit, mode 1777. With it, only the owner of the file, the owner of the folder or root may delete or rename an entry.

The practical lesson is that a service's configuration should be in a folder that the service can't write. If the app owns `/etc/shop`, a bug in the app can replace a root-owned file there with its own version. Read rights for the app, write rights only for the deploy user.

### Q7. A service logs "Too many open files". What do you do?

Each process has a limit for file descriptors, and sockets count too. I first look at the numbers: `/proc/PID/limits` for the limit and `ls /proc/PID/fd | wc -l` for the use.

Then I look at **what** is open. `ls -l /proc/PID/fd` or `lsof -p PID` shows it. If I see thousands of sockets to one address in state `CLOSE_WAIT`, the program forgets to close connections. That is a leak, and a higher limit only moves the crash to next week.

If the number just follows the traffic, the limit is too low. A proxy uses two descriptors for a request: one for the client, one for the server behind it. Then I set `LimitNOFILE=65536` in the unit file and restart. The default soft limit of 1,024 is small for a server.

Afterwards I add a graph of open descriptors against the limit. Its shape shows whether it's a leak or growth.

### Q8. What is wrong with these commands in a deploy script?

```bash
sudo chmod -R 777 /srv/shop
cp build/config.json /srv/shop/config.json
rm -rf /srv/shop/logs/*
sudo reboot
```

`chmod -R 777` lets every user and every process change the code. It also marks each data file as executable. The right fix is a clear owner, for example `deploy` for writing and the app's group for reading.

`cp` over a live file isn't atomic. It empties the file and then fills it, so the app can read a half-written config. Write to a temporary name in the same folder, then `mv`.

`rm` on the logs doesn't free the space of the file that is in use, and it destroys evidence. Rotation is the answer.

And a reboot hides that nobody knows what needs a restart. It also tests `/etc/fstab` and every "enabled" service at the worst time. I'd reload the one service, and test reboots on purpose.

### Q9. How does a disk become a folder you can write to?

The disk is a block device such as `/dev/nvme1n1`: numbered blocks and nothing else. I may put a partition on it, or give it to LVM, which joins disks into a pool and lets me grow volumes later.

Then I create a filesystem with `mkfs.ext4` or `mkfs.xfs`. That writes the structures for inodes and folders. This step destroys what was there, so I check with `lsblk -f` that the device is really empty.

Then I mount it to a folder, and add a line to `/etc/fstab` for the next boot. I use the UUID, because device names can change between boots, and `nofail`, so a missing data disk doesn't stop the server.

Only then I set the owner of the folder. The rights of the empty folder below are hidden by the mount.

### Q10. A process has a config file open, and you remove its read permission. What happens?

Nothing, for now. Linux checks permissions when a file is opened. After that the process holds a file descriptor, and reads through it are allowed. The change hits at the next open, so typically at the next restart, maybe weeks later and at night.

The same idea explains more cases. A deleted file stays readable for whoever has it open. A program that was updated on disk continues to run its old code. And after a leaked secret, changing the file mode isn't enough, because whoever has read it has it.

For operations this means two things. After changing rights, I restart the service on purpose, now, while I'm watching. And after a security update of a library, running services still use the old file. On Ubuntu, `needrestart` lists them.

### Q11. You run 200 servers, and once a month a full disk causes an incident. How do you end that?

I start with the last ten incidents and sort them by cause. It's usually three things: logs without a limit, container images, and data that grows with the business.

Each needs a different fix. For logs, a hard limit by default on every machine: `SystemMaxUse` for the journal, size limits in the container runtime, no private log files. For images and releases, an automatic clean-up. For real data, a separate volume, so that it can't fill the root disk and take SSH and the journal with it.

Then the alert. "80% full" fires for a stable disk and comes too late for a fast one. I'd use a prediction, "full within 24 hours at this speed", and include inodes.

And I'd make growing boring: a runbook or an automatic step up to a maximum. The maximum matters, because otherwise a log loop turns into a storage bill.

> [!SENIOR]
> Say what you'd measure: incidents per quarter by cause, and how often the automatic growth ran. If one service triggers it every week, that team gets a ticket, not a bigger disk.

### Q12. A disk problem at 3 am: a database server says "Read-only file system". What now?

I don't restart anything yet. Many systems are set up so that ext4 goes read-only when the kernel finds an error, to stop more damage. So this is a symptom of a sick disk or a broken filesystem, not of a wrong setting.

`dmesg -T | tail -50` shows the reason: I/O errors from the device, or an inconsistency in the filesystem. In the cloud I also look at the volume's status and the provider's events.

If there's a replica, I fail over to it. That gets the users back, and then I have time. I don't force the disk to be writable, because that can turn a small damage into a lost database.

Then I take a snapshot of the volume as it is, attach a copy to another machine, and run `fsck` on the copy, unmounted. If the copy is healthy, I know the repair is safe. If not, the backup is the way.

> [!SENIOR]
> The strong part of this answer is the order: users first through the replica, then evidence, then repair on a copy. Mention that you'd say aloud how much data is at risk before anybody runs `fsck`.

## Problem solving

### Problem 1: Inodes for thumbnails

A service stores about 40 million thumbnails, 6 KB each, on one ext4 volume. You must choose its size. How much space do the files need, how many inodes, and what is the smallest size with default settings? What would you recommend?

#### Solution

**Data.** ext4 gives out space in blocks of 4 KB, so 6 KB takes 8 KB. 40 million times 8 KB is about 320 GB.

**Inodes.** One for each file: 40 million. The default is one inode for every 16 KB, so the volume must have at least 40 million times 16 KB, which is about 640 GB.

So inodes decide, and half of the disk would be paid for and never used.

Options:

1. Format with more inodes: `mkfs.ext4 -i 8192` gives one for every 8 KB. Then 320 GB would have enough inodes. Add about 10 GB for the inodes themselves (256 bytes each) and a reserve. The ratio can't be changed later.
2. Use XFS, which creates inodes as needed.
3. Put the thumbnails in object storage such as S3. There are no inodes, no disk to grow, and a CDN can serve them.

I'd recommend the third. Forty million small files on one server are also slow to back up, slow to list, and gone with the machine. If they must stay local, XFS with 500 GB and an alert on both limits.

### Problem 2: The shared upload folder

Two services run on one server. `api` (user `api`) writes files to `/srv/uploads`, and `resizer` (user `resizer`) reads them and deletes them when done. It fails with "Permission denied", first when reading and, after a colleague's `chmod 644`, when deleting. Give the clean set-up.

#### Solution

Reading needs `r` on the file and `x` on the folders. Deleting needs `w` on the **folder**. The colleague changed only the files.

```bash
sudo groupadd uploads
sudo usermod -aG uploads api
sudo usermod -aG uploads resizer
sudo chown root:uploads /srv/uploads
sudo chmod 2770 /srv/uploads
sudo systemctl restart api resizer
```

- `2770` gives the group full rights on the folder and others none. The 2 is setgid: new files belong to the group `uploads`, whoever creates them.
- New files must be readable for the group. With a umask of `027` they get `640`, which is enough for reading. Set `UMask=0027` in the unit of `api`.
- The restart matters, because running processes keep their old groups.

One more risk: `resizer` may pick up a file that is only half written. So `api` writes to `/srv/uploads/.tmp/` and renames the file into place when it's complete. The rename is atomic because both folders are on one filesystem.

## Recap

- A name points to an inode, and the inode is the file. `rm` removes a name.
- Data is freed when no name and no process points to it. `lsof +L1` finds the deleted ones.
- "No space left" can mean blocks, inodes or the 5% reserve. Run `df -h` **and** `df -i`.
- To open a file you need `x` on every folder of the path. `namei -l` shows them all.
- The right to delete comes from the folder. The sticky bit protects shared ones.
- Rights are checked at open, groups at login. Restart after you change them.
- Replace files with write, then rename, in the same folder.
- A mount hides what was below it. Test `/etc/fstab` before a reboot, and use `nofail` for data disks.
- Limits belong to the process: read `/proc/PID/limits`, set `LimitNOFILE=` in the unit.
