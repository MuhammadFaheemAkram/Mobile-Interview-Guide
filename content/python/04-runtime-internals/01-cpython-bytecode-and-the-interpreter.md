---
title: CPython, Bytecode and the Interpreter
summary: "What happens between saving a .py file and seeing its result: the compiler, the code object, the evaluation loop, and why Python is slow at some things and fine at most."
level: advanced
tags: [python, cpython, bytecode, internals, performance]
checked: 2026-12-23
---

## Overview

**Python** is a language. **CPython** is the program that most people run when they type `python`. It is written in C, and it is the reference implementation: other implementations copy its behaviour.

People say Python is "interpreted". That is only half of the story. CPython first **compiles** your source into **bytecode**, a list of small instructions for an imaginary machine. Then a loop written in C, the **interpreter**, executes those instructions one by one.

Interviewers ask about this for three reasons:

- It shows whether you can explain behaviour (an `UnboundLocalError`, a slow loop, a stale `.pyc`) or only recognise it.
- It leads to performance judgement: which code is slow in Python, and does it matter here?
- It is the base for the next questions about the GIL, memory and async.

> [!NOTE]
> **Coming from Swift, Kotlin or Dart:** Swift compiles ahead of time to machine code. Dart does that for release builds and uses a JIT in debug. CPython ships your **source**, compiles it to bytecode on the target machine, and checks almost nothing about types or names while compiling. A misspelt method name is a run-time error.

## How it works under the hood

### From source to result

```mermaid
flowchart TD
  A["Source text: orders.py"] --> B["Tokens"]
  B --> C["AST: tree of the program"]
  C --> D["Code object: bytecode and constants"]
  D --> E["Frame: one running call"]
  E --> F["Evaluation loop in C"]
  D -.->|cached for imports| G["__pycache__ .pyc file"]
```

1. The **tokeniser** splits text into names, numbers, operators and indentation marks.
2. The **parser** builds an **AST** (abstract syntax tree). Syntax errors appear here, before any line runs.
3. The **compiler** decides which names are local, global or closed over, then emits bytecode.
4. The **interpreter** runs the bytecode.

Steps 1 to 3 happen once per file. Step 4 happens every time the code runs.

### The AST

You can look at the tree. Linters, formatters, pytest's assertion rewriting and many code generators work at this level.

```python
import ast

tree = ast.parse("price * quantity + 5", mode="eval")
print(ast.dump(tree, indent=2))
```

```text
Expression(
  body=BinOp(
    left=BinOp(
      left=Name(id='price', ctx=Load()),
      op=Mult(),
      right=Name(id='quantity', ctx=Load())),
    op=Add(),
    right=Constant(value=5)))
```

The tree already holds the precedence rule: the multiplication is nested inside the addition.

### The code object

The compiler produces one **code object** for each module, function, class body and lambda. It is immutable and holds no data from any call.

| Attribute | Holds |
| --- | --- |
| `co_code` | The bytecode, as `bytes` |
| `co_consts` | Constants used in the body |
| `co_varnames` | Parameter and local names |
| `co_names` | Global and attribute names |
| `co_stacksize` | Deepest value stack needed |

A **function object** is a thin wrapper around it: the code object plus defaults, a link to the module's globals, and closure cells. That is why `def` is cheap. When Python reaches a `def` at run time, the body is already compiled; only the wrapper is created.

### Reading bytecode with dis

CPython is a **stack machine**. Instructions push values on a small stack, take them off, and push results. The `dis` module ("disassemble") shows them.

```python
import dis


def total(price, quantity):
    subtotal = price * quantity
    return subtotal + 5


for step in dis.get_instructions(total):
    print(step.opname, step.argrepr)
```

```text
RESUME 
LOAD_FAST_LOAD_FAST price, quantity
BINARY_OP *
STORE_FAST subtotal
LOAD_FAST subtotal
LOAD_CONST 5
BINARY_OP +
RETURN_VALUE 
```

Here is the stack for `total(3, 10)`, one step at a time:

| Instruction | Stack after it |
| --- | --- |
| `LOAD_FAST_LOAD_FAST` | `3, 10` |
| `BINARY_OP *` | `30` |
| `STORE_FAST subtotal` | empty |
| `LOAD_FAST subtotal` | `30` |
| `LOAD_CONST 5` | `30, 5` |
| `BINARY_OP +` | `35` |
| `RETURN_VALUE` | returned to the caller |

`FAST` means a local variable. Locals live in a fixed array, so reading one is an index, not a name lookup. A global needs `LOAD_GLOBAL`, which looks in the module's dict and then in builtins (with a cache, described below).

