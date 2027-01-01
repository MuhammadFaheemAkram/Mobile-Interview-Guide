---
title: Swift Coding Problems
summary: Twenty-five classic algorithm and data-structure problems solved in idiomatic Swift, with the collection costs, String rules and talking points that a Swift coding round tests.
level: core
tags: [swift, coding, algorithms, data-structures, collections, strings, live-coding]
checked: 2026-12-23
---

## Overview

iOS coding rounds are usually one or two problems in 45 minutes, typed in a shared editor, a playground or Xcode. The problems are the classic ones: counting and grouping, two pointers, sliding windows, stacks, linked lists, tree and grid traversal, heaps, small dynamic programming, intervals, and design problems such as an LRU cache or a rate limiter. What makes the round specifically a Swift round is the collection model. An interviewer who writes Swift every day will notice immediately if you index a `String` with an `Int` in a loop, call `removeFirst()` on an array used as a queue, or compare class nodes with `==` when you meant `===`.

Every problem below has a statement, examples, the approach and its complexity in the open, and a collapsed solution with Swift-specific notes. Cover the solution, set a timer (15 minutes for the easier ones, 25 for the rest), and talk out loud while you write. The solutions are written to compile in the Swift 6 language mode as plain functions and types, so you can paste them into a package or a playground.

The rule of thumb for the whole page: **convert once, index cheaply.** If a problem walks characters by position, convert the string to `Array(string)` or `Array(string.utf8)` once at the start and work with `Int` indices. Say why when you do it.

## How to run a coding round in Swift

The code is half the score. The other half is how you get there, and Swift gives you specific things to say at each step.

1. **Clarify (2 minutes).** Ask about input size, empty input, duplicates, negative numbers, and above all the character set. "Is the input ASCII, or should I treat it as full Unicode with grapheme clusters?" is a Swift-specific question that interviewers love, because the answer changes the data structure you use.
2. **Work an example by hand (1 minute).** One normal case, one edge case. Write them as comments; you will turn them into a test later.
3. **State the approach and the Big O before typing.** "One pass with a dictionary, O(n) time, O(k) space for k distinct characters. I will convert the string to an array of `UInt8` first so indexing is O(1)."
4. **Write small pieces with clear names.** Prefer a free function with a good signature over a class. Use `guard` for early exits, and return an optional rather than a magic `-1` when "not found" is a real outcome.
5. **Test out loud, then for real.** Walk your examples through the code. If you are in Xcode, write a two-line Swift Testing test; a parameterised `@Test(arguments:)` covers your examples in one go.
6. **Follow-ups.** Concurrency (would you make it an actor?), memory (could this be a stream?), and API shape (would you return a lazy sequence?).

```mermaid
flowchart LR
  A["Clarify input and character set"] --> B["Example by hand"]
  B --> C["Approach and Big O"]
  C --> D["Code in small pieces"]
  D --> E["Test out loud or with @Test"]
  E --> F["Follow-ups: concurrency, memory, API"]
```

> [!TIP]
> If the interviewer does not care about Unicode, say so explicitly and switch to bytes: "I will assume ASCII and work on `utf8` bytes, which makes every index O(1). For full Unicode I would use `Array(string)` of `Character`, which costs one O(n) conversion and 16 bytes per character." That one sentence shows you know both models and chose deliberately.

> [!SENIOR]
> Seniors talk about API shape and testability without being asked: injecting the current time into a rate limiter instead of calling `ContinuousClock.now` inside it, returning `Int?` instead of `-1`, making a cache an actor or protecting it with a `Mutex` when it will be shared, and naming the test cases they would write. One sentence on each is enough; do not let it eat the coding time.

## How it works under the hood

You do not need the standard library source, but you do need the cost model. These are the facts that decide whether a solution is O(n) or quietly O(n²).

### Array

`Array` is a value type backed by a contiguous, heap-allocated, reference-counted buffer. Copying an array copies a reference to the buffer; the elements are copied only when one copy is mutated while the buffer is shared (**copy-on-write**). Appending is amortised O(1): when the buffer is full, Swift allocates a larger one (roughly double) and moves the elements. Removing from the end is O(1). Inserting or removing at the front shifts every element, so it is O(n).

Passing an array to a function does not copy it. Mutating it inside the function does, unless you pass it `inout`. In a recursive backtracking solution, an `inout` path array plus `append` and `removeLast` avoids allocating a new array on every call.

### String and Character

Since Swift 5, native strings are stored as **UTF-8**. Strings of up to 15 UTF-8 bytes are stored inline with no heap allocation (the small-string optimisation). A `Character` is an **extended grapheme cluster**: what a user sees as one character, which can be several Unicode scalars (`"e"` plus a combining accent, a flag, a family emoji). That has three consequences:

- `string.count` is O(n), because Swift must walk the bytes to find grapheme boundaries.
- `String.Index` is an opaque position, not an `Int`. `s.index(s.startIndex, offsetBy: k)` is O(k). An `Int` subscript would hide an O(n) cost inside what looks like O(1), so Swift does not offer one.
- Two strings that are canonically equivalent compare equal even if their bytes differ (`"é"` precomposed equals `"e\u{301}"`). Comparison is therefore more expensive than a byte compare.

The views are your tools: `s.utf8` (bytes, the native storage, cheapest), `s.unicodeScalars`, `s.utf16` (what `NSString` and `NSRange` use), and the `String` itself (characters).

### Dictionary and Set

Both are hash tables with open addressing and linear probing. Lookup, insert and remove are O(1) on average. Hashing uses SipHash-1-3 with a random seed per process, so **iteration order is not stable**: it can differ between runs of the same program. Never rely on it in an answer or a test. (Setting the `SWIFT_DETERMINISTIC_HASHING` environment variable turns the seed off, which is occasionally useful for debugging, never for correctness.)

### Complexity table

| Operation | Cost | Note |
| --- | --- | --- |
| `array[i]`, `array.append`, `popLast` | O(1), append amortised | Contiguous buffer |
| `array.insert(_, at: 0)`, `removeFirst()` | O(n) | Shifts every element |
| `array.contains`, `firstIndex(of:)` | O(n) | Linear scan |
| `array.sort()`, `sorted()` | O(n log n) | In place versus copy |
| `dict[key]`, `set.contains`, `insert` | O(1) average | Hash table |
| `string.count` | O(n) | Walks grapheme boundaries |
| `string.isEmpty`, `string.utf8.count` | O(1) | `utf8.count` is O(1) for native strings |
| `s.index(s.startIndex, offsetBy: k)` | O(k) | Never inside a loop |
| `Array(string)`, `Array(string.utf8)` | O(n) once | Then O(1) indexing |
| `s.hasPrefix`, `==` | O(n) | Unicode-aware comparison |
| `reversed()` on an array | O(1) | Returns a lazy `ReversedCollection` view |

```mermaid
flowchart TD
  A["Problem walks characters by position?"] -->|"No, only sequential"| B["Iterate the String directly"]
  A -->|"Yes"| C{"Unicode required?"}
  C -->|"No, ASCII is fine"| D["Array of UInt8 from s.utf8"]
  C -->|"Yes"| E["Array(s) of Character"]
  D --> F["O(1) index, 1 byte each"]
  E --> G["O(1) index, 16 bytes each"]
```

## Code examples

### A toolkit you will reach for in every round

```swift
// Counting: one hash lookup per element, mutated in place.
let words = ["swift", "kotlin", "swift", "dart", "kotlin", "swift"]
let counts = words.reduce(into: [String: Int]()) { $0[$1, default: 0] += 1 }

// Grouping and building dictionaries.
let byLength = Dictionary(grouping: words, by: \.count)        // [Int: [String]]
let firstSeen = Dictionary(words.enumerated().map { ($1, $0) },
                           uniquingKeysWith: { first, _ in first }) // word -> first index

// Sort by count descending, then alphabetically. Tuples compare left to right.
let ranked = counts.sorted { ($1.value, $0.key) < ($0.value, $1.key) }
print(ranked.map(\.key)) // ["swift", "kotlin", "dart"]

// Characters and bytes.
let text = "Hello, Swift"
let chars = Array(text)          // [Character]: O(n) once, then O(1) indexing
let bytes = Array(text.utf8)     // [UInt8]: cheapest when ASCII is enough
let lowerA = UInt8(ascii: "a")
let ascii = Character("A").asciiValue // Optional(65)
let isLetter = chars[0].isLetter      // true

// 2D grid: value semantics, so rows are independent copies (unlike some languages).
var grid = Array(repeating: Array(repeating: 0, count: 3), count: 2)
grid[0][0] = 1 // Only row 0 changes.

// Iteration helpers.
for i in stride(from: 10, to: 0, by: -3) { print(i, terminator: " ") } // 10 7 4 1
for (a, b) in zip([1, 2, 3], [4, 5, 6]) { print(a * b, terminator: " ") } // 4 10 18
print()
```

### Binary search: lower bound

