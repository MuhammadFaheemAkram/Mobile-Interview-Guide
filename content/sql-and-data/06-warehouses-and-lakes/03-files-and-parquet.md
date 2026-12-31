---
title: Files and Parquet
summary: "CSV, JSON, Avro and Parquet compared on the same rows, a Parquet file opened down to its row groups and encodings, what a reader skips, and why a thousand small files are slower than one."
level: core
tags: [parquet, avro, csv, small-files, partitioning]
checked: 2026-12-30
---

## Overview

Two folders hold the same 28,799 order lines, one week of a shop. The same query adds up revenue per country in both:

```text
folder         files   size      time
week/          1       285 KB    1x
week_stream/   1,008   2.9 MB    about 160x
```

The second folder was written by a job that saves a file every ten minutes. Each file has about 28 rows and 3 KB, and nearly half of those 3 KB is the file's own description of itself. The reader opens 1,008 files, reads 1,008 descriptions, and has almost no data to show for it. The size is ten times larger, because 28 rows give compression nothing to work with.

This was a local disk. On object storage each file also costs at least one request over the network.

Most data platforms stand on files: exports from partners, event logs, and the tables of a **data lake**, which is a large store of files that several engines can read. The format and the size of these files decide the speed and the bill more often than the SQL does.

Interviewers ask: why Parquet and not CSV, what is inside a Parquet file, how does a reader avoid reading it, and what do you do about small files?

## How it works under the hood

### CSV: everything is text, and somebody has to guess

CSV has no types. A price, a postcode and a date are characters between commas, and each reader makes up its own mind. This file has two product codes, a country and a date:

```text
product_code,country,delivered
00412,NA,03/04/2026
00077,SE,05/04/2026
```

pandas with default settings makes 412 out of `00412`, and turns `NA`, the code of Namibia, into a missing value. The join on the product code finds nothing, and nobody sees an error. DuckDB keeps `00412` as text and reads `03/04/2026` as 3 April. If the sender is American, it was 4 March.

So with CSV you write the types down yourself:

```python
import pandas as pd

lines = pd.read_csv(
    "deliveries.csv",
    dtype={"product_code": "string", "country": "string"},
    keep_default_na=False,
)
lines["delivered"] = pd.to_datetime(
    lines["delivered"], format="%d/%m/%Y"
)
```

CSV is still the format that every partner can produce. Accept it at the door, check it, and store it in something better.

### Four formats, one table

The 124,112 order lines of December, in eleven columns, written four ways:

| Format | Plain | Compressed | Kind |
| --- | --- | --- | --- |
| CSV | 11.8 MB | 2.3 MB (gzip) | Text, rows |
| JSON, one object a line | 31.6 MB | 2.5 MB (gzip) | Text, rows |
| Avro | 8.3 MB | 2.6 MB (deflate) | Binary, rows |
| Parquet | 6.0 MB | 1.1 MB (zstd) | Binary, columns |

Compressed, the sizes come closer than people expect. The large difference is in reading. Revenue per country from the uncompressed CSV took roughly 20 times as long as from Parquet, and from JSON roughly 40 times.

- **JSON** repeats every column name in every row. It's fine for events with changing fields, as a first landing place.
- **Avro** stores rows in binary form and puts the schema in the file. It's good when whole records travel one by one, for example through Kafka.
- **Parquet** stores columns. It's good for everything that is written once and read many times.
- **ORC** is another columnar format that you may meet in older Hive systems. **Arrow** isn't a storage format in this sense. It's a common layout for columns in memory, so that tools can pass tables to each other without converting.

### Inside a Parquet file

A Parquet file is cut twice: first into groups of rows, then into columns.

```mermaid
flowchart TB
  F["File"] --> R1["Row group 1 (more follow)"]
  F --> FT["Footer: schema, positions, min, max"]
  R1 --> C1["Column chunk: country"]
  R1 --> C2["Column chunk: price"]
  C1 --> P["Pages, up to about 1 MB"]
```

