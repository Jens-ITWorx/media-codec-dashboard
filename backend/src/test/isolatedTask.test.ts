import { describe, expect, it } from "vitest";
import { IsolatedTask } from "../services/isolatedTask";

function collect(task: IsolatedTask): Promise<{ messages: unknown[]; code: number }> {
  const messages: unknown[] = [];
  task.on("message", (message) => messages.push(message));
  return new Promise((resolve) => task.once("exit", (code: number) => resolve({ messages, code })));
}

describe("IsolatedTask", () => {
  it("runs the body in its own process with workerData and delivers every message before the exit", async () => {
    const task = new IsolatedTask(`
      const { pid } = require("node:process");
      for (let i = 0; i < workerData.count; i++) parentPort.postMessage({ i, at: new Date(0), tags: new Set(["a"]) });
      parentPort.postMessage({ pid });
    `, { count: 50 });
    const { messages, code } = await collect(task);
    expect(code).toBe(0);
    expect(messages).toHaveLength(51);
    // Structured clone, as with a worker thread: Dates and Sets survive.
    expect(messages[0]).toEqual({ i: 0, at: new Date(0), tags: new Set(["a"]) });
    expect((messages[50] as { pid: number }).pid).not.toBe(process.pid);
  });

  it("answers messages from the parent and exits once the body stops listening", async () => {
    const task = new IsolatedTask(`
      let left = workerData.portions;
      const next = () => {
        if (left === 0) { parentPort.off("message", next); parentPort.postMessage({ done: true }); return; }
        parentPort.postMessage({ portion: left-- });
      };
      parentPort.on("message", next);
      next();
    `, { portions: 3 });
    const messages: unknown[] = [];
    task.on("message", (message: { portion?: number }) => {
      messages.push(message);
      if (message.portion) task.postMessage("next");
    });
    const code = await new Promise((resolve) => task.once("exit", resolve));
    expect(code).toBe(0);
    expect(messages).toEqual([{ portion: 3 }, { portion: 2 }, { portion: 1 }, { done: true }]);
  });

  it("reports a failing body as a non-zero exit", async () => {
    const { code, messages } = await collect(new IsolatedTask(`throw new Error("expected test failure");`, null));
    expect(code).not.toBe(0);
    expect(messages).toEqual([]);
  });

  it("terminate stops a busy body at once", async () => {
    const task = new IsolatedTask(`parentPort.postMessage("started"); for (;;) {}`, null);
    await new Promise((resolve) => task.once("message", resolve));
    const started = Date.now();
    expect(await task.terminate()).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5_000);
    // A second call returns the same result.
    expect(await task.terminate()).not.toBe(0);
  });
});