Several problems below need "first index whose element is not less than x". Write it once and reuse it.

```swift
extension Array where Element: Comparable {
    /// First index whose element is >= `value`. The array must be sorted ascending.
    /// Returns `count` when every element is smaller.
    func lowerBound(of value: Element) -> Int {
        var low = 0
        var high = count
        while low < high {
            let mid = low + (high - low) / 2 // No overflow, unlike (low + high) / 2.
            if self[mid] < value {
                low = mid + 1
            } else {
                high = mid
            }
        }
        return low
    }
}

let sortedScores = [10, 20, 20, 30]
print(sortedScores.lowerBound(of: 20)) // 1
print(sortedScores.lowerBound(of: 25)) // 3
print(sortedScores.lowerBound(of: 99)) // 4
```

### Reading input on a judge site

Some screening platforms feed input through standard input instead of calling your function.

```swift
// First line: n. Second line: n space-separated integers.
if let first = readLine(), let n = Int(first),
   let line = readLine() {
    let numbers = line.split(separator: " ").compactMap { Int($0) }
    assert(numbers.count == n)
    print(numbers.reduce(0, +))
}
```

### Testing your answer in Xcode

```swift
import Testing

@Test(arguments: [
    ("abcabcbb", 3),
    ("bbbbb", 1),
    ("pwwkew", 3),
    ("", 0),
])
func longestSubstringWithoutRepeats(input: String, expected: Int) {
    #expect(lengthOfLongestSubstring(input) == expected)
}
```

## Pitfalls and interview traps

> [!TRAP]
> **Indexing a String with an offset inside a loop.** `s[s.index(s.startIndex, offsetBy: i)]` is O(i), so a loop over it is O(n²). Convert once with `Array(s)` or `Array(s.utf8)`, or walk `String.Index` values with `s.index(after:)`.

> [!TRAP]
> **Using an array as a queue with `removeFirst()`.** Each call is O(n), so a BFS becomes O(n²). Keep a `head` index into the array, use two stacks, or use `Deque` from `swift-collections` if packages are allowed.

> [!TRAP]
> **Relying on Dictionary or Set iteration order.** It is seeded per process and changes between runs. If the expected output has an order ("first seen", "sorted by count"), build that order explicitly.

> [!TRAP]
> **`split` drops empty pieces by default.** `"a,,b".split(separator: ",")` gives `["a", "b"]`. Pass `omittingEmptySubsequences: false` when empty fields matter, for example when parsing CSV.

> [!TRAP]
> **Integer overflow traps.** Swift arithmetic on `Int` crashes on overflow instead of wrapping. Products and sums of large inputs can overflow. Use `multipliedReportingOverflow(by:)`, wider types, or the wrapping operators `&+` and `&*` when wrapping is the intent, as in hashing.

> [!TRAP]
> **`==` versus `===` for class nodes.** Linked-list and graph problems ask whether two references are the *same node*. That is identity, `===`. A class that is not `Equatable` will not compile with `==`, and one that is compares values, which is the wrong question.

> [!WARNING]
> **Mutating a copy in a `for` loop.** `for var item in items { item.count += 1 }` changes a copy of each element, and the array is unchanged. Use `for i in items.indices { items[i].count += 1 }`.

> [!WARNING]
> **Deep recursion.** Secondary threads on iOS have small stacks (512 KB by default; the main thread has more). A recursive DFS on a 10,000-node path, or deallocating a very deep tree whose nodes release each other recursively, can overflow the stack. Mention the iterative version when input can be large.

## Interview questions

### Q1. Why can't you subscript a Swift String with an Int?

Because a `Character` is a grapheme cluster of variable length in UTF-8 storage, so finding the k-th character requires walking from the start. An `Int` subscript would look O(1) while being O(n), and a loop that used it would silently become O(n²). Swift makes the cost visible: you use `String.Index` and call `index(_:offsetBy:)`, which is documented as O(k). In coding problems the idiomatic move is to convert once, `let chars = Array(s)` or `let bytes = Array(s.utf8)`, and then use `Int` indices on the array. When you only walk forward, you do not need to convert at all: `for ch in s` is a single O(n) pass.

### Q2. When do you use `Character`, `Unicode.Scalar` and `UInt8`?

Use `Character` when the problem is about what users perceive as characters: reversing a name with emoji, counting letters in user input. Use `Unicode.Scalar` when you need code points, for example checking membership in a `CharacterSet` or handling escapes in a tokenizer. Use `UInt8` from `utf8` for ASCII problems such as parsing digits, checking brackets or palindromes over alphanumerics: it is the native storage, indexing an `Array<UInt8>` is O(1), each element is one byte instead of 16, and comparisons are integer compares. Say which one you chose and why. Choosing bytes for a problem that says "Unicode" is wrong; choosing `Character` for a parser on a hot path is slow.

### Q3. What is the complexity of `removeFirst()` on an Array, and what do you use for a queue?

`removeFirst()` is O(n) because every remaining element shifts down one slot. For a queue in a BFS, the simplest correct pattern is an array plus a `head` index: append to the end, read `queue[head]` and increment `head`. Memory grows until the loop ends, which is fine for a bounded traversal. For a long-lived queue use two stacks (an inbox and an outbox, amortised O(1)) or `Deque` from `swift-collections`, a ring buffer with O(1) operations at both ends. Never use `insert(_:at: 0)` for a stack either; use `append` and `popLast`.

### Q4. How does copy-on-write affect helper functions in a coding answer?

Passing an array into a function shares the buffer, so it is O(1). The first mutation of a shared buffer copies the whole array, O(n). If a recursive helper mutates a parameter that it received as a value (`var path = path; path.append(x)`), every call pays a full copy, and a backtracking solution becomes much slower than its Big O suggests. Pass mutable state as `inout`, mutate in place, and undo the change after the recursive call (`path.append(x); recurse(&path); path.removeLast()`). For read-only parameters nothing needs to change: sharing the buffer costs nothing.

### Q5. Why is `counts[key, default: 0] += 1` the idiomatic way to count?

It reads clearly and it is efficient. The `default:` subscript has a `_modify` accessor, so `+=` mutates the stored value in place with one hash lookup, and when the key is missing it inserts the default first. The alternatives either look up twice (`counts[key] = (counts[key] ?? 0) + 1`) or are noisier. For building a whole dictionary at once, `reduce(into:)` with the same subscript avoids creating intermediate dictionaries, and `Dictionary(_:uniquingKeysWith:)` builds one from pairs in a single call when you have a merge rule such as `+`.

### Q6. What does `Dictionary(grouping:by:)` return, and what should you say about its order?

It returns `[Key: [Element]]`, where each array keeps the elements in their original relative order. The dictionary itself has no meaningful order: its iteration order depends on the per-process hash seed. So `Array(Dictionary(grouping: words, by: key).values)` gives correct groups in an unpredictable order. If the problem or the test expects groups in first-seen order, build the groups yourself with a `[Key: Int]` map from key to group index plus an array of groups, or sort the result. In tests, compare sets of groups or sort both sides.

### Q7. What is a Substring and why does it matter?

`Substring` is a view into another string's storage: slicing (`s.prefix(3)`, `split`, ranges) is O(1) and copies nothing. The catch is that a `Substring` keeps the entire original string alive. That is perfect for temporary work inside a function and a memory leak if you store substrings of a large document in a long-lived array. Convert with `String(sub)` when the value outlives the function. In coding answers, pass `some StringProtocol` or accept `Substring` in helpers that are called on slices to avoid needless copies.

### Q8. When does `reserveCapacity` help, and when does it hurt?

It helps when you know the final size up front and will append many elements: building an output array of `n` items, filling a dictionary with `n` keys, appending characters to a result string. It saves the repeated grow-and-copy steps. It hurts when called repeatedly with small increments, for example `reserveCapacity(count + 1)` inside a loop, because it can defeat the geometric growth and turn appends into O(n) each. Call it once, before the loop, with the final size or a good upper bound. For a dictionary, `Dictionary(minimumCapacity:)` does the same.

### Q9. What are lazy collections and when would you use one in an answer?

`.lazy` turns `map`, `filter` and friends into views that compute on demand instead of building intermediate arrays. `numbers.lazy.filter(isPrime).map { $0 * $0 }.first(where: { $0 > 1000 })` stops at the first match and allocates nothing in between. Use it when you chain several transformations and consume only part of the result, or when the source is huge. Avoid it when you will iterate the result several times: each pass recomputes the closures. Also note that a lazy chain stored in a property captures its closures, which makes types and debugging harder; in an answer, keep it local.

### Q10. Which numeric pitfalls do you mention in Swift coding rounds?

Overflow traps rather than wrapping, so sums and products of large inputs need care: use `Int` (64-bit on iOS devices), check with `addingReportingOverflow`, or use wrapping operators only when wrapping is intended. Integer division truncates toward zero and `%` takes the sign of the dividend, so `-7 / 2` is `-3` and `-7 % 2` is `-1`; a "round up" or "modulo into range" formula must handle negatives, for example `((a % n) + n) % n`. `Double` cannot represent most decimal fractions, so use integer minor units or `Decimal` for money. And `mid = (low + high) / 2` can overflow on huge ranges; `low + (high - low) / 2` cannot.

