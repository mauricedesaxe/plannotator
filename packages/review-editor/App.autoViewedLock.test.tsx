/**
 * The launcher's auto-mark-viewed lock across the whole review app
 * (DOM_TESTS=1). `PLANNOTATOR_REVIEW_AUTO_VIEWED=0` makes the server advertise
 * `serverConfig.reviewAutoViewedLocked: true` on /api/diff.
 *
 * Regressions guarded: a browser whose cookie says auto-mark is on still
 * marking files viewed (or offering the toggle, or the first-time notice) in a
 * locked session; the lock writing the reviewer's cookie, which would change
 * their setting for every other review. The unlocked runs are the control:
 * they prove the same steps do mark and do show the toggle.
 */
import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resetStorageBackend, setStorageBackend, type StorageBackend } from "@plannotator/ui/utils/storage";
import { configStore } from "@plannotator/ui/config";

// Vite-only virtual module (`?worker&inline`): stubbed like App.panelView.test.tsx.
mock.module("./workerPool", () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

const hasDom = typeof document !== "undefined";
const appModule = hasDom ? await import("./App") : null;
const App = appModule?.default as typeof import("./App")["default"];
const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

const AUTO_VIEWED_COOKIE = "plannotator-review-auto-viewed";

const memory = new Map<string, string>();
const memoryBackend: StorageBackend = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, value) => void memory.set(k, value),
  removeItem: (k) => void memory.delete(k),
};

const file = (name: string) => [
  `diff --git a/src/${name} b/src/${name}`,
  "index 0000001..0000002 100644",
  `--- a/src/${name}`,
  `+++ b/src/${name}`,
  "@@ -1 +1 @@",
  "-a",
  "+b",
  "",
].join("\n");
const PATCH = file("ledger.ts") + file("review.ts");

class StubEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 1;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  addEventListener(): void {}
  removeEventListener(): void {}
  close(): void {}
}

let viewedWrites: Array<{ path: string; viewed: boolean }> = [];

function makeFetch(locked: boolean): typeof fetch {
  // SAFETY: the app only ever calls fetch(input, init).
  const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    if (rawUrl.startsWith("https://")) return new Response(null, { status: 404 });
    const url = new URL(rawUrl, "http://localhost");
    const method = init?.method ?? "GET";
    if (url.pathname === "/api/diff") {
      return Response.json({
        rawPatch: PATCH,
        gitRef: "uncommitted",
        snapshotId: "snap-1",
        origin: "claude-code",
        diffType: "uncommitted",
        hideWhitespace: false,
        repoInfo: { display: "acme/payments-service", branch: "add-refund-flow" },
        gitContext: { vcsType: "git", defaultBranch: "main", currentBranch: "add-refund-flow", diffOptions: [{ id: "uncommitted", label: "Uncommitted" }] },
        serverConfig: locked ? { reviewAutoViewedLocked: true } : {},
      });
    }
    if (url.pathname === "/api/diff/fresh") return Response.json({ fresh: true });
    if (url.pathname === "/api/review-progress") {
      if (method === "POST") {
        const body = JSON.parse(String(init?.body)) as { changes: Array<{ path: string; viewed: boolean }> };
        viewedWrites.push(...body.changes.map(({ path, viewed }) => ({ path, viewed })));
        return Response.json({ ok: true });
      }
      return Response.json({
        available: true,
        key: "scope-1",
        fingerprints: { "src/ledger.ts": "fl", "src/review.ts": "fr" },
        viewedFiles: [],
        suppressedFiles: [],
      });
    }
    if (url.pathname === "/api/ai/capabilities") return Response.json({ available: false, providers: [] });
    if (url.pathname === "/api/draft") return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json({});
  };
  return impl as unknown as typeof fetch;
}

let root: Root | null = null;
let host: HTMLElement | null = null;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 80 && !check(); attempt += 1) await settle();
  if (!check()) throw new Error(`timed out waiting for ${what}`);
}

/** Mount the review with the reviewer's cookie saying auto-mark is on. */
async function mount(locked: boolean): Promise<void> {
  setStorageBackend(memoryBackend);
  for (const name of ["plannotator-announce-tui-herdr-seen", "plannotator-announce-inbox-seen", "plannotator-token-hover-announcement-seen", "plannotator-review-dest-spotlight-seen"]) memory.set(name, "1");
  memory.set("plannotator-plan-look-choice-resolved", "true");
  memory.set("plannotator-guide-intro-seen", "2");
  memory.set("plannotator-guide-hint-acked", "true");
  memory.set("plannotator-edit-mode-announcement-seen", "3");
  memory.set(AUTO_VIEWED_COOKIE, "true");
  configStore.loadFromBackend();
  globalThis.fetch = makeFetch(locked);
  globalThis.EventSource = StubEventSource as unknown as typeof EventSource;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<App />);
  });
  await waitFor(() => document.body.textContent?.includes("add-refund-flow") ?? false, "the review to load");
  await waitFor(() => !!tree()?.shadowRoot?.querySelector('[data-item-type="file"]'), "the tree");
  await settle();
}

const tree = () => document.querySelector<HTMLElement>("[data-changes-tree]");
const fileRow = (name: string) => [...(tree()?.shadowRoot?.querySelectorAll<HTMLElement>('[data-item-type="file"]') ?? [])].find((row) => row.dataset.itemPath?.endsWith(name));
const isOpen = (name: string) => fileRow(name)?.getAttribute("aria-selected") === "true";

async function openFile(name: string): Promise<void> {
  await act(async () => fileRow(name)?.click());
  await waitFor(() => isOpen(name), `${name} to open`);
  await settle();
}

/** Read ledger.ts past the dwell floor in the single-file panel, then move on to review.ts. */
async function readLedgerThenMoveOn(): Promise<void> {
  await openFile("ledger.ts");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1300));
  });
  await openFile("review.ts");
  for (let attempt = 0; attempt < 10; attempt += 1) await settle();
}

async function autoViewedToggle(): Promise<HTMLElement | null> {
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="List options"]');
  if (!trigger) throw new Error("no List options menu");
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  await waitFor(() => !!document.querySelector("[data-review-tree-settings]"), "the List options menu");
  return document.querySelector<HTMLElement>("[data-review-tree-settings] [data-review-auto-viewed-toggle]");
}

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = originalFetch;
  globalThis.EventSource = originalEventSource;
  memory.clear();
  viewedWrites = [];
  resetStorageBackend();
  if (hasDom) document.body.replaceChildren();
});

afterAll(() => resetStorageBackend());

describe.if(hasDom)("the launcher's auto-mark-viewed lock", () => {
  test("control: unlocked, moving on from a read file marks it viewed and the toggle is offered", async () => {
    await mount(false);
    await readLedgerThenMoveOn();
    expect(viewedWrites).toContainEqual({ path: "src/ledger.ts", viewed: true });
    expect(document.querySelector("[data-auto-viewed-notice]")).not.toBeNull();
    expect(await autoViewedToggle()).not.toBeNull();
  });

  test("locked with the cookie on: nothing is auto-marked, no notice, no toggle, and the cookie is untouched", async () => {
    await mount(true);
    await readLedgerThenMoveOn();
    expect(viewedWrites).toEqual([]);
    expect(document.querySelector("[data-auto-viewed-notice]")).toBeNull();
    expect(await autoViewedToggle()).toBeNull();
    expect(memory.get(AUTO_VIEWED_COOKIE)).toBe("true");
    expect(configStore.get("reviewAutoViewed")).toBe(true);
  });
});