- A **row group** is a horizontal slice. Readers skip or read whole row groups, and share them between threads.
- A **column chunk** is one column of one row group, stored in one piece.
- A **page** is the unit that is encoded and compressed. pyarrow, for example, closes one at about 1 MB or 20,000 rows.
- The **footer** stands at the end. It holds the schema, the position of each chunk, and minimum, maximum and null count per chunk.

The footer is at the end because the writer knows these numbers only when it's done. A reader therefore starts from the back: it fetches the last bytes, reads the footer, decides what it needs, and then asks for those ranges only. Object stores such as S3 support this with range requests.

It also means that a file cut off in the middle has no footer and can't be read at all. That's better than a CSV cut off in the middle, which looks like a shorter file.

### Encoding first, compression second

Each column chunk is first **encoded** with knowledge of the values, for example with a dictionary. Then the bytes are **compressed** by a general method such as snappy or zstd. The effect on 3 million order lines:

```text
column     no encoding   dictionary   and zstd
country    17,585 KB     747 KB       619 KB
quantity   11,728 KB     748 KB       137 KB
email      64,222 KB     54,463 KB    10,831 KB
all        300 MB        123 MB       44 MB
```

(The rows are generated, and real data repeats less regularly.)

A dictionary works well when a column has few different values. When there are too many, the writer gives up and stores the rest plainly, as happened to most of `email`. **zstd** compresses better than **snappy** and needs somewhat more CPU for writing. For files that are read often and over a network, zstd is the usual choice today. An old reader fails on a codec or a page format it doesn't know (pyarrow 27 writes data page version 2.0 unless you say otherwise), so check the oldest tool that has to open your files.

### What a reader can skip

A query on Parquet saves work in four steps:

1. **Files:** partition folders that don't match aren't opened.
2. **Row groups:** if the minimum and maximum in the footer can't match, the group is skipped.
3. **Columns:** only the named columns are fetched.
4. **Pages:** with a page index in the file, parts of a chunk can be skipped too. Not every writer creates one. pyarrow doesn't by default.

The filter on December in the 44 MB file touches one row group of twelve and four columns:

```text
placed_at          1,349,194 bytes
country               52,924
quantity              11,681
unit_price_cents      49,896
together           1,463,695 of 46,473,772 = 3 %
```

Step 2 works because the file is in time order. The same rows in random order have a December line in every group, and nothing is skipped. So sort by the column that queries filter on before you write.

## In practice

### Open a file and look

`pyarrow` shows the footer without reading data. The file has 3 million lines and 250,000 rows per group:

```python
import pyarrow.parquet as pq

meta = pq.ParquetFile("lines.parquet").metadata
print(meta.num_rows, meta.num_row_groups, meta.num_columns)

for i in (0, 1, 11):
    chunk = meta.row_group(i).column(1)
    low, high = chunk.statistics.min, chunk.statistics.max
    print(i, chunk.path_in_schema, low.date(), high.date())

email = meta.row_group(0).column(4)
print(email.path_in_schema, email.encodings, email.compression)
print(email.total_uncompressed_size, email.total_compressed_size)
```

```text
3000000 12 11
0 placed_at 2025-01-01 2025-03-02
1 placed_at 2025-03-02 2025-05-02
11 placed_at 2026-10-31 2026-12-31
email ('PLAIN', 'RLE', 'RLE_DICTIONARY') ZSTD
4647003 924683
```

`PLAIN` next to `RLE_DICTIONARY` means that part of the column is stored without a dictionary. When a file is unexpectedly large, this is the first place to look.

### Check that your filter skips

Two filters with the same meaning, on the same file. `explain analyze` in DuckDB 2.0:

```text
where placed_at >= '2026-12-01'
  Row Groups Scanned: 1 / 12

where strftime(placed_at, '%Y-%m') = '2026-12'
  Row Groups Scanned: 12 / 12
```

