import {
  newRunId,
  parseSandboxResult,
  SANDBOX_LIMITS,
  SANDBOX_MESSAGE,
  type SandboxResult,
} from "@imagineer/code-mode";

export const SANDBOX_RUNNER_PATH = "/sandbox/runner";

/**
 * Runs an untrusted transform script in a throwaway sandboxed iframe (opaque
 * origin, no network) and returns its validated result message. A fresh
 * iframe is used per run and always removed afterwards, which also kills any
 * worker still running. The output is still untrusted: callers must parse and
 * validate it before showing it.
 */
export function runInSandbox(
  code: string,
  input: string,
  options: { timeoutMs?: number; loadTimeoutMs?: number; container?: HTMLElement } = {},
): Promise<SandboxResult> {
  const timeoutMs = options.timeoutMs ?? SANDBOX_LIMITS.timeoutMs;
  const loadTimeoutMs = options.loadTimeoutMs ?? 5_000;
  const runId = newRunId();
  const fail = (error: string, timedOut = false): SandboxResult => ({
    type: SANDBOX_MESSAGE.result,
    runId,
    ok: false,
    error,
    timedOut,
    logs: [],
    durationMs: 0,
  });

  if (code.length > SANDBOX_LIMITS.maxCodeBytes)
    return Promise.resolve(
      fail(`Scripts are limited to ${SANDBOX_LIMITS.maxCodeBytes / 1000} KB.`),
    );

  return new Promise((resolve) => {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("referrerpolicy", "no-referrer");
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("data-testid", "code-sandbox");
    iframe.tabIndex = -1;
    iframe.title = "Script sandbox";
    iframe.style.cssText = "position:absolute;width:0;height:0;border:0;visibility:hidden";

    let settled = false;
    let started = false;
    const finish = (result: SandboxResult) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("message", onMessage);
      clearTimeout(loadTimer);
      clearTimeout(runTimer);
      iframe.remove();
      resolve(result);
    };
    let runTimer: ReturnType<typeof setTimeout> | undefined;
    const loadTimer = setTimeout(
      () => !started && finish(fail("The sandbox didn't start. Reload the page and try again.")),
      loadTimeoutMs,
    );

    function onMessage(event: MessageEvent) {
      // Only the iframe we created, and only from its opaque ("null") origin.
      if (event.source !== iframe.contentWindow || event.origin !== "null") return;
      const data = event.data as { type?: unknown } | null;
      if (data?.type === SANDBOX_MESSAGE.ready && !started) {
        started = true;
        // Host-side watchdog: if the runner itself hangs, tear the iframe down.
        runTimer = setTimeout(
          () => finish(fail(`The script took longer than ${timeoutMs} ms and was stopped.`, true)),
          timeoutMs + SANDBOX_LIMITS.hostGraceMs,
        );
        iframe.contentWindow?.postMessage(
          { type: SANDBOX_MESSAGE.run, runId, code, input, timeoutMs },
          "*", // an opaque origin can only be addressed with "*"
        );
        return;
      }
      const result = parseSandboxResult(data, runId);
      if (result) finish(result);
    }

    window.addEventListener("message", onMessage);
    iframe.src = SANDBOX_RUNNER_PATH;
    (options.container ?? document.body).appendChild(iframe);
  });
}
