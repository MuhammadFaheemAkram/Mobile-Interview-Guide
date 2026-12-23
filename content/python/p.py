import re
from collections.abc import Callable
from functools import partial, reduce
from operator import methodcaller
from typing import Any

def pipe(*steps: Callable[[Any], Any]) -> Callable[[Any], Any]:
    def run(value: Any) -> Any:
        return reduce(lambda result, step: step(result), steps, value)
    return run

slug = pipe(
    str.strip,
    str.lower,
    partial(re.sub, r"[^a-z0-9]+", "-"),
    methodcaller("strip", "-"),
)
print(slug("  Hello, New World! "))  # -> hello-new-world
print(pipe()(42))                    # -> 42
