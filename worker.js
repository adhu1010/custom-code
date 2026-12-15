/* global importScripts, loadPyodide */
'use strict';

const PYODIDE_URLS = [
  'https://cdn.jsdelivr.net/pyodide/v314.0.7/full/',
  'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/'
];

let pyodideInstance = null;
let pyodideReadyPromise = null;

const PYODIDE_HARNESS = `
import sys, io, json, ast, re, copy, math, heapq, bisect, itertools, functools, collections, time, traceback
from typing import List, Optional, Dict, Set, Tuple, Any, Union, Deque, DefaultDict, Counter

def _parse_py_val(s):
    if not isinstance(s, str):
        return s
    t = s.strip()
    if t == "":
        return ""
    try:
        return json.loads(t)
    except Exception:
        pass
    try:
        return ast.literal_eval(t)
    except Exception:
        return t

def _normalize_unordered(val):
    if isinstance(val, list):
        normed = [_normalize_unordered(x) for x in val]
        try:
            return sorted(normed)
        except TypeError:
            return sorted(normed, key=lambda x: repr(x))
    return val

def _deep_equal(a, b):
    if type(a) is bool or type(b) is bool:
        return type(a) is type(b) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-9) if (isinstance(a, float) or isinstance(b, float)) else a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_deep_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, tuple) and isinstance(b, tuple):
        return len(a) == len(b) and all(_deep_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_deep_equal(a[k], b[k]) for k in a)
    return a == b

def _compare(actual, expected, order_insensitive=False):
    if order_insensitive:
        return _deep_equal(_normalize_unordered(actual), _normalize_unordered(expected))
    return _deep_equal(actual, expected)

def _format_traceback(exc_text):
    lines = exc_text.strip().splitlines()
    return "\\n".join(lines[-8:]) if len(lines) > 8 else exc_text.strip()

def _run_python_suite(user_code, mode, func_name, order_insensitive, cases_json):
    cases = json.loads(cases_json)
    results = []
    total_ms = 0.0

    is_stdin = (mode == "stdin") or (mode != "function" and bool(re.search(r"\\binput\\s*\\(|sys\\.stdin", user_code)))

    if is_stdin:
        try:
            compiled = compile(user_code, "<solution.py>", "exec")
        except SyntaxError as e:
            pointer = (" " * max(0, (e.offset or 1) - 1) + "^") if e.text else ""
            return json.dumps({
                "status": "SyntaxError",
                "compileError": f"SyntaxError on line {e.lineno}: {e.msg}\\n{(e.text or '').rstrip()}\\n{pointer}".rstrip(),
                "runtimeMs": 0,
                "results": []
            })

        for tc in cases:
            raw_in = tc["inputs"][0] if tc["inputs"] else ""
            old_stdin, old_stdout = sys.stdin, sys.stdout
            sys.stdin = io.StringIO(str(raw_in))
            buf = io.StringIO()
            sys.stdout = buf
            t0 = time.perf_counter()
            err = None
            try:
                ns = {"__name__": "__main__"}
                exec(compiled, ns)
            except SystemExit:
                pass
            except Exception:
                err = _format_traceback(traceback.format_exc())
            finally:
                dt = (time.perf_counter() - t0) * 1000.0
                sys.stdin, sys.stdout = old_stdin, old_stdout

            total_ms += dt
            out_raw = buf.getvalue()
            out_lines = [line.rstrip() for line in out_raw.strip().splitlines()]
            out_str = "\\n".join(out_lines)
            has_exp = bool(tc.get("hasExpected", False))
            exp_lines = [line.rstrip() for line in str(tc.get("expected", "")).strip().splitlines()]
            exp_str = "\\n".join(exp_lines)
            passed = (err is None) and ((not has_exp) or (out_lines == exp_lines))
            results.append({
                "inputs": tc["inputs"],
                "expected": exp_str,
                "actual": out_str,
                "passed": passed,
                "stdout": out_raw.rstrip("\\n"),
                "error": err,
                "runtimeMs": round(dt, 2),
                "category": tc["category"],
                "label": tc["label"],
                "hasExpected": has_exp
            })
    else:
        ns = {
            "List": List, "Optional": Optional, "Dict": Dict, "Set": Set, "Tuple": Tuple,
            "Any": Any, "Union": Union, "Deque": Deque, "DefaultDict": DefaultDict, "Counter": Counter,
            "collections": collections, "heapq": heapq, "bisect": bisect, "math": math,
            "itertools": itertools, "functools": functools, "sys": sys, "io": io,
            "json": json, "ast": ast, "re": re, "copy": copy
        }
        try:
            compiled = compile(user_code, "<solution.py>", "exec")
            exec(compiled, ns)
        except SyntaxError as e:
            pointer = (" " * max(0, (e.offset or 1) - 1) + "^") if e.text else ""
            return json.dumps({
                "status": "SyntaxError",
                "compileError": f"SyntaxError on line {e.lineno}: {e.msg}\\n{(e.text or '').rstrip()}\\n{pointer}".rstrip(),
                "runtimeMs": 0,
                "results": []
            })
        except Exception:
            return json.dumps({
                "status": "Runtime Error",
                "compileError": _format_traceback(traceback.format_exc()),
                "runtimeMs": 0,
                "results": []
            })

        target_fn = None
        if "Solution" in ns and isinstance(ns["Solution"], type):
            try:
                inst = ns["Solution"]()
            except Exception:
                return json.dumps({
                    "status": "Runtime Error",
                    "compileError": _format_traceback(traceback.format_exc()),
                    "runtimeMs": 0,
                    "results": []
                })
            if func_name and hasattr(inst, func_name):
                target_fn = getattr(inst, func_name)
            else:
                for k, v in ns["Solution"].__dict__.items():
                    if not k.startswith("_") and callable(v):
                        target_fn = getattr(inst, k)
                        break

        if target_fn is None:
            if func_name and func_name in ns and callable(ns[func_name]):
                target_fn = ns[func_name]
            else:
                for k, v in ns.items():
                    if not k.startswith("_") and callable(v) and getattr(v, "__module__", None) is None:
                        target_fn = v
                        break

        if target_fn is None:
            return json.dumps({
                "status": "Runtime Error",
                "compileError": f"Could not find class Solution.{func_name or 'solve'} or a standalone callable function.",
                "runtimeMs": 0,
                "results": []
            })

        for tc in cases:
            parsed_args = [_parse_py_val(x) for x in tc["inputs"]]
            args_copy = copy.deepcopy(parsed_args)
            has_exp = bool(tc.get("hasExpected", False))
            exp_val = _parse_py_val(tc["expected"]) if has_exp else None

            old_stdout = sys.stdout
            buf = io.StringIO()
            sys.stdout = buf
            t0 = time.perf_counter()
            err = None
            actual = None
            try:
                actual = target_fn(*args_copy)
            except Exception:
                err = _format_traceback(traceback.format_exc())
            finally:
                dt = (time.perf_counter() - t0) * 1000.0
                sys.stdout = old_stdout

            total_ms += dt
            passed = (err is None) and ((not has_exp) or _compare(actual, exp_val, order_insensitive))
            results.append({
                "inputs": tc["inputs"],
                "expected": repr(exp_val) if has_exp else "",
                "actual": repr(actual) if err is None else "",
                "passed": passed,
                "stdout": buf.getvalue().rstrip("\\n"),
                "error": err,
                "runtimeMs": round(dt, 2),
                "category": tc["category"],
                "label": tc["label"],
                "hasExpected": has_exp
            })

    any_err = any(r["error"] for r in results)
    all_pass = all(r["passed"] for r in results)
    status = "Runtime Error" if any_err else ("Accepted" if all_pass else "Wrong Answer")
    return json.dumps({
        "status": status,
        "compileError": None,
        "runtimeMs": max(1, round(total_ms)),
        "results": results
    })
`;

