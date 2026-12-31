"""Runs the reader's code and the tests of an exercise. Used in the browser and by `npm run check:exercises`."""

import ast
import contextlib
import inspect
import io
import json
import math
import sys
import traceback

FILE = "your code"
LONGEST = 600
PRINTED = 8000


async def _run(source, name, mode, space):
    code = compile(source, name, mode, flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
    value = eval(code, space)
    if code.co_flags & inspect.CO_COROUTINE:
        value = await value
    return value


def _space():
    return {"__name__": "__main__", "__builtins__": __builtins__}


def _same(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, float) or isinstance(b, float):
        try:
            return a == b or math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9) or (a != a and b != b)
        except TypeError:
            return False
    if type(a) is type(b) and isinstance(a, (list, tuple)):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    return bool(a == b)


def _show(value):
    try:
        text = repr(value)
    except Exception as error:
        text = f"a {type(value).__name__} whose repr fails: {error}"
    return text if len(text) <= LONGEST else text[:LONGEST] + " ..."


def _error(error):
    line = None
    if isinstance(error, SyntaxError) and error.filename == FILE:
        line = error.lineno
    else:
        for frame in traceback.extract_tb(error.__traceback__):
            if frame.filename == FILE:
                line = frame.lineno
    text = error.msg if isinstance(error, SyntaxError) else str(error)
    name = type(error).__name__
    return {"message": f"{name}: {text}" if text else name, **({"line": line} if line else {})}


# KeyboardInterrupt and SystemExit count too: `exit()` in the reader's code must not end the engine.
async def run_exercise(code, tests):
    printed = io.StringIO()
    result = {"solved": False, "checks": []}
    main = sys.modules["__main__"].__dict__
    before = set(main)
    try:
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(printed):
            await _run(code, FILE, "exec", _space())
    except BaseException as error:
        result["error"] = _error(error)
    text = printed.getvalue()
    result["printed"] = text if len(text) <= PRINTED else text[:PRINTED] + "\n..."
    if "error" not in result:
        for test in json.loads(tests):
            result["checks"].append(await _check(code, test))
        result["solved"] = all(check["ok"] for check in result["checks"])
    for name in set(main) - before:
        del main[name]
    return json.dumps(result)


async def _check(code, test):
    check = {"name": test["name"], "call": test["call"], "ok": False}
    space = _space()
    raises = test.get("raises")
    if raises:
        check["want"] = raises
    else:
        check["want"] = _show(await _run(test["gives"], "the test", "eval", _space()))
    printed = io.StringIO()
    start = 0
    try:
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(printed):
            await _run(code, FILE, "exec", space)
            start = printed.tell()  # what the code prints by itself is shown once, above the tests
            if test.get("before"):
                await _run(test["before"], "the test", "exec", space)
            value = await _run(test["call"], "the test", "eval", space)
        check["got"] = _show(value)
        if not raises:
            check["ok"] = _same(value, await _run(test["gives"], "the test", "eval", _space()))
    except BaseException as error:
        if raises and any(kind.__name__ == raises for kind in type(error).__mro__):
            check["ok"] = True
            check["got"] = raises
        else:
            check["error"] = _error(error)
    if not check["ok"] and (text := printed.getvalue()[start:]):
        check["printed"] = text if len(text) <= LONGEST else text[:LONGEST] + "\n..."
    return check