> [!WARNING]
> Bytecode is a private detail of CPython. Instruction names change in almost every version. The listing above is from 3.13. On 3.15 the same function shows new names such as `LOAD_FAST_BORROW` and `LOAD_SMALL_INT`. Use `dis` to learn and debug, never as an interface your program depends on.

### Frames: one per running call

A **frame** holds the state of one call: its locals, its value stack, the current instruction and a link to the caller. Frames make up the call stack you see in a traceback.

Two consequences come up in interviews:

- Each call has a real cost, because a frame must be set up and removed. Small functions are not inlined by the interpreter.
- A generator or coroutine is a function whose frame is **kept** after `yield` or `await`, so it can continue later. No thread is involved.

Python also limits recursion depth (1000 by default) and raises `RecursionError` beyond it. CPython does not do tail-call optimisation for Python functions.

### The .pyc cache

When a module is **imported**, CPython saves its bytecode in `__pycache__`, for example `orders.cpython-313.pyc`. The next process skips the compile step.

- It speeds up **start-up only**. The code runs at the same speed afterwards.
- The file header stores a version number ("magic number") and, by default, the source's modification time and size. If they do not match, Python compiles again.
- The script you start directly (`python main.py`) is not cached. Only imports are.
- `.pyc` files are disposable. Keep them out of Git.

### The specialising adaptive interpreter

`a + b` can mean many things in Python: integers, strings, lists, or a class with its own `__add__`. The general instruction must check the types each time.

Since 3.11, CPython **specialises** hot code (PEP 659). After a couple of runs, an instruction replaces itself with a faster version for the types it has seen. If the types change, it falls back and may specialise again.

```python
def names():
    found = dis.get_instructions(total, adaptive=True)
    return [i.opname for i in found if i.opname.startswith("BINARY")]


print(names())  # -> ['BINARY_OP', 'BINARY_OP']
for _ in range(100):
    total(2, 3)
print(names())  # -> ['BINARY_OP_MULTIPLY_INT', 'BINARY_OP_ADD_INT']
for _ in range(100_000):
    total(2.0, 3.0)
print(names())  # -> ['BINARY_OP_MULTIPLY_FLOAT', 'BINARY_OP']
```

The last line is interesting. `subtotal + 5` is now a float plus an int. Version 3.13 has no special form for that pair, so the instruction went back to the general one. (3.15 has one.)

The same idea speeds up attribute access, global lookups and calls. An instruction such as `LOAD_ATTR` keeps an **inline cache** beside it: "last time the object had this type, and the value was at this position". If the type is unchanged, the dict lookup is skipped.

The practical rule: code that sees **stable types** runs faster. You get this without any setting.

### The JIT, and what to say about it

A **JIT** (just-in-time compiler) turns hot code into machine code while the program runs. CPython has an experimental one, added in 3.13 (PEP 744).

- It is still experimental in 3.15 and is not on by default.
- The official Windows and macOS builds have included it since 3.14. You enable it with `PYTHON_JIT=1`.
- In 3.15 the reported gain is about 7 to 8% on x86-64 Linux and 11 to 12% on AArch64 macOS, as an average over a benchmark suite. Single benchmarks range from about 15% slower to more than twice as fast.

So it is progress, not a reason to change a design today.

### CPython and PyPy

**PyPy** is another implementation of the same language, with a mature JIT. It can be several times faster on long-running pure Python loops.

| | CPython | PyPy |
| --- | --- | --- |
| Speed of pure Python loops | Slow | Often much faster |
| C extensions | Native | Through a slower layer |
| Newest language version | Yes | Behind |
| Memory management | Reference counts plus GC | Tracing GC only |

PyPy 8.0 (September 2026) supports Python 3.11 and has 3.12 in beta, while CPython is at 3.15. Most backend services stay on CPython, because their time goes to I/O and their heavy libraries are C or Rust extensions.

### Why Python is slow, and when it matters

Four reasons explain most of it:

1. **Dynamic types.** Each operation finds out at run time what to do.
2. **Everything is an object.** Even an integer is a heap object with a header. A list of integers is an array of pointers, which is hard on the CPU cache.
3. **Interpreter overhead.** Each instruction costs several machine instructions before any real work.
4. **One thread of Python at a time** in the default build, because of the GIL (covered in its own topic).

The fix is usually to do the loop **somewhere else**: in a built-in function, in a C or Rust library, or in the database. Here is the sum of one million integers, on one machine with Python 3.13:

```text
for loop in Python      20.3 ms
built-in sum(list)       3.5 ms
NumPy array.sum()        0.26 ms
```