### Q11. Should tree and linked-list nodes be classes, structs or indirect enums?

Nodes that are shared, mutated in place, or compared by identity should be classes: linked lists where you rewire `next`, graphs with cycles, LRU cache nodes. A struct cannot contain itself directly, and copying a struct tree would copy the whole tree on mutation. An `indirect enum` is a good fit for immutable recursive values such as an expression tree or a persistent list, and it gives you exhaustive pattern matching. In interviews, use `final class` for mutable structures and say why. Mention the cost: classes mean ARC traffic and possible deep recursive deallocation for very deep structures.

### Q12. Is Swift's sort stable, and how do you sort by several keys?

Yes. The standard library sort is a merge-based algorithm, and its documentation guarantees that it is stable: elements that compare equal keep their relative order. If your answer depends on stability, say so, or make the order explicit by breaking ties on a secondary key. For multiple keys, compare tuples, which compare element by element: `items.sorted { ($0.priority, $0.name) < ($1.priority, $1.name) }`. To reverse one key, swap the sides for that key only. Use `sort()` to sort in place (it still needs a temporary merge buffer, so it is not O(1) space) and `sorted()` to get a new array.

### Q13. How would you make a coding answer safe to call from several threads?

First decide whether it needs to be shared at all; most algorithm functions are pure and therefore safe. For a stateful type such as a cache or rate limiter there are three options. Make it an `actor`, which serialises access and makes callers `await`; this is the default for new Swift code. Protect the state with `Mutex` from the `Synchronization` module (iOS 18+), which keeps a synchronous API and is very cheap for short critical sections. Or, for older deployment targets, use a serial `DispatchQueue` or `OSAllocatedUnfairLock`. Avoid marking a class `@unchecked Sendable` without a lock inside it. Say which one you would pick and why: an actor when callers are already async, a mutex when the API must stay synchronous.

### Q14. How do you test a coding solution quickly with Swift Testing?

Write one parameterised test that covers your hand-worked examples and edge cases: `@Test(arguments: [("abcabcbb", 3), ("", 0)]) func longest(input: String, expected: Int) { #expect(lengthOfLongestSubstring(input) == expected) }`. Each argument runs as its own test case, so a failure names the input. Use `#require` when a later line depends on an optional being non-nil. For randomised confidence, compare your optimised solution against a brute-force one on random inputs in a loop. Mentioning this property-style check is a strong senior signal even if you do not write it.

### Q15. When is recursion a risk on iOS, and what do you do about it?