The second one turns each time into text and compares the text. The engine can't use minimum and maximum for that. Some functions are understood: DuckDB rewrites `date_trunc('month', placed_at) = '2026-12-01'` into a range by itself. Other engines or versions may not, so write ranges by hand and look at the plan.

### Write good files

```python
import duckdb

db = duckdb.connect()
db.execute("""
    copy (
      select *
      from read_parquet('week_stream/*/*.parquet')
      order by placed_at
    )
    to 'week.parquet'
    (format parquet, compression zstd)
""")
```

This is **compaction**: read many small files, write few large ones, sorted. For the week above it turned 1,008 files of 2.9 MB into one of 290 KB. Compare the number of rows and a sum on both sides before you delete the old files, and delete them only when no reader is using them. How to swap files safely under running queries is the job of table formats such as Iceberg.

Reasonable sizes for files that many engines read:

| Setting | Good start | Why |
| --- | --- | --- |
| File | 128 to 512 MB | Few requests, still easy to share between workers |
| Row group | About 128 MB, or 100,000 to 1 million rows | Large enough to compress, small enough to skip |
| Compression | zstd | Small, and quick to read |
| Order | The column you filter on most | Makes minimum and maximum useful |

A small table is one small file, and that's fine. Don't split 5 MB into ten parts for the sake of a rule.

### Partition folders

A folder name can carry a value, so the reader knows it before opening anything:

```text
sales/month=2026-11/country=DE/data_0.parquet
sales/month=2026-12/country=DE/data_0.parquet
sales/month=2026-12/country=PT/data_0.parquet
```

```sql
select sum(quantity)
from read_parquet(
  'sales/*/*/*.parquet',
  hive_partitioning = true
)
where month = '2026-12'
  and country = 'PT';
```

```text
File Filters: (month = '2026-12')(country = 'PT')
Scanning Files: 1/24
```

The danger is too many folders. Before you partition, multiply:

```text
365 days x 24 hours x 40 countries = 350,400 folders
100 GB a year / 350,400 = about 300 KB a folder
```

That design makes small files on purpose. Partition by a column that is in most filters and has few values, usually the day or the month. As a rough rule, a partition should hold at least one good file, so 128 MB or more. For everything finer, sort inside the files.

### Files that don't agree with each other

In April the shop adds a column `channel`. DuckDB reads the folder like this:

```text
select * from 'mix/*.parquet'

order_id | amount_cents
101      | 15900
107      | 5600
```