async function initPyodide() {
  if (pyodideInstance) return pyodideInstance;
  if (pyodideReadyPromise) return pyodideReadyPromise;

  pyodideReadyPromise = (async () => {
    self.postMessage({ type: 'status', status: 'loading', label: 'Loading Python 3...' });
    let lastError = null;

    for (const indexURL of PYODIDE_URLS) {
      try {
        importScripts(indexURL + 'pyodide.js');
        if (typeof loadPyodide !== 'function') {
          throw new Error('loadPyodide not found after script load');
        }
        const py = await loadPyodide({ indexURL });
        await py.runPythonAsync(PYODIDE_HARNESS);
        pyodideInstance = py;
        const pyVer = py.runPython('import sys; f"{sys.version_info.major}.{sys.version_info.minor}"');
        self.postMessage({ type: 'status', status: 'ready', label: `Python ${pyVer} Ready` });
        return py;
      } catch (err) {
        lastError = err;
      }
    }

    const msg = lastError && lastError.message ? lastError.message : 'Failed to load Pyodide';
    self.postMessage({ type: 'status', status: 'error', label: 'Python 3 Load Failed', error: msg });
    throw lastError || new Error(msg);
  })();

  return pyodideReadyPromise;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === 'init') {
    try {
      await initPyodide();
    } catch (_) {
      // Status message already posted
    }
    return;
  }

  if (msg.type === 'run') {
    const { id, code, mode, funcName, orderInsensitive, testCases } = msg;
    try {
      const py = await initPyodide();
      py.globals.set('_u_code', code || '');
      py.globals.set('_u_mode', mode || 'function');
      py.globals.set('_u_func', funcName || '');
      py.globals.set('_u_order', Boolean(orderInsensitive));
      py.globals.set('_u_cases', JSON.stringify(testCases || []));
      const outJson = await py.runPythonAsync(
        '_run_python_suite(_u_code, _u_mode, _u_func, _u_order, _u_cases)'
      );
      self.postMessage({ type: 'result', id, payload: JSON.parse(outJson) });
    } catch (err) {
      self.postMessage({
        type: 'error',
        id,
        error: err && err.message ? err.message : String(err)
      });
    }
  }
};

// Preload Pyodide immediately on worker start
initPyodide().catch(() => {});
