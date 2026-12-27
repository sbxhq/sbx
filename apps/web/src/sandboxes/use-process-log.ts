import { PROCESS_LOG_TAIL, ProcessLogMessage, type SandboxId } from "@sbx/contract";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";

/** How many lines a log keeps on screen; older ones scroll away for good. */
const MAX_LINES = 2000;

const decodeFrame = Schema.decodeUnknownOption(Schema.fromJsonString(ProcessLogMessage));

/** sbx's own servers start each entry with `[hh:mm:ss.ms]`; the time goes to its own column. */
const TIMESTAMP = /^\[(\d\d:\d\d:\d\d)\.\d+\]\s?(.*)$/su;

/**
 * One printed line, with its place in the stream as a key that holds while older lines drop, and
 * its time apart from its text when it starts with one, read once as it arrives.
 */
export type ProcessLogLine = {
  readonly id: number;
  readonly time: string | null;
  readonly text: string;
};

const lineOf = (id: number, message: string): ProcessLogLine => {
  const timestamp = TIMESTAMP.exec(message);
  return { id, time: timestamp?.[1] ?? null, text: timestamp?.[2] ?? message };
};

/**
 * A process's log as the server streams it: its last lines, then each new one, until the socket
 * closes. The server refuses before the upgrade or closes it once the person or the VM can't read
 * it any more; either way the log stops, and opening it again starts over.
 */
export const useProcessLog = (sandboxId: SandboxId, processName: string) => {
  const [lines, setLines] = useState<ReadonlyArray<ProcessLogLine>>([]);
  // Once a line has a time the log keeps its time column, so the layout never flips back when
  // that line scrolls away.
  const [timed, setTimed] = useState(false);
  const [connected, setConnected] = useState(false);
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    const url = new URL(
      `/api/sandboxes/${sandboxId}/processes/${encodeURIComponent(processName)}/logs?tail=${PROCESS_LOG_TAIL}`,
      window.location.href,
    );
    url.protocol = url.protocol.replace("http", "ws");
    const socket = new WebSocket(url);
    // Closing it here is ours, not the server's: its close event must not say the log stopped.
    const listening = new AbortController();
    const { signal } = listening;
    let received = 0;
    // Lines that arrive within one frame are shown together, so a burst renders once, not per line.
    let pending: Array<ProcessLogLine> = [];
    let frameRequest: number | null = null;
    const show = () => {
      frameRequest = null;
      const arrived = pending;
      pending = [];
      if (arrived.some((line) => line.time !== null)) setTimed(true);
      setLines((shown) => [...shown, ...arrived].slice(-MAX_LINES));
    };
    socket.addEventListener(
      "message",
      (event) => {
        const frame = decodeFrame(event.data);
        if (Option.isNone(frame)) return;
        received += 1;
        pending.push(lineOf(received, frame.value.message));
        // A hidden tab runs no frames; it keeps only what the log would show.
        if (pending.length > MAX_LINES) pending.shift();
        frameRequest ??= requestAnimationFrame(show);
      },
      { signal },
    );
    socket.addEventListener("open", () => setConnected(true), { signal });
    socket.addEventListener("close", () => setStopped(true), { signal });
    return () => {
      if (frameRequest !== null) cancelAnimationFrame(frameRequest);
      listening.abort();
      socket.close();
    };
  }, [sandboxId, processName]);
  return { lines, timed, connected, stopped };
};
