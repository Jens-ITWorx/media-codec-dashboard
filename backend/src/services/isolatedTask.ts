import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

/**
 * Runs a block of CommonJS source in a short-lived Node process, with the
 * message interface of a worker thread: the body sees `workerData`,
 * `parentPort` (`postMessage`, `on`, `once`, `off`) and `require`.
 *
 * The periodic projections (workspace, statistics, report parsing, outcome
 * reads) used to run in worker threads. glibc keeps the memory a finished
 * thread freed, so every run left 100-300 MiB resident in the server process.
 * A process hands all of it back when it exits; on the live data the CPU and
 * wall time were the same.
 *
 * Events: "message" (each message from the body), "error" (the process could
 * not be started) and "exit" (exit code; a signal counts as 1). "exit" comes
 * after every message the body sent.
 */
export class IsolatedTask extends EventEmitter {
  private readonly child: ChildProcess;
  private exitCode: number | null = null;
  private readonly exited: Promise<number>;

  constructor(body: string, workerData: unknown) {
    super();
    const source = `process.once("message", (workerData) => {
  const parentPort = {
    postMessage: (message) => { process.send(message); },
    on: (event, listener) => { process.on(event, listener); return parentPort; },
    once: (event, listener) => { process.once(event, listener); return parentPort; },
    off: (event, listener) => { process.off(event, listener); return parentPort; },
  };
${body}
});`;
    this.child = spawn(process.execPath, ["-e", source], {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      serialization: "advanced",
    });
    // The exit only counts once the message channel is closed as well, so a last
    // message is never overtaken by the exit.
    let processExited = false;
    let channelClosed = false;
    let code = 1;
    let resolveExit!: (code: number) => void;
    this.exited = new Promise((resolve) => { resolveExit = resolve; });
    const settle = () => {
      if (!processExited || !channelClosed || this.exitCode !== null) return;
      this.exitCode = code;
      resolveExit(code);
      this.emit("exit", code);
    };
    this.child.on("message", (message) => this.emit("message", message));
    this.child.once("disconnect", () => { channelClosed = true; settle(); });
    this.child.once("exit", (exitCode) => {
      processExited = true;
      code = exitCode ?? 1;
      if (!this.child.connected) channelClosed = true;
      settle();
    });
    this.child.once("error", (error) => {
      if (this.listenerCount("error") > 0) this.emit("error", error);
      processExited = true;
      channelClosed = true;
      settle();
    });
    this.child.send(workerData as never);
  }

  postMessage(message: unknown): void {
    if (this.child.connected) this.child.send(message as never);
  }

  /** Stops the process at once, like `Worker.terminate()`. */
  terminate(): Promise<number> {
    if (this.exitCode === null) this.child.kill("SIGKILL");
    return this.exited;
  }
}