For a typical API request, the database and network take tens of milliseconds and your Python takes a few. There, a faster interpreter changes little. For parsing large files, image work or numeric loops, it matters a lot.

> [!SENIOR]
> A senior answer separates **latency spent waiting** from **CPU spent in the interpreter** and asks for a profile before suggesting a rewrite. "Python is slow" is not a diagnosis. "42% of CPU is in our own JSON mapping loop" is.

## Code examples

### Compile and run code by hand

Source, code object and execution are three separate steps. You can do each one yourself.

```python
source = "result = base * 2"
code = compile(source, "<pricing-rule>", "exec")
print(type(code).__name__, code.co_names)  # -> code ('base', 'result')

namespace = {"base": 21}
exec(code, namespace)
print(namespace["result"])  # -> 42
```

The same code object can run many times with different namespaces. Never do this with text from users: `exec` and `eval` can run anything, and passing a limited namespace does **not** make them safe.

### A tiny virtual machine

This toy interpreter has the same shape as the real one: a list of instructions, a value stack, and a loop that dispatches on the instruction.

```python
def execute(program, env):
    stack = []
    for op, arg in program:
        match op:
            case "LOAD_NAME":
                stack.append(env[arg])
            case "LOAD_CONST":
                stack.append(arg)
            case "ADD":
                right, left = stack.pop(), stack.pop()
                stack.append(left + right)
            case "MUL":
                right, left = stack.pop(), stack.pop()
                stack.append(left * right)
            case "RETURN":
                return stack.pop()


program = [
    ("LOAD_NAME", "price"),
    ("LOAD_NAME", "quantity"),
    ("MUL", None),
    ("LOAD_CONST", 5),
    ("ADD", None),
    ("RETURN", None),
]
print(execute(program, {"price": 3, "quantity": 10}))  # -> 35
```

Now interpreter overhead is easy to see. One multiplication needs a fetch, a dispatch, two pops and a push.

### Constant folding

The compiler does a few safe optimisations. It computes constant expressions once, and it turns a constant list or set used only for `in` into an immutable constant.

```python
def seconds_in_day():
    return 24 * 60 * 60


def is_final(status):
    return status in {"paid", "refunded"}


print(86400 in seconds_in_day.__code__.co_consts)  # -> True
print([type(c).__name__ for c in is_final.__code__.co_consts])
# -> ['NoneType', 'frozenset']
```

So `24 * 60 * 60` is free at run time and clearer than `86400`. The set is also not rebuilt per call.

### A small check with the AST

Teams sometimes need a rule that no linter has. This one finds `print` calls left in the code.

```python
import ast

SOURCE = '''
def pay(order):
    print("paying", order)
    text = "print(this) is only a string"
    return order.id
'''

for node in ast.walk(ast.parse(SOURCE)):
    match node:
        case ast.Call(func=ast.Name(id="print")):
            print(f"line {node.lineno}: remove print()")
# -> line 3: remove print()
```

A regular expression would also match the text inside the string. The AST knows the difference.

## Pitfalls and interview traps

> [!TRAP]
> "Python has no compile step." It has one: source is compiled to bytecode before execution. The better sentence is "Python has no **ahead-of-time compile to machine code**, and its compiler does not check types".

> [!TRAP]
> "`.pyc` files make the program run faster." They make **imports** faster. The bytecode is the same with or without the cache.

> [!TRAP]
> "Shipping only `.pyc` protects our source." It hides comments and little else. Bytecode is easy to decompile, and it is tied to one Python version.

> [!TRAP]
> "Python 3.13 and later has a JIT, so CPU-heavy code is fine now." The JIT is experimental, off by default, and its average gain is around ten percent. A numeric loop is still far slower than the same loop in C.

> [!WARNING]
> Do not choose code style from `dis` output or micro-benchmarks alone. Results change between versions, and an instruction count is not a time. Write clear code, measure, then change the part that costs something.

## Interview questions

### Q1. Is Python compiled or interpreted?

Both. CPython compiles source to bytecode, then interprets that bytecode in a loop written in C. For imported modules the bytecode is cached in `__pycache__`.

What people usually mean is that there is no separate build step and no machine code before the program starts. That gives fast iteration and easy deployment. The cost is slower execution, and errors such as a wrong attribute name that appear only when the line runs. Tests and a static type checker cover that second gap.

### Q2. What is CPython, and how is it different from Python?

Python is the language: its syntax and rules. CPython is one implementation, written in C, and it is what you get from python.org, from Docker images and from most Linux distributions.

The difference matters because some behaviour is a CPython detail, not a promise. Freeing an object as soon as its last reference disappears, `is` being true for small integers, and the GIL are examples. PyPy, for instance, has a tracing garbage collector, so a file you forgot to close may stay open for a while. Good code uses `with` and does not depend on those details.