When recursion depth grows with input size: DFS on a long path, recursive tree height on a degenerate tree, recursive descent over deeply nested JSON. Secondary threads have 512 KB stacks by default, so a few thousand frames can be enough to crash. The fix is an explicit stack (an array of nodes or of `(node, state)` pairs) or a BFS. A subtle Swift case is deallocation: releasing the root of a very deep tree releases its children recursively, which can overflow. Recent compilers free a simple singly linked chain (one strong `next` of the node's own type) in a loop, but not a node with two strong links or an array of children. For those, detach the nodes in a loop, using an explicit stack, before releasing the root.

### Q16. What do you say about swift-collections in a coding round?

That it is Apple's official package with `Deque`, `Heap`, `OrderedSet`, `OrderedDictionary`, `BitSet` and persistent collections, and that you would use it in production when the data structure fits. In an interview, ask whether packages are allowed. If not, write the minimal version you need (a heap is 40 lines, a queue is two arrays) and mention that you would swap in the package. That shows you know the ecosystem and can still implement the structure, which is usually what the interviewer is testing.

## Problem solving

### Arrays and strings

### Problem 1: Reverse the words in a sentence

Return the words of a sentence in reverse order, separated by single spaces, with no leading or trailing spaces.

- `"the sky is blue"` returns `"blue is sky the"`.
- `"  hello   world  "` returns `"world hello"`.

**Approach.** Split on spaces, which drops empty pieces by default, reverse and join. For the follow-up "in place with O(1) extra space", reverse the whole byte array, then reverse each word back.

**Complexity.** O(n) time. The simple version uses O(n) extra space for the pieces; the byte version reverses in place inside its own buffer.

#### Solution

```swift
func reverseWords(_ sentence: String) -> String {
    sentence.split(separator: " ").reversed().joined(separator: " ")
}

/// Follow-up: reverse in place on bytes. Keeps the original spacing.
/// Works for any UTF-8 text because each multi-byte character is reversed twice.
func reverseWordsInPlace(_ sentence: String) -> String {
    var bytes = Array(sentence.utf8)
    bytes.reverse()
    let space = UInt8(ascii: " ")
    var start = 0
    while start < bytes.count {
        var end = start
        while end < bytes.count, bytes[end] != space { end += 1 }
        var i = start, j = end - 1
        while i < j { bytes.swapAt(i, j); i += 1; j -= 1 } // Un-reverse this word.
        start = end + 1
    }
    return String(decoding: bytes, as: UTF8.self)
}

print(reverseWords("  hello   world  "))       // "world hello"
print(reverseWordsInPlace("the sky is blue"))   // "blue is sky the"
```

**Swift notes.** `split` returns `[Substring]`, which shares storage with the input, and `joined(separator:)` builds one new string. `reversed()` on an array is a lazy view, so it allocates nothing. The in-place version swaps bytes by index because `bytes[start..<end].reverse()` would copy: the slice shares the array's buffer, so mutating it triggers copy-on-write for that word. `String(decoding:as:)` repairs invalid UTF-8 with replacement characters instead of failing, which is the right default here.

### Problem 2: Valid anagram

Return whether two strings are anagrams of each other.

- `"listen"`, `"silent"` returns `true`.
- `"rat"`, `"car"` returns `false`.

**Approach.** Count characters in one string and subtract with the other. If the input is lowercase ASCII, use a fixed array of 26 counters indexed by byte. For general Unicode, count `Character` values in a dictionary.

**Complexity.** O(n) time. O(1) space for the 26-counter version, O(k) for k distinct characters otherwise.

#### Solution

```swift
/// Lowercase a-z only. Fastest version: integer counters, no hashing.
func isAnagramASCII(_ a: String, _ b: String) -> Bool {
    guard a.utf8.count == b.utf8.count else { return false } // O(1) for native strings.
    var counts = [Int](repeating: 0, count: 26)
    let base = UInt8(ascii: "a")
    for byte in a.utf8 { counts[Int(byte - base)] += 1 }
    for byte in b.utf8 {
        let slot = Int(byte - base)
        counts[slot] -= 1
        if counts[slot] < 0 { return false } // b has more of this letter.
    }
    return true
}

/// Any Unicode text, comparing user-perceived characters.
func isAnagram(_ a: String, _ b: String) -> Bool {
    var counts: [Character: Int] = [:]
    for ch in a { counts[ch, default: 0] += 1 }
    for ch in b {
        guard let remaining = counts[ch], remaining > 0 else { return false }
        counts[ch] = remaining - 1
    }
    return counts.values.allSatisfy { $0 == 0 }
}

print(isAnagramASCII("listen", "silent")) // true
print(isAnagram("👍🏽ab", "b👍🏽a"))         // true
```

**Swift notes.** `byte - base` traps if the byte is below `"a"`, which is a feature in an interview: it enforces the stated precondition loudly. Say so, or validate with a `guard`. The Unicode version compares `Character` values, so a precomposed `"é"` and `"e"` plus a combining accent count as the same character, which is usually what users expect. Sorting both strings (`a.sorted() == b.sorted()`) is the O(n log n) one-liner; mention it as the brute force.

### Problem 3: Run-length compression

Compress a string by replacing runs of the same character with the character and the run length. Return the original if the result is not shorter.

- `"aabcccccaaa"` returns `"a2b1c5a3"`.
- `"abc"` returns `"abc"`.

**Approach.** Walk the characters once, tracking the current character and its run length. Flush the run when the character changes and once at the end.

**Complexity.** O(n) time, O(n) space for the output.

#### Solution

```swift
func compress(_ s: String) -> String {
    var iterator = s.makeIterator()
    guard var current = iterator.next() else { return s }
    var runLength = 1
    var result = ""
    result.reserveCapacity(s.utf8.count) // A useful result is never longer than the input.

    func flush() {
        result.append(current)
        result += String(runLength)
    }

    while let ch = iterator.next() {
        if ch == current {
            runLength += 1
        } else {
            flush()
            current = ch
            runLength = 1
        }
    }
    flush()
    return result.utf8.count < s.utf8.count ? result : s
}

print(compress("aabcccccaaa")) // a2b1c5a3
print(compress("abc"))         // abc
```

**Swift notes.** The nested function `flush()` captures `result`, `current` and `runLength` by reference, so it sees and mutates the current values; it keeps the two flush sites identical. Comparing `utf8.count` values is O(1), while comparing `count` would walk both strings. Clarify with the interviewer whether lengths are compared in characters or bytes when the input can contain emoji.

### Problem 4: Product of array except self

Return an array where each element is the product of all other elements, without using division.

- `[1, 2, 3, 4]` returns `[24, 12, 8, 6]`.
- `[2, 0, 3]` returns `[0, 6, 0]`.

**Approach.** The answer at `i` is (product of everything left of `i`) times (product of everything right of `i`). Fill the output with prefix products in one pass, then multiply in suffix products in a backward pass.

**Complexity.** O(n) time, O(1) extra space beyond the output.

#### Solution

```swift
func productExceptSelf(_ nums: [Int]) -> [Int] {
    var result = [Int](repeating: 1, count: nums.count)
    var prefix = 1
    for i in nums.indices {
        result[i] = prefix
        prefix *= nums[i]
    }
    var suffix = 1
    for i in nums.indices.reversed() {
        result[i] *= suffix
        suffix *= nums[i]
    }
    return result
}

print(productExceptSelf([1, 2, 3, 4])) // [24, 12, 8, 6]
print(productExceptSelf([2, 0, 3]))    // [0, 6, 0]
```

**Swift notes.** Use `nums.indices` rather than `0..<nums.count`: it reads as intent, and `indices.reversed()` gives the backward pass. Products overflow quickly and Swift traps on overflow; if inputs can be large, say you would use `multipliedReportingOverflow(by:)` or a wider type. Division is excluded because of zeros, which the prefix-suffix approach handles with no special case.

### Hashing

### Problem 5: Two sum

Return the indices of two numbers that add up to a target, or `nil` if none exist.

- `[2, 7, 11, 15]`, target `9` returns `(0, 1)`.
- `[3, 3]`, target `6` returns `(0, 1)`.

**Approach.** One pass. For each number, check whether its complement has been seen; if not, remember the number's index.

**Complexity.** O(n) time, O(n) space. Sorting plus two pointers is O(n log n) and loses the original indices unless you carry them.

#### Solution

```swift
func twoSum(_ nums: [Int], target: Int) -> (Int, Int)? {
    var indexByValue: [Int: Int] = [:]
    indexByValue.reserveCapacity(nums.count)
    for (i, value) in nums.enumerated() {
        if let j = indexByValue[target - value] {
            return (j, i)
        }
        indexByValue[value] = i // Inserted after the check, so an element never pairs with itself.
    }
    return nil
}

if let pair = twoSum([2, 7, 11, 15], target: 9) { print(pair) } // (0, 1)
print(twoSum([1, 2], target: 10) as Any)                         // nil
```

**Swift notes.** `enumerated()` gives offsets starting at zero, not indices. On an `Array` they coincide; on an `ArraySlice` they do not, so use `zip(nums.indices, nums)` when the input may be a slice. Returning an optional tuple is clearer than returning `[-1, -1]`, and the caller is forced to handle the "no answer" case.

### Problem 6: Group anagrams

Group words that are anagrams of each other.

- `["eat", "tea", "tan", "ate", "nat", "bat"]` returns `[["eat", "tea", "ate"], ["tan", "nat"], ["bat"]]` (groups in any order unless you are asked for first-seen order).

**Approach.** Anagrams share a canonical key: the sorted characters. `Dictionary(grouping:by:)` does the grouping in one call. If the order of groups matters, track first-seen order explicitly.

**Complexity.** O(n · k log k) for n words of length up to k. A 26-letter count signature makes the key O(k).

#### Solution

```swift
func groupAnagrams(_ words: [String]) -> [[String]] {
    Array(Dictionary(grouping: words, by: { String($0.sorted()) }).values)
}

/// Same groups, in the order their first word appeared.
func groupAnagramsInOrder(_ words: [String]) -> [[String]] {
    var groupIndex: [String: Int] = [:]
    var groups: [[String]] = []
    for word in words {
        let key = String(word.sorted())
        if let index = groupIndex[key] {
            groups[index].append(word)
        } else {
            groupIndex[key] = groups.count
            groups.append([word])
        }
    }
    return groups
}

print(groupAnagramsInOrder(["eat", "tea", "tan", "ate", "nat", "bat"]))
// [["eat", "tea", "ate"], ["tan", "nat"], ["bat"]]
```

**Swift notes.** `word.sorted()` returns `[Character]`; wrapping it in `String(...)` gives a hashable key. `groups[index].append(word)` mutates the inner array in place because the outer array's subscript yields it through a modify accessor, so there is no copy. In a test of the first version, compare `Set(result.map { $0.sorted() })` against the expected groups, because dictionary order varies between runs.

### Problem 7: First unique character

Return the position of the first character that appears exactly once, or `nil`.

- `"swiftly"` returns `0` (the `s`).
- `"aabbc"` returns `4`.
- `"aabb"` returns `nil`.

**Approach.** Two passes: count every character, then find the first with a count of one.

**Complexity.** O(n) time, O(k) space for k distinct characters.

#### Solution

```swift
/// Returns the character offset. Use the second version when you need a String.Index.
func firstUniqueOffset(_ s: String) -> Int? {
    var counts: [Character: Int] = [:]
    for ch in s { counts[ch, default: 0] += 1 }
    for (offset, ch) in s.enumerated() where counts[ch] == 1 {
        return offset
    }
    return nil
}

func firstUniqueIndex(_ s: String) -> String.Index? {
    var counts: [Character: Int] = [:]
    for ch in s { counts[ch, default: 0] += 1 }
    return s.firstIndex { counts[$0] == 1 }
}

print(firstUniqueOffset("aabbc") as Any) // Optional(4)
if let index = firstUniqueIndex("aabbc") { print("aabbc"[index]) } // c
```

**Swift notes.** Clarify what "position" means. An `Int` offset is what most interviewers expect, but a `String.Index` is what Swift code would use to slice or replace at that position, and converting an offset back to an index costs O(n). For a stream of characters ("first unique so far"), keep counts plus an insertion-ordered list of candidates and drop the head while its count exceeds one.

### Two pointers and sliding window

### Problem 8: Valid palindrome

Return whether a string is a palindrome considering only letters and digits, ignoring case.

- `"A man, a plan, a canal: Panama"` returns `true`.
- `"race a car"` returns `false`.

**Approach.** Two pointers from both ends over the bytes, skipping non-alphanumeric bytes and comparing lowercased bytes.

**Complexity.** O(n) time, O(n) for the byte array (O(1) if you walk `utf8` indices directly).

#### Solution

```swift
func isPalindrome(_ s: String) -> Bool {
    let bytes = Array(s.utf8)
    var left = 0
    var right = bytes.count - 1
    while left < right {
        while left < right, !isAlphanumeric(bytes[left]) { left += 1 }
        while left < right, !isAlphanumeric(bytes[right]) { right -= 1 }
        if lowercased(bytes[left]) != lowercased(bytes[right]) { return false }
        left += 1
        right -= 1
    }
    return true
}

private func isAlphanumeric(_ b: UInt8) -> Bool {
    (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(b)
        || (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(b)
        || (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(b)
}

private func lowercased(_ b: UInt8) -> UInt8 {
    (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(b) ? b + 32 : b
}

/// Unicode-aware version: compares user-perceived characters.
func isPalindromeUnicode(_ s: String) -> Bool {
    let kept = s.lowercased().filter { $0.isLetter || $0.isNumber }
    return kept.elementsEqual(kept.reversed())
}

print(isPalindrome("A man, a plan, a canal: Panama")) // true
print(isPalindromeUnicode("Été, été"))                 // true
```

**Swift notes.** The byte version is the one to write first for an ASCII problem; it never allocates per character. An empty string gives `right == -1`, the loop never runs, and the answer is `true`, which is the conventional result. The Unicode version is shorter but allocates a lowercased copy and a filtered copy; it handles accented letters, which the byte version skips as non-alphanumeric. Emoji are neither letters nor numbers, so both versions ignore them.

### Problem 9: Longest substring without repeating characters

Return the length of the longest substring with no repeated characters.

- `"abcabcbb"` returns `3` (`"abc"`).
- `"bbbbb"` returns `1`.
- `"pwwkew"` returns `3` (`"wke"`).

**Approach.** A sliding window `[start, i]`. Remember the last index where each character was seen. When the current character was last seen inside the window, move `start` just past it.

**Complexity.** O(n) time, O(k) space for k distinct characters.

#### Solution

```swift
func lengthOfLongestSubstring(_ s: String) -> Int {
    var lastSeen: [Character: Int] = [:]
    var start = 0
    var best = 0
    for (i, ch) in s.enumerated() {
        if let previous = lastSeen[ch], previous >= start {
            start = previous + 1 // Jump past the earlier copy.
        }
        lastSeen[ch] = i
        best = max(best, i - start + 1)
    }
    return best
}

print(lengthOfLongestSubstring("abcabcbb")) // 3
print(lengthOfLongestSubstring("pwwkew"))   // 3
print(lengthOfLongestSubstring(""))         // 0
```

**Swift notes.** Iterating with `enumerated()` gives character offsets in one pass, so there is no need to convert to an array: the window is defined by offsets, and you never index back into the string. If the interviewer asks for the substring itself, record the best `start` offset and length, then convert to indices once at the end with `s.index(s.startIndex, offsetBy:)`. For an ASCII-only variant, a 128-element `[Int]` of last positions replaces the dictionary.

### Stacks and queues

### Problem 10: Valid brackets

Return whether every bracket in a string is closed by the same type of bracket in the correct order. Other characters are ignored.

- `"func f() { [1, 2] }"` returns `true`.
- `"([)]"` returns `false`.
- `"(("` returns `false`.

**Approach.** Push opening brackets on a stack. On a closing bracket, the top of the stack must be its partner. At the end the stack must be empty.

**Complexity.** O(n) time, O(n) space in the worst case.

#### Solution

```swift
func hasBalancedBrackets(_ s: String) -> Bool {
    let partner: [Character: Character] = [")": "(", "]": "[", "}": "{"]
    let openers: Set<Character> = ["(", "[", "{"]
    var stack: [Character] = []
    for ch in s {
        if let expected = partner[ch] {
            guard stack.popLast() == expected else { return false }
        } else if openers.contains(ch) {
            stack.append(ch)
        }
    }
    return stack.isEmpty
}

print(hasBalancedBrackets("func f() { [1, 2] }")) // true
print(hasBalancedBrackets("([)]"))                // false
print(hasBalancedBrackets("(("))                  // false
```

**Swift notes.** `stack.popLast() == expected` compares an `Optional<Character>` with a `Character`; Swift promotes the right side to an optional, and an empty stack gives `nil`, which correctly fails. `append` and `popLast` are both O(1), which is why an array is the natural stack. A follow-up is to skip brackets inside string literals, which turns this into a small state machine.

### Problem 11: Days until a warmer temperature

For each day, return how many days you wait for a warmer temperature, or `0` if none comes.

- `[73, 74, 75, 71, 69, 72, 76, 73]` returns `[1, 1, 4, 2, 1, 1, 0, 0]`.

**Approach.** A monotonic stack of indices whose temperatures never increase from bottom to top. A warmer day resolves every colder day on top of the stack.

**Complexity.** O(n) time, because each index is pushed and popped at most once. O(n) space.

#### Solution

```swift
func daysUntilWarmer(_ temperatures: [Int]) -> [Int] {
    var answer = [Int](repeating: 0, count: temperatures.count)
    var waiting: [Int] = [] // Indices of days still waiting, temperatures never increasing.
    for (day, temperature) in temperatures.enumerated() {
        while let last = waiting.last, temperatures[last] < temperature {
            waiting.removeLast()
            answer[last] = day - last
        }
        waiting.append(day)
    }
    return answer
}

print(daysUntilWarmer([73, 74, 75, 71, 69, 72, 76, 73]))
// [1, 1, 4, 2, 1, 1, 0, 0]
```

**Swift notes.** `while let last = waiting.last, condition` is the idiomatic way to loop while a stack is non-empty and its top satisfies a condition. The same monotonic stack pattern answers "next greater element", "largest rectangle in a histogram" and "stock span", so name the pattern when you use it.

### Problem 12: A queue built from two stacks

Implement a generic FIFO queue with amortised O(1) `enqueue` and `dequeue`, without `removeFirst()`.

- Enqueue 1, 2, 3; dequeue returns 1; enqueue 4; dequeuing three times returns 2, 3, 4.

**Approach.** Push into an inbox. Pop from an outbox. When the outbox is empty, move the whole inbox into it reversed. Each element moves once, so the cost is amortised O(1).

**Complexity.** Amortised O(1) per operation, worst case O(n) for the dequeue that refills the outbox.

#### Solution

```swift
struct Queue<Element> {
    private var inbox: [Element] = []
    private var outbox: [Element] = [] // Reversed: the next element to dequeue is last.

    var isEmpty: Bool { inbox.isEmpty && outbox.isEmpty }
    var count: Int { inbox.count + outbox.count }
    var front: Element? { outbox.last ?? inbox.first }

    mutating func enqueue(_ element: Element) {
        inbox.append(element)
    }

    mutating func dequeue() -> Element? {
        if outbox.isEmpty {
            outbox = inbox.reversed()
            inbox.removeAll(keepingCapacity: true)
        }
        return outbox.popLast()
    }
}

var queue = Queue<Int>()
[1, 2, 3].forEach { queue.enqueue($0) }
print(queue.dequeue() as Any) // Optional(1)
queue.enqueue(4)
print([queue.dequeue(), queue.dequeue(), queue.dequeue()].compactMap { $0 }) // [2, 3, 4]
```

**Swift notes.** Because `Queue` is a struct of arrays, it has value semantics for free: copying a queue copies two buffer references, and mutation triggers copy-on-write. `removeAll(keepingCapacity: true)` avoids reallocating the inbox. Mention `Deque` from `swift-collections` as the production answer: a ring buffer with O(1) at both ends and better cache behaviour.

### Linked lists

The next two problems share this node type.

```swift
final class ListNode {
    var value: Int
    var next: ListNode?

    init(_ value: Int, next: ListNode? = nil) {
        self.value = value
        self.next = next
    }
}

extension ListNode {
    static func make(_ values: [Int]) -> ListNode? {
        values.reversed().reduce(nil as ListNode?) { next, value in ListNode(value, next: next) }
    }

    var values: [Int] { sequence(first: self, next: \.next).map(\.value) }
}
```

### Problem 13: Reverse a linked list

Reverse a singly linked list and return the new head.

- `1 -> 2 -> 3 -> 4` returns `4 -> 3 -> 2 -> 1`.
- An empty list returns `nil`.

**Approach.** Walk the list once with three references: the previous node, the current node and the next node. Point each node back at the previous one.

**Complexity.** O(n) time, O(1) space. The recursive version is O(n) stack space.

#### Solution

```swift
func reverseList(_ head: ListNode?) -> ListNode? {
    var previous: ListNode?
    var current = head
    while let node = current {
        current = node.next     // Save the rest of the list.
        node.next = previous    // Point backwards.
        previous = node         // Advance.
    }
    return previous
}

print(reverseList(ListNode.make([1, 2, 3, 4]))?.values ?? []) // [4, 3, 2, 1]
print(reverseList(nil)?.values ?? [])                         // []
```

**Swift notes.** Nodes are a `final class` because the algorithm rewires references in place; a struct would copy. `while let node = current` binds a non-optional each time round, which removes every force unwrap. Mention deallocation: releasing the head of a very long list used to release every next node recursively and could overflow the stack. Recent Swift compilers free a simple chain like this one in a loop; with older compilers, or nodes with more than one strong link, you unlink the nodes iteratively yourself.

### Problem 14: Detect a cycle and find where it starts

Return the node where a cycle begins, or `nil` if the list has no cycle.

- `3 -> 2 -> 0 -> -4`, with `-4` pointing back to `2`, returns the node `2`.

**Approach.** Floyd's tortoise and hare. A slow pointer moves one step and a fast pointer two. If they meet, there is a cycle. Then move one pointer back to the head and advance both one step at a time; they meet at the start of the cycle.

**Complexity.** O(n) time, O(1) space. A `Set<ObjectIdentifier>` of visited nodes is the simpler O(n)-space answer.

#### Solution

```swift
func cycleStart(_ head: ListNode?) -> ListNode? {
    var slow = head
    var fast = head
    while let twoAhead = fast?.next?.next {
        slow = slow?.next
        fast = twoAhead
        if slow === fast {
            // Distance head -> start equals meeting point -> start, going forward.
            var finder = head
            while finder !== slow {
                finder = finder?.next
                slow = slow?.next
            }
            return finder
        }
    }
    return nil
}

/// The simpler answer: remember every node by identity.
func cycleStartWithSet(_ head: ListNode?) -> ListNode? {
    var visited = Set<ObjectIdentifier>()
    var current = head
    while let node = current {
        if !visited.insert(ObjectIdentifier(node)).inserted { return node }
        current = node.next
    }
    return nil
}

let head = ListNode.make([3, 2, 0, -4])
head?.next?.next?.next?.next = head?.next // -4 points back to 2.
print(cycleStart(head)?.value as Any)        // Optional(2)
print(cycleStartWithSet(head)?.value as Any) // Optional(2)
head?.next?.next?.next?.next = nil           // Break the cycle so ARC can free the nodes.
```

**Swift notes.** `===` compares identity and works on optionals of class types. `ObjectIdentifier` is the hashable form of identity, so a set of them is a set of visited nodes, and `insert` returns whether the element was new. Point out the last line: a cyclic list is also a retain cycle, so in a playground those nodes would never be freed unless you break the cycle or make one link `weak`.

### Trees and graphs

The tree problems share this node type.

```swift
final class TreeNode {
    var value: Int
    var left: TreeNode?
    var right: TreeNode?

    init(_ value: Int, _ left: TreeNode? = nil, _ right: TreeNode? = nil) {
        self.value = value
        self.left = left
        self.right = right
    }
}
```

### Problem 15: Level order traversal

Return the values of a binary tree level by level, left to right.

- The tree `3` with children `9` and `20`, where `20` has children `15` and `7`, returns `[[3], [9, 20], [15, 7]]`.

**Approach.** Breadth-first search one level at a time: the next level is every non-nil child of the current level.

**Complexity.** O(n) time, O(w) space for the widest level.

#### Solution

```swift
func levelOrder(_ root: TreeNode?) -> [[Int]] {
    guard let root else { return [] }
    var result: [[Int]] = []
    var level = [root]
    while !level.isEmpty {
        result.append(level.map(\.value))
        level = level.flatMap { [$0.left, $0.right].compactMap { $0 } }
    }
    return result
}

let tree = TreeNode(3, TreeNode(9), TreeNode(20, TreeNode(15), TreeNode(7)))
print(levelOrder(tree)) // [[3], [9, 20], [15, 7]]
```

**Swift notes.** Replacing the whole level array each round avoids the queue problem entirely: there is no `removeFirst()`, and each level is built once. `guard let root` uses the Swift 5.7 shorthand that rebinds a name to its unwrapped value. Variants interviewers ask next: zigzag order (reverse every other level), right side view (`level.last`), and average per level, all one-line changes to the `append`.

### Problem 16: Validate a binary search tree

Return whether a binary tree is a valid BST: every node is greater than all values in its left subtree and less than all values in its right subtree.

- `2` with children `1` and `3` returns `true`.
- `5` with children `1` and `4`, where `4` has children `3` and `6`, returns `false` (`3` is in the right subtree of `5`).

**Approach.** DFS carrying the allowed open interval `(low, high)` for each node. The left child narrows the upper bound to the parent's value; the right child narrows the lower bound.

**Complexity.** O(n) time, O(h) stack space for tree height h.

#### Solution

```swift
func isValidBST(_ root: TreeNode?) -> Bool {
    func check(_ node: TreeNode?, above low: Int?, below high: Int?) -> Bool {
        guard let node else { return true }
        if let low, node.value <= low { return false }
        if let high, node.value >= high { return false }
        return check(node.left, above: low, below: node.value)
            && check(node.right, above: node.value, below: high)
    }
    return check(root, above: nil, below: nil)
}

print(isValidBST(TreeNode(2, TreeNode(1), TreeNode(3)))) // true
let invalid = TreeNode(5, TreeNode(1), TreeNode(4, TreeNode(3), TreeNode(6)))
print(isValidBST(invalid)) // false
```

**Swift notes.** Optional bounds are cleaner than `Int.min` and `Int.max` sentinels, which break when a node holds exactly those values. The classic wrong answer compares each node only with its direct children, which accepts the invalid example above; say why it is wrong. For a degenerate tree with 100,000 nodes in a line, the recursion is deep enough to matter on a 512 KB thread stack, so offer the iterative in-order traversal with an explicit stack, which checks that values strictly increase.

### Problem 17: Number of islands

Given a grid of `"1"` (land) and `"0"` (water), count islands. Land cells connect horizontally and vertically.

- `[["1","1","0"],["1","0","0"],["0","0","1"]]` returns `2`.

**Approach.** Scan every cell. When you find unvisited land, count an island and flood it with BFS, marking each visited cell as water so it is not counted again.

**Complexity.** O(rows × cols) time and O(rows × cols) worst-case queue space.

#### Solution

```swift
func numberOfIslands(_ grid: [[Character]]) -> Int {
    var grid = grid // Local copy; the caller's grid is untouched.
    let rows = grid.count
    let cols = grid.first?.count ?? 0
    let directions = [(1, 0), (-1, 0), (0, 1), (0, -1)]
    var islands = 0

    for r in 0..<rows {
        for c in 0..<cols where grid[r][c] == "1" {
            islands += 1
            grid[r][c] = "0"
            var queue = [(r, c)]
            var head = 0
            while head < queue.count {
                let (row, col) = queue[head]
                head += 1
                for (dr, dc) in directions {
                    let nr = row + dr, nc = col + dc
                    guard nr >= 0, nr < rows, nc >= 0, nc < cols, grid[nr][nc] == "1" else { continue }
                    grid[nr][nc] = "0" // Mark when enqueued, so a cell is never queued twice.
                    queue.append((nr, nc))
                }
            }
        }
    }
    return islands
}

let map: [[Character]] = [["1", "1", "0"], ["1", "0", "0"], ["0", "0", "1"]]
print(numberOfIslands(map)) // 2
```

**Swift notes.** `var grid = grid` shadows the parameter with a mutable copy. Because of copy-on-write the copy happens on the first write, and `grid[nr][nc] = "0"` then mutates the nested arrays in place: the outer subscript yields the row through a modify accessor, so no row is copied per write. The `where` clause on the inner `for` is evaluated on every iteration against the current grid, so cells flooded earlier are skipped. The `head` index turns the array into an O(1) queue.

### Problem 18: Course schedule (topological order)

There are `n` courses labelled `0..<n` and pairs `(course, requires)`. Return an order in which you can take all courses, or `nil` if the requirements contain a cycle.

- `n = 4`, `[(1, 0), (2, 0), (3, 1), (3, 2)]` returns `[0, 1, 2, 3]` (or `[0, 2, 1, 3]`).
- `n = 2`, `[(0, 1), (1, 0)]` returns `nil`.

**Approach.** Kahn's algorithm: count incoming edges for each course, start with courses that have none, and each time you "take" a course, reduce the count of the courses that depend on it. If you take fewer than `n` courses, there is a cycle.

**Complexity.** O(V + E) time and space.

#### Solution

```swift
func courseOrder(_ count: Int, _ requirements: [(course: Int, requires: Int)]) -> [Int]? {
    var dependents = [[Int]](repeating: [], count: count)
    var incoming = [Int](repeating: 0, count: count)
    for (course, requires) in requirements {
        dependents[requires].append(course)
        incoming[course] += 1
    }

    var order = (0..<count).filter { incoming[$0] == 0 } // Doubles as the queue.
    var head = 0
    while head < order.count {
        let current = order[head]
        head += 1
        for next in dependents[current] {
            incoming[next] -= 1
            if incoming[next] == 0 { order.append(next) }
        }
    }
    return order.count == count ? order : nil
}

print(courseOrder(4, [(1, 0), (2, 0), (3, 1), (3, 2)]) as Any) // Optional([0, 1, 2, 3])
print(courseOrder(2, [(0, 1), (1, 0)]) as Any)                 // nil
```

**Swift notes.** The labelled tuple parameter documents the edge direction in the signature; getting that direction wrong is the most common bug in this problem. The `order` array is both the output and the queue. Connect it to iOS work: resolving a dependency-injection graph, ordering module builds, or detecting a circular dependency between feature modules uses exactly this algorithm.

### Heaps

### Problem 19: Write a binary heap, then find the top K frequent elements

Swift's standard library has no priority queue. Implement a generic binary heap with `insert`, `popTop` and `top`, then use it to return the `k` most frequent numbers.

- `[1, 1, 1, 2, 2, 3]`, `k = 2` returns `[1, 2]`.

**Approach.** A binary heap is an array where the children of index `i` are at `2i + 1` and `2i + 2`. Insert appends and sifts up; pop swaps the root with the last element, removes it and sifts down. For top K, count with a dictionary, then keep a min-heap of size `k` ordered by count: when it grows past `k`, pop the least frequent.

**Complexity.** Heap insert and pop are O(log n). Top K is O(n log k) time and O(n) space for the counts.

#### Solution

```swift
struct Heap<Element> {
    private var storage: [Element] = []
    private let isHigherPriority: (Element, Element) -> Bool

    /// `isHigherPriority(a, b)` returns true when `a` should be nearer the top.
    init(by isHigherPriority: @escaping (Element, Element) -> Bool) {
        self.isHigherPriority = isHigherPriority
    }

    var count: Int { storage.count }
    var isEmpty: Bool { storage.isEmpty }
    var top: Element? { storage.first }

    mutating func insert(_ element: Element) {
        storage.append(element)
        siftUp(from: storage.count - 1)
    }

    @discardableResult
    mutating func popTop() -> Element? {
        guard !storage.isEmpty else { return nil }
        storage.swapAt(0, storage.count - 1)
        let top = storage.removeLast()
        if !storage.isEmpty { siftDown(from: 0) }
        return top
    }

    private mutating func siftUp(from index: Int) {
        var child = index
        while child > 0 {
            let parent = (child - 1) / 2
            guard isHigherPriority(storage[child], storage[parent]) else { return }
            storage.swapAt(child, parent)
            child = parent
        }
    }

    private mutating func siftDown(from index: Int) {
        var parent = index
        while true {
            let left = 2 * parent + 1
            let right = left + 1
            var best = parent
            if left < storage.count, isHigherPriority(storage[left], storage[best]) { best = left }
            if right < storage.count, isHigherPriority(storage[right], storage[best]) { best = right }
            if best == parent { return }
            storage.swapAt(parent, best)
            parent = best
        }
    }
}

extension Heap where Element: Comparable {
    static var minHeap: Heap { Heap(by: <) }
    static var maxHeap: Heap { Heap(by: >) }
}

func topKFrequent(_ nums: [Int], _ k: Int) -> [Int] {
    let counts = nums.reduce(into: [Int: Int]()) { $0[$1, default: 0] += 1 }
    // Min-heap by count: the least frequent of the current top k sits on top.
    var heap = Heap<(value: Int, count: Int)>(by: { $0.count < $1.count })
    for (value, count) in counts {
        heap.insert((value, count))
        if heap.count > k { heap.popTop() }
    }
    var result: [Int] = []
    while let item = heap.popTop() { result.append(item.value) }
    return result.reversed() // Most frequent first.
}

print(topKFrequent([1, 1, 1, 2, 2, 3], 2)) // [1, 2]

var numbers = Heap<Int>.minHeap
[5, 1, 4, 2].forEach { numbers.insert($0) }
print(numbers.popTop() as Any, numbers.popTop() as Any) // Optional(1) Optional(2)
```

**Swift notes.** The comparator is stored, so the same heap works for any element, including tuples and structs, without a `Comparable` conformance. `Heap(by: <)` passes the `<` operator as a function. Ties between equal counts come out in dictionary order, which varies between runs; if the interviewer wants a deterministic tie-break, add it to the comparator. Mention the alternatives: bucket sort by frequency is O(n), and `Heap` in `swift-collections` is a ready-made min-max heap.

### Dynamic programming

### Problem 20: Coin change

Return the fewest coins needed to make an amount, or `nil` if it cannot be made. Each coin value can be used any number of times.

- `coins = [1, 2, 5]`, `amount = 11` returns `3` (5 + 5 + 1).
- `coins = [2]`, `amount = 3` returns `nil`.

**Approach.** Bottom-up DP. `best[v]` is the fewest coins for value `v`. For each value, try every coin that fits and take the minimum of `best[v - coin] + 1`.

**Complexity.** O(amount × coins) time, O(amount) space.

#### Solution

```swift
func fewestCoins(_ coins: [Int], amount: Int) -> Int? {
    precondition(coins.allSatisfy { $0 > 0 }, "Coin values must be positive")
    guard amount > 0 else { return amount == 0 ? 0 : nil }
    let unreachable = Int.max
    var best = [Int](repeating: unreachable, count: amount + 1)
    best[0] = 0
    for value in 1...amount {
        for coin in coins where coin <= value && best[value - coin] != unreachable {
            best[value] = min(best[value], best[value - coin] + 1)
        }
    }
    return best[amount] == unreachable ? nil : best[amount]
}

print(fewestCoins([1, 2, 5], amount: 11) as Any) // Optional(3)
print(fewestCoins([2], amount: 3) as Any)        // nil
```

**Swift notes.** The `best[value - coin] != unreachable` check is not only a speed-up: without it, `Int.max + 1` traps on overflow. A Java solution would silently wrap to a negative number instead. A greedy "largest coin first" answer is wrong for coin sets like `[1, 3, 4]` and amount `6` (greedy gives 4 + 1 + 1, optimal is 3 + 3); have that counterexample ready.

### Problem 21: Longest increasing subsequence

Return the length of the longest strictly increasing subsequence.

- `[10, 9, 2, 5, 3, 7, 101, 18]` returns `4` (for example `2, 3, 7, 18`).

**Approach.** Keep `tails`, where `tails[i]` is the smallest possible tail of an increasing subsequence of length `i + 1`. For each number, binary search the first tail that is not smaller; replace it, or append if there is none. The length of `tails` is the answer.

**Complexity.** O(n log n) time, O(n) space. The textbook DP is O(n²).

#### Solution

```swift
func lengthOfLIS(_ nums: [Int]) -> Int {
    var tails: [Int] = []
    for n in nums {
        let i = tails.lowerBound(of: n) // From the toolkit above.
        if i == tails.count {
            tails.append(n)
        } else {
            tails[i] = n
        }
    }
    return tails.count
}

/// The O(n²) DP, worth writing first if you do not remember the trick.
func lengthOfLISQuadratic(_ nums: [Int]) -> Int {
    guard !nums.isEmpty else { return 0 }
    var longestEndingAt = [Int](repeating: 1, count: nums.count)
    for i in nums.indices {
        for j in 0..<i where nums[j] < nums[i] {
            longestEndingAt[i] = max(longestEndingAt[i], longestEndingAt[j] + 1)
        }
    }
    return longestEndingAt.max() ?? 0
}

print(lengthOfLIS([10, 9, 2, 5, 3, 7, 101, 18]))          // 4
print(lengthOfLISQuadratic([10, 9, 2, 5, 3, 7, 101, 18])) // 4
```

**Swift notes.** `tails` is not itself a valid subsequence; it only has the right length. Say that before the interviewer asks. Using `lowerBound` gives a strictly increasing subsequence; an upper bound would allow equal elements. `longestEndingAt.max()` returns an optional because the array could be empty; `?? 0` unwraps it, and the guard only makes the empty case explicit.

### Intervals

### Problem 22: Merge overlapping intervals

Merge all overlapping intervals.

- `[1...3, 2...6, 8...10, 15...18]` returns `[1...6, 8...10, 15...18]`.
- `[1...4, 4...5]` returns `[1...5]` (touching closed intervals overlap).

**Approach.** Sort by start. Walk the sorted list; if an interval starts before or at the end of the last merged one, extend it, otherwise start a new one.

**Complexity.** O(n log n) time for the sort, O(n) space for the output.

#### Solution

```swift
func mergeIntervals(_ intervals: [ClosedRange<Int>]) -> [ClosedRange<Int>] {
    var merged: [ClosedRange<Int>] = []
    for interval in intervals.sorted(by: { $0.lowerBound < $1.lowerBound }) {
        if let last = merged.last, interval.lowerBound <= last.upperBound {
            merged[merged.count - 1] = last.lowerBound...max(last.upperBound, interval.upperBound)
        } else {
            merged.append(interval)
        }
    }
    return merged
}

print(mergeIntervals([1...3, 2...6, 8...10, 15...18]))
// [ClosedRange(1...6), ClosedRange(8...10), ClosedRange(15...18)]
print(mergeIntervals([1...4, 4...5])) // [ClosedRange(1...5)]
```

**Swift notes.** `ClosedRange<Int>` is a natural interval type with `lowerBound` and `upperBound`, and it can never be built with a start after its end (that traps), which removes a class of invalid input. Use `Range<Int>` (half-open) for time slots where a meeting ending at 10:00 does not overlap one starting at 10:00, and say which one you chose. A follow-up is "insert a new interval into an already sorted, non-overlapping list" in O(n) without re-sorting.

### Problem 23: Minimum meeting rooms

Given meetings as half-open time ranges, return the minimum number of rooms needed so no two overlapping meetings share a room.

- `[0..<30, 5..<10, 15..<20]` returns `2`.
- `[9..<10, 10..<11]` returns `1`.

**Approach.** Sort by start time and keep a min-heap of end times for rooms in use. If the earliest-ending room is free by the time the next meeting starts, reuse it; otherwise open a new room. The heap size at the end is the answer.

**Complexity.** O(n log n) time, O(n) space.

#### Solution

```swift
func minimumRooms(_ meetings: [Range<Int>]) -> Int {
    var endTimes = Heap<Int>.minHeap // From Problem 19.
    for meeting in meetings.sorted(by: { $0.lowerBound < $1.lowerBound }) {
        if let earliestEnd = endTimes.top, earliestEnd <= meeting.lowerBound {
            endTimes.popTop() // That room is free again.
        }
        endTimes.insert(meeting.upperBound)
    }
    return endTimes.count
}

print(minimumRooms([0..<30, 5..<10, 15..<20])) // 2
print(minimumRooms([9..<10, 10..<11]))         // 1
```

**Swift notes.** An alternative without a heap sorts starts and ends separately and sweeps both with two pointers, counting rooms in use; it is the same O(n log n) and fewer lines if you have no heap. Reusing the heap from the previous problem is worth saying out loud: interviewers like candidates who build small reusable pieces during the round.

### Design problems

### Problem 24: LRU cache

Implement a least-recently-used cache with a fixed capacity and O(1) `value(for:)` and `setValue(_:for:)`. Reading or writing a key makes it the most recently used. Adding beyond capacity evicts the least recently used key.

- Capacity 2: set `a`, set `b`, read `a`, set `c`. Now `b` is evicted and `a` is still present.

**Approach.** A dictionary from key to node gives O(1) lookup. A doubly linked list of nodes gives O(1) "move to front" and "remove from back". The head is the most recent, the tail the least recent.

**Complexity.** O(1) for both operations, O(capacity) space.

#### Solution

```swift
final class LRUCache<Key: Hashable, Value> {
    private final class Node {
        let key: Key
        var value: Value
        var next: Node?
        weak var previous: Node? // Weak back link: no retain cycle between neighbours.

        init(key: Key, value: Value) {
            self.key = key
            self.value = value
        }
    }

    let capacity: Int
    private var nodes: [Key: Node] = [:]
    private var head: Node? // Most recently used.
    private var tail: Node? // Least recently used.

    init(capacity: Int) {
        precondition(capacity > 0, "Capacity must be positive")
        self.capacity = capacity
    }

    var count: Int { nodes.count }

    func value(for key: Key) -> Value? {
        guard let node = nodes[key] else { return nil }
        moveToFront(node)
        return node.value
    }

    func setValue(_ value: Value, for key: Key) {
        if let node = nodes[key] {
            node.value = value
            moveToFront(node)
            return
        }
        let node = Node(key: key, value: value)
        nodes[key] = node
        insertAtFront(node)
        if nodes.count > capacity, let leastRecent = tail {
            unlink(leastRecent)
            nodes[leastRecent.key] = nil
        }
    }

    private func insertAtFront(_ node: Node) {
        node.next = head
        node.previous = nil
        head?.previous = node
        head = node
        if tail == nil { tail = node }
    }

    private func unlink(_ node: Node) {
        if let previous = node.previous { previous.next = node.next } else { head = node.next }
        if let next = node.next { next.previous = node.previous } else { tail = node.previous }
        node.next = nil
        node.previous = nil
    }

    private func moveToFront(_ node: Node) {
        guard head !== node else { return }
        unlink(node)
        insertAtFront(node)
    }
}

let cache = LRUCache<String, Int>(capacity: 2)
cache.setValue(1, for: "a")
cache.setValue(2, for: "b")
_ = cache.value(for: "a")   // "a" is now the most recent.
cache.setValue(3, for: "c") // Evicts "b".
print(cache.value(for: "b") as Any, cache.value(for: "a") as Any) // nil Optional(1)
```

**Swift notes.** The ownership design is the Swift-specific part. Each node is owned by the dictionary and by its predecessor's strong `next`; the `previous` link is `weak`, so neighbours never form a retain cycle and the whole list is freed when the cache is. The cache is a class because it is shared mutable state with identity. It is not thread-safe: for shared use, make it an actor (callers `await`) or guard the state with a `Mutex` (iOS 18+) and mark the class `Sendable`. Production follow-ups: a cost limit in bytes instead of a count (like `NSCache.totalCostLimit`), a time to live per entry, and eviction on memory warnings.

> [!SENIOR]
> Mention when you would not write this at all. `NSCache` is thread-safe, evicts under memory pressure and supports cost limits, but it does not promise LRU order and can evict at any time. For an image cache that is usually fine; for a cache whose eviction order is part of the behaviour (a recently viewed list), you need your own LRU. Knowing why both exist is the senior answer.

### Problem 25: Rate limiter

Allow at most `limit` requests in any rolling window (sliding window), and separately implement a token bucket that allows bursts up to `capacity` and refills at a steady rate. Make both testable without waiting in real time, then make a per-key limiter safe for concurrent callers.

- Sliding window with limit 2 per second: requests at 0.0 s, 0.1 s and 0.2 s give `true, true, false`; a request at 1.05 s gives `true`.

**Approach.** Pass the current instant in, rather than reading the clock inside, so tests control time. The sliding window keeps timestamps and drops those older than the window. The token bucket stores a token count and the last refill time, adding tokens for the elapsed time on each call. An actor holds one limiter per key.

**Complexity.** Token bucket O(1) per call and O(1) space. Sliding window amortised O(1) per call and O(limit) space.

#### Solution

```swift
struct SlidingWindowLimiter {
    let limit: Int
    let window: Duration
    private var timestamps: [ContinuousClock.Instant] = []
    private var head = 0 // Index of the oldest timestamp still in the window.

    init(limit: Int, window: Duration) {
        self.limit = limit
        self.window = window
    }

    mutating func allow(at now: ContinuousClock.Instant) -> Bool {
        while head < timestamps.count, timestamps[head] <= now - window { head += 1 }
        if head > 64, head * 2 > timestamps.count { // Compact occasionally, amortised O(1).
            timestamps.removeFirst(head)
            head = 0
        }
        guard timestamps.count - head < limit else { return false }
        timestamps.append(now)
        return true
    }
}

struct TokenBucket {
    let capacity: Double
    let refillPerSecond: Double
    private var tokens: Double
    private var lastRefill: ContinuousClock.Instant

    init(capacity: Int, refillPerSecond: Double, now: ContinuousClock.Instant) {
        self.capacity = Double(capacity)
        self.refillPerSecond = refillPerSecond
        self.tokens = Double(capacity)
        self.lastRefill = now
    }

    mutating func allow(at now: ContinuousClock.Instant) -> Bool {
        let elapsedSeconds = (now - lastRefill) / .seconds(1)
        tokens = min(capacity, tokens + elapsedSeconds * refillPerSecond)
        lastRefill = now
        guard tokens >= 1 else { return false }
        tokens -= 1
        return true
    }
}

/// Shared, per-key limiter. The actor serialises access to the dictionary.
actor RateLimiter {
    private var limiters: [String: SlidingWindowLimiter] = [:]
    private let limit: Int
    private let window: Duration
    private let now: @Sendable () -> ContinuousClock.Instant

    init(limit: Int, window: Duration,
         now: @escaping @Sendable () -> ContinuousClock.Instant = { .now }) {
        self.limit = limit
        self.window = window
        self.now = now
    }

    func allow(_ key: String) -> Bool {
        let instant = now()
        return limiters[key, default: SlidingWindowLimiter(limit: limit, window: window)]
            .allow(at: instant)
    }
}

let start = ContinuousClock.now
var limiter = SlidingWindowLimiter(limit: 2, window: .seconds(1))
print([0, 100, 200].map { limiter.allow(at: start + .milliseconds($0)) }) // [true, true, false]
print(limiter.allow(at: start + .milliseconds(1050)))                    // true

var bucket = TokenBucket(capacity: 2, refillPerSecond: 1, now: start)
print([bucket.allow(at: start), bucket.allow(at: start), bucket.allow(at: start)]) // [true, true, false]
print(bucket.allow(at: start + .seconds(1)))                                      // true
```

**Swift notes.** `ContinuousClock.Instant` is monotonic, so changing the device clock cannot open or close the window, unlike `Date`. `Instant - Instant` gives a `Duration`, and dividing two durations gives a `Double`. The structs take `now` as a parameter, which keeps them pure and trivially testable; the actor injects a `@Sendable` closure so a test can pass a controllable time source. `limiters[key, default: ...].allow(at:)` calls a mutating method on the dictionary's stored value in place. The explicit `init` on `SlidingWindowLimiter` is needed before Swift 6.4, where a private stored property makes the memberwise initialiser private; Swift 6.4 (SE-0502) leaves private properties with default values out of it.

> [!SENIOR]
> In an app, a client-side limiter protects your own backend from a bug (a retry loop, a scroll handler firing requests) and smooths analytics bursts. It never replaces the server's limit. Mention what happens when a request is refused: queue it, drop it, or surface an error, and honour `Retry-After` from HTTP 429 responses. For a limiter shared across app extensions, the state would need to live in a shared container, which is usually not worth it.

## Recap

- Convert once, index cheaply: `Array(s.utf8)` for ASCII problems, `Array(s)` for Unicode, never `index(_:offsetBy:)` inside a loop.
- `string.count` is O(n), `utf8.count` and `isEmpty` are O(1); a `Character` is a grapheme cluster of 16 bytes in an array.
- Arrays: `append` and `popLast` are O(1), `removeFirst` and `insert(at: 0)` are O(n); use a head index, two stacks or `Deque` for queues.
- Count with `dict[key, default: 0] += 1`, group with `Dictionary(grouping:by:)`, and never rely on dictionary or set iteration order.
- Use `inout` for mutable state in recursion to avoid copy-on-write copies, and offer an iterative version when depth can be large.
- Mutable linked structures are `final class` nodes compared with `===`; make back links `weak` and watch for recursive deallocation of very deep trees.
- Swift has no built-in heap; a 40-line array heap with a stored comparator covers top K, meeting rooms and Dijkstra.
- Overflow traps: guard sentinel values like `Int.max` and use `low + (high - low) / 2`.
- Inject time into rate limiters and caches, use `ContinuousClock` for intervals, and make shared state an actor or protect it with a `Mutex`.
- Finish every answer with a parameterised Swift Testing test or a spoken list of the cases you would test.