The new column is missing, and there's no error. It took the schema from the first file. With `read_parquet('mix/*.parquet', union_by_name = true)` the column appears, and the March row has null in it.

Then somebody writes `amount_cents` as text such as `45,00` in one file, and the sum fails for the whole folder. A folder of files has no owner of its schema. Check columns and types when a file arrives, before it joins the others.

> [!NOTE]
> **Coming from mobile or backend:** Avro is close to Protocol Buffers: compact records with a schema, one after another. Parquet has no equal in app work. The nearest thing is a zip archive with a table of contents at the end, where you open only the entry you need.

## Pitfalls and interview traps

> [!TRAP]
> **"Parquet is compressed CSV."** The gain comes from the layout: columns, row groups and statistics allow a reader to leave most of the file unread. A gzipped CSV was only about twice as large in the test, and a reader has to unpack all of it for any question.

> [!TRAP]
> **Partitioning by customer or by hour.** The number of folders explodes and each holds a few kilobytes. Listing and opening them takes longer than reading. Partition by day or month, sort by the rest.

> [!TRAP]
> **Statistics that say nothing.** Nearly every file has minimum and maximum, but in shuffled data each row group covers everything. A filter reads the full file, although "Parquet has statistics". Sort before writing.

> [!TRAP]
> **Changing a row in a Parquet file.** You can't edit it in place. You write a new file and replace the old one. A process that needs daily corrections needs partitions that it can rewrite, or a table format.

> [!TRAP]
> **Letting the reader guess CSV types.** The guess depends on the rows it looks at. It can be right in the test and wrong on the day when the first product code with a letter arrives. State the types and refuse what doesn't fit.

## Interview questions

### Q1. Why would you store analytics data as Parquet and not as CSV?

Parquet stores columns with their types. A query that needs three columns of forty reads only those. Each file has minimum and maximum values per block, so a filter on a date can skip most of it. Encodings such as dictionaries make the columns small, and the types are stored in the file.

CSV has none of this. The reader must parse all text, guess the types, and read each row to the end. In a small test, the same report took about twenty times as long on CSV.

CSV is better in one way: everybody can write and open it. So I accept it from partners, check it with explicit types, and convert it to Parquet as the first step. For single records that travel through a queue, I'd use Avro, JSON or Protobuf, because Parquet needs many rows to be worth it.

### Q2. Describe the structure of a Parquet file.

The file is divided into row groups, each with a slice of the rows, often around a hundred megabytes. Inside a row group each column is stored separately as a column chunk, and a chunk consists of pages of up to about a megabyte. Pages are encoded and compressed.

At the end comes the footer. It has the schema, the position of every column chunk, and statistics such as minimum, maximum and the number of nulls.

A reader starts with the footer. It decides which row groups can match the filter and which columns it needs, then fetches only those byte ranges. The row group is also the unit of parallel work: with one huge row group, most engines can't split the file between eight threads. And since the footer comes last, a file from an interrupted write can't be opened, which protects me from half data.

### Q3. What is the small files problem, and how do you solve it?

Each file has a fixed cost: find it, open it, read its footer, plan it. With thousands of tiny files this cost dominates, and compression works badly on a few rows. In a test with the same rows, 1,008 files took about 160 times as long as one file on a local disk. On object storage each file also needs requests with their own delay and price.

They come from streaming jobs that write every minute, from too fine partitions, and from many parallel writers that each create a file per partition.

I'd fix the source first: write less often, reduce the partitions, gather rows before writing. Then I'd run compaction regularly: read the small files of closed days and write a few large ones, sorted. With a table format such as Iceberg, compaction swaps the files in one step, so running queries aren't disturbed. I watch the average file size per table as a metric.

### Q4. How do you choose the partitioning of a data lake table?

I start from the queries: which filter is in nearly all of them? Usually a date. Then I calculate the size of one partition. At 2 GB a day, a daily partition is good. At 20 MB a day, I'd use months.

I avoid columns with many values, such as customer or product. They create thousands of folders with tiny files. For those I sort the data inside the partition, so the statistics help.

I also think about maintenance. A partition is the natural unit for loading again and for deleting old data: replace yesterday, drop the year 2023. So I prefer the date that my loads work with, and I write down whether it's the date of the event or of arrival. Late events make this choice matter. With Iceberg or Delta I can change the layout later without a complete rewrite, but with plain folders a change means moving everything.

### Q5. A query on a 200 GB Parquet table reads everything, although it filters on one day. What could be the reason?

First, the filter may hide the column: a function such as formatting the date as text, or a comparison with a different type. I rewrite it as a range on the column itself and look at the plan.

Second, the data may not be ordered. If every file holds rows of many days, minimum and maximum are wide and nothing can be skipped. That happens when files are written in order of arrival by many workers.

Third, the statistics may be missing or useless, because of an old writer or because the date is stored as text in a format that doesn't sort by time.

Fourth, the files are partitioned by another column, such as the load date, and the query filters on the event date.

I'd open the footer of two files and print minimum and maximum. That takes a minute and tells me which of these it is. The usual repair is to rewrite the table sorted or partitioned by day.

### Q6. What is wrong with this job that saves events from Kafka as Parquet files?

```python
for event in consumer:
    table = pa.Table.from_pylist([event.value])
    name = f"events/{uuid4()}.parquet"
    pq.write_table(table, name)
    consumer.commit()
```

It writes one Parquet file per event. A file with one row is mostly footer, so storage grows many times over, and after a day there are perhaps millions of files that no query can open in reasonable time. It also commits after each message, which is slow.

I'd collect events in memory and write a file when there are, say, 100,000 rows or when five minutes have passed. The commit comes after the file is safely stored, so a crash repeats some events but loses none. For that I need an event id, to remove repeats later.

The schema is a risk as well: `from_pylist` derives types from the values, so a field that is null once gets another type. I'd pass a fixed schema and send events that don't fit to a separate place. If minutes matter and files stay small, I'd add a compaction job each hour.

### Q7. How do Avro and Parquet differ, and when do you use each?

Avro stores complete records one after another, in binary form, with the schema in the file header. Writing one record is cheap, and reading a record gives all its fields. It has clear rules for how a schema may change. That fits messages in Kafka and landing zones, where records arrive one by one and are processed whole.

Parquet stores columns in groups of many rows. A writer must collect rows before it can write well. Reading three columns out of a hundred is very cheap. That fits tables that people query.

A common chain is: Avro in the stream, a job that collects some minutes, Parquet in the lake. I wouldn't store tables for analysts as Avro, because each query would read all fields. And I wouldn't send single events as Parquet, because the description would be larger than the content.

### Q8. Which compression would you choose, and what do you look at?

For tables that are read often I'd choose zstd. It gives clearly smaller files than snappy and still unpacks fast. Less data over the network usually wins against a little more CPU. Snappy is the older default, a bit cheaper to write, and every tool knows it.

Before the choice I check who reads the files. An old engine that doesn't know zstd fails to read them. I also check that the size problem isn't caused by something else: random order, a column with unique text, or tiny row groups. In one test, a dictionary alone made a file less than half as large before any compression.

Gzip compresses well and is slow. For a CSV it has another disadvantage: one gzip file can't be split, so a single worker has to unpack it from the start.

### Q9. Partners send you CSV files every day. How do you make the load safe?

I treat the file as untrusted. I store the original unchanged, with its name, the time and a hash, so that I can load it again and notice when the same file arrives twice.

Then I read it with explicit types: codes as text, dates with a fixed format, decimals as decimals. I check the header against the expected columns, the number of rows against the last days or a control total, and required fields for nulls. A row that doesn't fit goes to a table for rejected rows with a reason. If more than, for example, one percent is rejected, the load stops and somebody asks the partner.

Only then I write Parquet and make it visible to others. I'd also ask the partner for a better format or an API, but I plan as if CSV stays, because it usually does.

### Q10. A new column appears in some files of a table. How do you handle schema changes in a lake?

I separate harmless and dangerous changes. A new optional column is harmless: old files give null. A changed type or a renamed column is dangerous, because some readers fail and others silently show null.

With plain Parquet folders, each reader decides by itself. DuckDB, for example, took the columns of the first file and left out the new one until I asked for a union by name. So I'd check the schema when a file arrives, compare it with a stored definition, and let only allowed changes through.

For tables that many people use, I'd move to Iceberg or Delta. They store one schema for the table, and Iceberg gives each column an id, so that a rename doesn't break old files. The rule with the producers stays the same: add columns freely, and announce everything else before it happens.

### Q11. How large should Parquet files and row groups be?

As a start: files of 128 to 512 MB, row groups of about 128 MB or up to a million rows. Larger files mean fewer requests. Row groups should be large enough to compress well and small enough so that a filter can skip some, and there should be enough of them to keep all threads busy.

But I'd look at the real use. If a job rewrites a day because of late events, files of 128 MB are cheaper to replace than files of 1 GB. If queries look up a few customers, smaller row groups with sorted data skip better. A table of 10 MB is one file.

Tools have different defaults, some for old Hadoop clusters with much larger blocks. So I set the values explicitly in the writer and check the result by reading the footer of a produced file. The settings I believe in and the files I have are often not the same.

> [!SENIOR]
> Say who pays for the sizes. "The writer wants small, frequent files for freshness, the readers want large ones. We let the stream write small files, and a job compacts each day once it's closed." It shows that you see the conflict and not only the number.

### Q12. Your lake has 40 million files, and queries take minutes before they start. What do you do?

I first find out where the time goes: listing files, reading footers, or planning. With 40 million files it's normally listing and opening, before any data is read.

Then I rank the tables by number of files and average size. Usually a few streaming tables make most of them. For those I stop the growth: longer write intervals, fewer partitions. Otherwise I clean up for ever.

Next I compact old partitions, starting with the ones that are queried most, a few days at a time, with a check of counts and sums. I rewrite only closed days that no load writes to any more, never today's partition.

At the same time I'd move the important tables to a table format. Its metadata lists the files with their statistics, so a query plans without listing folders. I'd set an alarm on the average file size per table, and give each table an owner. Without that, we'd have the same meeting in a year. Compaction costs compute too, so tables that nobody reads are archived and not cleaned.

## Problem solving

### Problem 1: Plan the files

A bicycle rental company collects GPS points: 400 million rows a day, 25 GB a day as compressed Parquet. Queries: always one day or a few days, mostly for one city out of 30. The largest city has a third of the data. Choose partitions, order and file sizes.

#### Solution

**Partition by day.** It's in every filter, and 25 GB is a healthy partition. In a year that makes 365 folders.

**By city as well?** Calculate: 30 cities x 365 days = 10,950 folders a year, on average 25 GB / 30 = 830 MB each. The averages look fine. But a third of the data is in one city, so the other 29 share about 17 GB, 570 MB each. That still works. A new small town with 5 MB a day would get a tiny file, and that's acceptable for a few towns.

**Alternative:** partition by day only, and sort by city inside. Then the statistics skip the other cities. With files of 256 MB, a day has about 100 files, and one average city touches three or four of them. No small files, and one level less.

I'd choose the second. It stays healthy when the company opens 200 small towns. Sort by city, then by time. File size 256 MB, zstd, which gives about 200 row groups a day for parallel reading.

What I'd check afterwards: the footer of three files (is each city in few row groups?) and the plan of the most frequent query.

### Problem 2: The table that got slower

A table with daily partitions was fast in spring. Since summer, a query over 30 days takes ten times as long. The number of rows per day has hardly changed. Folder statistics:

```text
day          files   avg size
2026-05-10   4       210 MB
2026-07-10   960     0.9 MB
2026-07-11   960     0.9 MB
```

What happened, and what do you do, in which order?

#### Solution

The amount of data is the same: 4 x 210 = 840 MB, and 960 x 0.9 = 864 MB. The number of files went from 4 to 960. 960 is 24 hours x 40, so a job with 40 writers now runs each hour, or something close to that. A query over 30 days opens 28,800 files and not 120.

1. **Ask what changed** between May and July. Look at the job's history. Probably the load moved from nightly to hourly, with 40 parallel tasks that each write a file.
2. **Reduce the writers.** One hour has about 36 MB. A single task can write that as one file. That gives 24 files a day.
3. **Compact closed days.** Each night rewrite yesterday into four files, sorted, and compare rows and sums.
4. **Repair the past:** the same job over the days since the change, newest first, because they are read most.
5. **Alarm** when a closed day has more than, say, 20 files.

Is hourly freshness needed at all? If the readers look once a day, going back to the nightly load is the cheapest answer.

## Recap

- CSV has no types. State them yourself, or codes lose their zeros and dates change months.
- Avro and JSON store rows and suit records on the move. Parquet stores columns and suits tables that are read often.
- A Parquet file has row groups, column chunks, pages, and a footer at the end with statistics.
- A reader skips files, then row groups, then columns, and pages if there is an index.
- Skipping needs order. Sort by your most frequent filter, and write filters as ranges.
- Many small files are slow to open and compress badly: 160 times slower in the test. Fix the writer, then compact.
- Partition by something with few values, such as the day. Multiply before you decide.
- Start with files of 128 to 512 MB, row groups of about 128 MB, zstd.
- A folder of files has no owner of its schema. Check it at arrival, or use a table format.