### Q3. What is bytecode, and how can you see it?

Bytecode is a sequence of simple instructions for CPython's virtual machine, such as "load this local", "add the top two values", "call". I can print it with `dis.dis(function)`.

It is a stack machine: instructions push and pop values. I use `dis` when I want to explain a behaviour, for example why a name is treated as local, or how many steps `x += 1` really takes. I would not rely on it in production code, because the instruction set changes between minor versions.

### Q4. What is in `__pycache__`, and is it safe to delete?

It holds compiled bytecode for imported modules, one file per Python version. It is safe to delete, because Python recreates it. It belongs in `.gitignore`.

By default Python checks the source's modification time and size to decide if a cached file is stale. In containers there is a small trade-off. If you set `PYTHONDONTWRITEBYTECODE=1` and never compile during the image build, every new container compiles all imports at start-up. For fast scaling I would compile at build time, for example with `python -m compileall` or uv's `UV_COMPILE_BYTECODE=1`.

### Q5. What does this print, and why?

```python
count = 10


def show():
    print(count)
    count = 20


show()
```

It raises `UnboundLocalError`. It does not print 10.

The compiler looks at the whole function before anything runs. It sees an assignment to `count`, so it marks `count` as local for the **entire** body. The `print` line then reads a local variable that has no value yet. The bytecode makes this visible: the read is `LOAD_FAST_CHECK` and not `LOAD_GLOBAL`.

Fixes: pass the value as a parameter, use a different local name, or declare `global count` if changing the module's variable is really intended.

### Q6. Why are local variables faster than globals?

Locals are stored in a fixed-size array in the frame. The compiler knows each local's position, so `LOAD_FAST` is an array index. A global must be found by name in the module's dict, and if it is missing there, in the builtins dict.

Since 3.11 the gap is smaller, because `LOAD_GLOBAL` caches the position when the dict has not changed. So the old trick of copying a global into a local before a loop rarely pays now. I would use it only in a proven hot loop.

### Q7. What is a frame, and how does it relate to generators?

A frame is the state of one function call: locals, the value stack, the current instruction and the caller. Normally it disappears when the function returns.

A generator keeps its frame. On `yield` the function pauses with its locals and position intact, and `next()` continues it. A coroutine works the same way at an `await` that really has to wait. That explains why a hundred thousand coroutines are practical while a hundred thousand threads are not: each one is a small heap object, not an operating system stack.

### Q8. What did Python 3.11 change to become faster?

The biggest part is the specialising adaptive interpreter. Instructions watch the types they see and replace themselves with specialised versions, for example integer addition, or attribute access at a known position. If the assumption fails, they fall back to the general form.

Python-to-Python calls also became cheaper, because the interpreter no longer needs a new C stack frame for each one. The release notes gave about 25% on average over 3.10. In my own code this rewards stable types: a function that always receives the same kind of object keeps its fast path. It also means upgrading is one of the cheapest optimisations available.

### Q9. Does Python have a JIT? Would you enable it in production?

There is an experimental JIT in CPython since 3.13. It is not enabled by default, including in 3.15. The reported average gain in 3.15 is about 7 to 8% on x86-64 Linux, with some programs slower and some much faster.

I would not enable it for a normal web service today. The gain there is small, because most time is waiting, and experimental status means more risk for the on-call team. I would test it for a CPU-heavy worker, with our real workload, and compare it with moving the hot loop to a native library.

### Q10. When would you choose PyPy over CPython?

When the program is long-running, CPU-bound and mostly pure Python, such as a simulation or a custom parser. PyPy's JIT can make those several times faster with no code change.

I would stay on CPython when the service depends on C extensions, needs the newest language version, or mostly waits for I/O. PyPy runs C extensions through a compatibility layer that is slower, and it follows CPython by a few versions. There is a team cost too: fewer hosting images, fewer tools and fewer people who have debugged it. So I would first ask whether one hot function can move to Rust, Cython or NumPy.

### Q11. Why does this start slowly although the endpoint is fast?

```python
import pandas as pd
from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health():
    return {"status": "ok"}
```

Importing a module **executes** it. Importing pandas loads hundreds of modules, plus shared libraries, before the server can answer the first request. That is paid once per process, so it hurts serverless cold starts, autoscaling and command-line tools.

I would measure with `python -X importtime`. Then I would remove the import if it is not needed, or move it into the function that uses it. In Python 3.15 it can be declared with an explicit `lazy import`. I would also make sure the image contains compiled bytecode.

