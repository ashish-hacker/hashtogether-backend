import base64
import contextlib
import io
import json
import sys
import traceback


class BoundedOutput(io.StringIO):
    def write(self, text):
        if self.tell() + len(text) > 8192:
            raise RuntimeError("Output exceeded the 8192-character limit")
        return super().write(text)


def run_suite(payload):
    source = base64.b64decode(payload["source"]).decode("utf-8")
    inputs = payload["inputs"]
    try:
        compiled = compile(source, "solution.py", "exec")
    except SyntaxError as error:
        message = "".join(traceback.format_exception_only(type(error), error))[:8192]
        return [{"status": "compilation_error", "stdout": "", "stderr": "", "compileOutput": message} for _ in inputs]

    results = []
    execute = exec
    format_error = traceback.format_exc
    for stdin in inputs:
        output = BoundedOutput()
        errors = BoundedOutput()
        status = "executed"
        previous_stdin = sys.stdin
        try:
            sys.stdin = io.StringIO(stdin)
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
                try:
                    execute(compiled, {"__name__": "__main__", "__file__": "solution.py"})
                except SystemExit as error:
                    if error.code not in (None, 0):
                        status = "runtime_error"
                        errors.seek(0)
                        errors.truncate()
                        errors.write("SystemExit: " + str(error.code)[:1000])
                except BaseException:
                    # Learner exceptions, including KeyboardInterrupt, belong in test feedback.
                    status = "runtime_error"
                    message = format_error()[:8192]
                    errors.seek(0)
                    errors.truncate()
                    errors.write(message)
        finally:
            sys.stdin = previous_stdin
        results.append({"status": status, "stdout": output.getvalue(), "stderr": errors.getvalue(), "compileOutput": ""})
    return results


if __name__ == "__main__":
    serialize = json.dumps
    result_stream = sys.stdout
    payload = json.loads(base64.b64decode(sys.stdin.read()).decode("utf-8"))
    report = run_suite(payload)
    result_stream.write(serialize({"results": report}))
