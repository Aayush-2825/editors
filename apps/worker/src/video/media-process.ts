/** FFmpeg and ffprobe as child processes that end when they take too long, or when the worker stops. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export async function runMedia(
  command: string,
  args: readonly string[],
  options: { readonly timeout: number; readonly cwd?: string; readonly signal?: AbortSignal; readonly onStart?: (pid: number) => void },
): Promise<{ stdout: string }> {
  const { onStart, signal, ...rest } = options;
  signal?.throwIfAborted();
  // SIGKILL: what it was writing is thrown away, so there is nothing to finish.
  const running = execFileAsync(command, [...args], { ...rest, killSignal: "SIGKILL", maxBuffer: 10 * 1024 * 1024 });
  if (running.child?.pid) onStart?.(running.child.pid);
  // Not left to execFile's own `signal`: that sends SIGTERM whatever `killSignal` says, and rejects
  // before the process is gone. This way the caller hears of it once nothing writes any more.
  const kill = () => void running.child?.kill("SIGKILL");
  signal?.addEventListener("abort", kill, { once: true });
  try {
    return await running;
  } finally {
    signal?.removeEventListener("abort", kill);
  }
}

/** `work`, unless the worker stops first: a transfer cannot be cut short, but nobody has to wait for it. */
export function untilStopped<T>(stopping: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (!stopping) return work();
  return new Promise<T>((resolve, reject) => {
    stopping.throwIfAborted();
    const stop = () => reject(new Error("the worker is stopping"));
    stopping.addEventListener("abort", stop, { once: true });
    void work().then(resolve, reject).finally(() => stopping.removeEventListener("abort", stop));
  });
}