### Q12. A colleague wants to rewrite a slow Python service in Go or Rust. How do you respond?

I would start with evidence. Where does a slow request spend its time? I would take a trace of a few slow requests and a CPU profile from production. If most of it is database time or calls to other services, a new language will wait just as long.

If the interpreter really is the limit, I would go step by step. First improve the algorithm and the data structure. Next move the hot part into a native library or a small Rust extension. Only then consider rewriting one service with a clear boundary. A rewrite also costs features, hiring and two sets of tooling, so I want a target: "this worker costs us N servers and a native version would need one".

> [!SENIOR]
> Offer the cheap experiment. "Give me two days to profile and move the hot function to an extension. If we stay above the target, we discuss a rewrite with numbers." This shows judgement and avoids a language debate.

### Q13. How do you plan a Python version upgrade for performance in a team that runs ten services?

I treat it as routine maintenance with a measured benefit. First I check that our dependencies publish wheels for the new version, especially C extensions. Then CI runs both versions in parallel for a while, with deprecation warnings visible.

I would upgrade one low-risk service, compare p95 latency, CPU and memory for a week, and keep the old image ready for rollback. After that the others follow in small groups. Performance is one argument, but security support is the stronger one: old versions stop getting fixes. I would stay one release behind the newest, so that libraries and early bugs have time to settle.

### Q14. How can you find out what a stuck Python process is doing without restarting it?

I look at its frames from outside. A sampling tool such as `py-spy dump` reads the process memory and prints the current Python stack for each thread, without changing the code. Python 3.14 also added a safe way for debuggers to attach to a running process, and 3.15 ships a sampling profiler in the `profiling` package.

If I can prepare in advance, I register `faulthandler` for a signal, so the process prints every thread's stack when I send it. Then I read the stack: waiting on a lock, waiting on a socket with no timeout, or busy in a loop. I save that output before restarting, because a restart destroys the evidence.

## Problem solving

### Problem 1: List the globals a function depends on

A reviewer wants to find functions with hidden dependencies. Write `global_names(func)` that returns the global or builtin names a function **reads**, without running it. Attribute names must not be included.

#### Solution

The compiler has already sorted names into locals and globals. `co_names` mixes globals with attribute names, so look at the instructions instead.

```python
import dis

TAX = 0.2


def global_names(func):
    return sorted(
        {
            step.argval
            for step in dis.get_instructions(func)
            if step.opname == "LOAD_GLOBAL"
        }
    )


def gross(order):
    net = order.amount
    return round(net * (1 + TAX), 2)


print(gross.__code__.co_names)  # -> ('amount', 'round', 'TAX')
print(global_names(gross))      # -> ['TAX', 'round']
```

A nested function has its own code object inside `co_consts`, so a full tool would visit those too. For a check that must survive Python upgrades, use the `symtable` or `ast` module. Both are public interfaces and change far less often than opcode names.

### Problem 2: Speed up a hot function without leaving Python

This function runs over millions of log lines. Make it faster and explain why.

```python
def count_levels(lines):
    counts = {}
    for line in lines:
        level = line.split(" ")[0]
        if level not in counts:
            counts[level] = 0
        counts[level] = counts[level] + 1
    return counts


lines = ["INFO started", "ERROR no route", "INFO done"] * 1000
print(count_levels(lines))  # -> {'INFO': 2000, 'ERROR': 1000}
```

#### Solution

Do less work per line, and move the loop into C.

```python
from collections import Counter


def count_levels_fast(lines):
    return Counter(line.partition(" ")[0] for line in lines)


print(dict(count_levels_fast(lines)))  # -> {'INFO': 2000, 'ERROR': 1000}
```

- `split(" ")` creates every word of the line. `partition(" ")` stops at the first space.
- The original does at least three dict operations per line in bytecode. `Counter` counts in a C helper.
- Memory stays flat, because the generator produces one level at a time.

Then measure with real lines. If it is still too slow, the next steps are several processes (one per file) or a tool made for the job, not smaller tricks.

## Recap

- CPython compiles source to an AST, then to bytecode in a code object, then runs it in a C loop.
- A code object is immutable and shared. A frame holds the state of one call.
- Generators and coroutines are functions whose frame is kept while they pause.
- `.pyc` files speed up imports only. They are disposable.
- A name assigned anywhere in a function is local in all of it. That explains `UnboundLocalError`.
- Since 3.11 instructions specialise for the types they see, so stable types run faster.
- The JIT exists but is experimental and off by default, also in 3.15.
- PyPy helps long-running pure Python code. C extensions and new versions favour CPython.
- Python is slow in loops, not in waiting. Profile first, then move the loop to C, Rust or the database.
