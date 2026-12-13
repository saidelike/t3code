import {
  EnvironmentId,
  ProjectId,
  SourceControlProviderKind,
  type PullRequestDetailView,
  type PullRequestDiffResult,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";

type PageLayout = "short" | "long" | "mixed";

const diffAtoms = await vi.hoisted(async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const filePatch = (path: string, addition = "after()") =>
    [
      `diff --git a/${path} b/${path}`,
      "index 1111111..2222222 100644",
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -1,6 +1,6 @@",
      "-before()",
      `+${addition}`,
      " one()",
      " two()",
      " three()",
      " four()",
      " five()",
      "",
    ].join("\n");
  const firstPage: PullRequestDiffResult = {
    patch: filePatch("a.ts"),
    truncated: false,
    nextCursor: null,
  };
  const pagedDiffAtom = Atom.family((layout: PageLayout) => {
    const shortPages = layout === "short";
    const pages: Record<string, PullRequestDiffResult> = {
      first: {
        patch:
          layout === "mixed"
            ? filePatch("a.ts")
            : Array.from({ length: shortPages ? 2 : 40 }, (_, index) =>
                filePatch(index === 1 ? "early-1.test.ts" : `early-${index}.ts`),
              ).join(""),
        truncated: true,
        nextCursor: "page-2",
      },
      "page-2": {
        patch:
          layout === "mixed"
            ? "Patch in an unsupported format"
            : (shortPages ? filePatch("late.ts") : "") + filePatch("late.test.ts"),
        truncated: false,
        nextCursor: null,
      },
    };
    return Atom.family((cursor: string) => Atom.make(AsyncResult.success(pages[cursor]!)));
  });
  return {
    // An environment query whose refetch returns equal content hands back the previous value
    // itself, so a refresh publishes a new result around the very same page.
    diffAtom: Atom.make(() => AsyncResult.success(firstPage)),
    whitespaceOnlyDiffAtom: Atom.make(
      AsyncResult.success({ ...firstPage, patch: filePatch("a.ts", "  before()") }),
    ),
    onlyTestFilesDiffAtom: Atom.make(
      AsyncResult.success({ ...firstPage, patch: filePatch("a.test.ts") }),
    ),
    leadingSpaceDiffAtom: Atom.make(
      AsyncResult.success({
        ...firstPage,
        patch: [" note.txt", "note.txt"]
          .map((path) =>
            [
              `diff --git a/${path} b/${path}`,
              "new file mode 100644",
              "--- /dev/null",
              `+++ b/${path}`,
              "@@ -0,0 +1 @@",
              `+Added ${JSON.stringify(path)}`,
              "",
            ].join("\n"),
          )
          .join(""),
      }),
    ),
    testFileDiffAtom: Atom.make(() =>
      AsyncResult.success({
        patch:
          filePatch("early-0.ts") +
          filePatch("early-1.test.ts", "testOnly()") +
          filePatch("early-2.generated.ts") +
          (mocks.refreshed ? filePatch("early-3.ts") : ""),
        truncated: false,
        nextCursor: null,
      }),
    ),
    pagedDiffAtom,
  };
});
const {
  diffAtom,
  whitespaceOnlyDiffAtom,
  onlyTestFilesDiffAtom,
  leadingSpaceDiffAtom,
  testFileDiffAtom,
  pagedDiffAtom,
} = diffAtoms;

const mocks = vi.hoisted(() => ({
  pageLayout: null as PageLayout | null,
  withTestFile: false,
  onlyTestFiles: false,
  whitespaceOnly: false,
  withLeadingSpaceFile: false,
  refreshed: false,
  diffCommits: [] as Array<string | undefined>,
  viewedPaths: null as ReadonlySet<string> | null,
  changedPaths: new Set<string>(),
  viewedListeners: new Set<() => void>(),
}));

function deliverViewedPaths(paths: ReadonlySet<string> | null) {
  mocks.viewedPaths = paths;
  for (const listener of mocks.viewedListeners) listener();
}

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => vi.fn()) as never,
}));
vi.mock(import("./usePullRequestFilesViewed"), async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.viewedListeners.add(listener);
    return () => mocks.viewedListeners.delete(listener);
  };
  return {
    usePullRequestFilesViewed: () => {
      const viewedPaths = useSyncExternalStore(subscribe, () => mocks.viewedPaths);
      return {
        enabled: viewedPaths !== null,
        viewedCount: viewedPaths?.size ?? 0,
        isViewed: (path: string) => viewedPaths?.has(path) === true,
        isStale: (path: string) => mocks.changedPaths.has(path),
        setViewed: (path: string, viewed: boolean) => {
          const next = new Set(mocks.viewedPaths);
          if (viewed) next.add(path);
          else next.delete(path);
          deliverViewedPaths(next);
        },
        truncated: false,
        error: null,
        refresh: () => {},
      };
    },
  };
});
vi.mock(import("~/state/pullRequests"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      diff: (({ input }: { input: { cursor?: string; commit?: string } }) => {
        mocks.diffCommits.push(input.commit);
        if (mocks.pageLayout !== null) {
          return pagedDiffAtom(mocks.pageLayout)(input.cursor ?? "first");
        }
        if (mocks.onlyTestFiles) return onlyTestFilesDiffAtom;
        if (mocks.whitespaceOnly) return whitespaceOnlyDiffAtom;
        if (mocks.withLeadingSpaceFile) return leadingSpaceDiffAtom;
        return mocks.withTestFile ? testFileDiffAtom : diffAtom;
      }) as never,
    },
  };
});
import { render } from "../../../test/render";
import PullRequestCodeTab from "./PullRequestCodeTab";

const detail: PullRequestDetailView = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "author",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [],
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: false,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: false, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: false,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
};

function setup({ paged }: { paged: boolean }) {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  mocks.pageLayout = paged ? "long" : null;
  mocks.withTestFile = false;
  mocks.onlyTestFiles = false;
  mocks.whitespaceOnly = false;
  mocks.withLeadingSpaceFile = false;
  mocks.refreshed = false;
  mocks.diffCommits = [];
  mocks.viewedPaths = null;
  mocks.changedPaths.clear();
  mocks.viewedListeners.clear();
  localStorage.clear();
  // The tab remembers folds and scroll per pull request for the session; each test starts fresh.
  const environmentId = EnvironmentId.make(expect.getState().currentTestName ?? "environment");
  return { environmentId, tab: tabIn(environmentId) };
}

const tabIn =
  (environmentId: EnvironmentId) =>
  (
    refreshToken: number,
    revealRequest: { readonly path: string; readonly nonce: number } | null = null,
    revealUrl?: string,
    onRevealSettled?: (url: string) => void,
    tabDetail: PullRequestDetailView = detail,
  ) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={tabDetail}
      detail={{
        ...tabDetail,
        changedFiles:
          mocks.pageLayout === null
            ? mocks.withLeadingSpaceFile
              ? 2
              : 1
            : { short: 4, long: 41, mixed: 2 }[mocks.pageLayout],
        capabilities: { viewedFiles: "host", ...tabDetail.capabilities },
      }}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      refreshToken={refreshToken}
      revealRequest={revealRequest}
      revealUrl={revealUrl}
      onRevealSettled={onRevealSettled}
    />
  );

it("keeps the diff after a refresh that brings back the same page", async () => {
  const { tab } = setup({ paged: false });
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();

  await screen.rerender(tab(1));

  await expect
    .element(screen.getByText("This pull request has no file changes."))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
});

it("restores saved Viewed folds, follows cleared marks, and allows explicit expansion", async () => {
  const { tab } = setup({ paged: false });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  mocks.viewedPaths = new Set(["a.ts"]);
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).toBeChecked();
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toHaveAttribute("aria-expanded", "false");

  await screen.getByRole("button", { name: "Expand diff", exact: true }).click();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  screen.getByRole("checkbox", { name: "Viewed" }).element().focus();
  await userEvent.keyboard(" ");
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  screen.getByRole("checkbox", { name: "Viewed" }).element().focus();
  await userEvent.keyboard(" ");
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toHaveAttribute("aria-expanded", "false");

  deliverViewedPaths(new Set());
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).not.toBeChecked();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  deliverViewedPaths(new Set(["a.ts"]));
  await expect
    .element(screen.getByRole("button", { name: "Expand diff", exact: true }))
    .toHaveAttribute("aria-expanded", "false");
  await screen.getByRole("button", { name: "Expand all files", exact: true }).click();
  await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();

  // A remount, as after a thread switch, keeps the folds the reader left.
  await screen.rerender(<div />);
  await screen.rerender(tab(1));
  await expect
    .element(screen.getByRole("button", { name: "Collapse diff", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
});

function pagedContainer() {
  const container = document.createElement("div");
  container.className = "flex h-[500px] w-[900px]";
  return container;
}

async function expectFileHeaderShown(
  screen: Awaited<ReturnType<typeof render>>,
  container: HTMLElement,
  path: string,
) {
  const header = screen.getByText(path, { exact: true }).first();
  await expect.element(header).toBeInTheDocument();
  await vi.waitFor(() => {
    const bounds = container.querySelector(".diff-render-surface")!.getBoundingClientRect();
    const { top, bottom } = header.element().getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(bounds.top);
    expect(bottom).toBeLessThanOrEqual(bounds.bottom);
  });
}

it("scrolls to a file asked for as the tab opens", async () => {
  const { tab } = setup({ paged: true });
  const container = pagedContainer();
  await using screen = await render(tab(0, { path: "early-39.ts", nonce: 1 }), { container });

  await expectFileHeaderShown(screen, container, "early-39.ts");
});

it("hides viewed files and shows them again", async () => {
  const { tab } = setup({ paged: true });
  mocks.viewedPaths = new Set(["early-0.ts"]);
  mocks.changedPaths.add("early-2.ts");
  await using screen = await render(tab(0), { container: pagedContainer() });
  await expect.element(screen.getByText("early-0.ts", { exact: true }).first()).toBeVisible();
  const hideViewed = screen.getByRole("button", { name: "Hide viewed files" });

  await hideViewed.click();

  await expect.element(screen.getByText("early-0.ts", { exact: true })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("checkbox", { name: "Changed" })).toBeVisible();
  await hideViewed.click();
  await expect.element(screen.getByText("early-0.ts", { exact: true }).first()).toBeVisible();
});

it("offers Hide viewed files before the first viewed file loads and keeps it available while on", async () => {
  const { tab } = setup({ paged: true });
  mocks.viewedPaths = new Set(["late.test.ts"]);
  const environmentViewed = {
    ...detail,
    capabilities: { ...detail.capabilities, viewedFiles: "environment" as const },
  };
  await using screen = await render(tab(0, null, undefined, undefined, environmentViewed), {
    container: pagedContainer(),
  });
  await expect.element(screen.getByText("early-0.ts", { exact: true }).first()).toBeVisible();
  await expect.element(screen.getByText("late.test.ts", { exact: true })).not.toBeInTheDocument();

  await expect.element(screen.getByText("0+ / 41", { exact: true })).toBeVisible();
  const hideViewed = screen.getByRole("button", { name: "Hide viewed files" });
  await hideViewed.click();
  await expect.element(hideViewed).toHaveAttribute("aria-pressed", "true");
  deliverViewedPaths(new Set());
  await hideViewed.click();
  await expect.element(hideViewed).not.toBeInTheDocument();
});

it("marks a Shift-clicked range viewed after the first file of it was hidden", async () => {
  const { tab } = setup({ paged: true });
  mocks.viewedPaths = new Set(["early-0.ts"]);
  const container = document.createElement("div");
  container.className = "h-[500px] w-[400px]";
  await using screen = await render(tab(0), { container });
  await screen.getByRole("button", { name: "Hide viewed files" }).click();
  await expect.element(screen.getByText("early-10.ts", { exact: true }).first()).toBeVisible();

  await screen.getByRole("checkbox", { name: "Viewed" }).first().click();
  await expect.element(screen.getByText("early-10.ts", { exact: true })).not.toBeInTheDocument();
  await screen
    .getByRole("checkbox", { name: "Viewed" })
    .nth(1)
    .click({ modifiers: ["Shift"] });

  expect(mocks.viewedPaths).toContain("early-11.ts");
});

const reviewComment = {
  id: "comment",
  author: null,
  body: "Can we keep this guard?",
  createdAt: "2026-11-01T00:00:00.000Z",
  url: null,
};

it("keeps an open conversation expanded when filtering leaves only a raw patch", async () => {
  const { tab } = setup({ paged: true });
  mocks.pageLayout = "mixed";
  mocks.viewedPaths = new Set(["a.ts"]);
  const threadDetail: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread",
        path: "a.ts",
        line: null,
        side: "right",
        isResolved: true,
        isOutdated: false,
        comments: [reviewComment],
      },
    ],
  };
  await using screen = await render(tab(0, null, undefined, undefined, threadDetail), {
    container: pagedContainer(),
  });
  const rawPatch = screen.getByText("Patch in an unsupported format", { exact: true });
  await expect.element(rawPatch).toBeVisible();
  await screen.getByRole("button", { name: /Conversations not on the current diff/ }).click();
  await screen.getByRole("button", { name: /Resolved.*1 comment/ }).click();
  const comment = screen.getByText(reviewComment.body, { exact: true });
  await expect.element(comment).toBeVisible();

  await screen.getByRole("button", { name: "Hide viewed files" }).click();
  await expect.element(screen.getByRole("checkbox", { name: "Viewed" })).not.toBeInTheDocument();
  await expect.element(rawPatch).toBeVisible();
  await expect.element(comment).toBeVisible();
});

const replyingDetail: PullRequestDetailView = {
  ...detail,
  capabilities: {
    ...detail.capabilities,
    review: { inlineComment: false, reply: true, resolve: false, verdicts: [] },
  },
  viewerPermissions: { ...detail.viewerPermissions, comment: true },
  reviewThreads: [
    {
      id: "thread",
      path: "a.ts",
      line: 1,
      side: "right",
      isResolved: false,
      isOutdated: false,
      comments: [reviewComment],
    },
  ],
};

it("keeps a viewed file in the diff while replying to its inline conversation", async () => {
  const { tab } = setup({ paged: false });
  mocks.viewedPaths = new Set(["a.ts"]);
  await using screen = await render(tab(0, null, undefined, undefined, replyingDetail), {
    container: pagedContainer(),
  });
  await screen.getByRole("button", { name: "Expand diff" }).click();
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  const reply = screen.getByRole("textbox", { name: "Reply to this conversation" });
  await reply.fill("Yes, we still need it.");

  await screen.getByRole("button", { name: "Hide viewed files" }).click();
  await expect.element(reply).toHaveValue("Yes, we still need it.");
  const viewed = screen.getByRole("checkbox", { name: "Viewed" });
  viewed.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(viewed).not.toBeChecked();
  viewed.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(viewed).toBeChecked();
  await expect.element(reply).toHaveValue("Yes, we still need it.");
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(screen.getByText("All files are hidden.")).toBeVisible();
});

it("keeps a reply in the Conversations panel until it closes", async () => {
  const { tab } = setup({ paged: false });
  mocks.viewedPaths = new Set(["a.ts"]);
  await using screen = await render(tab(0, null, undefined, undefined, replyingDetail), {
    container: pagedContainer(),
  });
  const hideViewed = screen.getByRole("button", { name: "Hide viewed files" });
  const conversations = screen.getByRole("button", {
    name: /Conversations not on the current diff/,
  });
  await hideViewed.click();
  await conversations.click();
  await screen.getByRole("button", { name: "Reply", exact: true }).click();

  const reply = screen.getByRole("textbox", { name: "Reply to this conversation" });
  await reply.fill("Yes, we still need it.");
  await expect.element(reply).toHaveFocus();
  await expect.element(screen.getByText("All files are hidden.")).toBeVisible();

  await hideViewed.click();
  await expect.element(conversations).toHaveAttribute("aria-expanded", "true");
  await expect.element(reply).toHaveValue("Yes, we still need it.");
  await expect.element(screen.getByRole("button", { name: "Expand diff" })).toBeVisible();
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(conversations).not.toBeInTheDocument();
});

// regression: #42199 an agent's push re-keyed every file and dropped the comment being typed
it("keeps an unfinished inline comment when a background refresh changes another file", async () => {
  const { environmentId } = setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable = {
    ...detail,
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, inlineComment: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  const header = screen.getByText("early-0.ts", { exact: true }).first();
  await expect.element(header).toBeVisible();
  const root = header.element().getRootNode() as ShadowRoot;
  await userEvent.click(root.querySelector<HTMLElement>('[data-column-number="1"]')!);
  const input = () => screen.getByRole("textbox", { name: "Comment on lines early-0.ts:1" });
  await input().fill("Unsent review note");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent review note");
});

// An agent's push re-keys every file, which remounts the conversations drawn on their lines.
it("keeps an unsent reply to a review conversation when a background refresh changes the diff", async () => {
  const { environmentId } = setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread-1",
        path: "early-0.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Please rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
          },
        ],
      },
    ],
    capabilities: {
      ...detail.capabilities,
      review: { ...detail.capabilities.review, reply: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  const input = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await input().fill("Unsent reply");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Unsent reply");

  // A reply the user cancelled stays closed through the next refresh.
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  mocks.refreshed = false;
  await screen.rerender(reviewTab(2));
  await expect.element(screen.getByText("3 files", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
  await expect.element(input()).not.toBeInTheDocument();
});

it("keeps an unsaved edit to a review comment when a background refresh changes the diff", async () => {
  const { environmentId } = setup({ paged: false });
  mocks.withTestFile = true;
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, diffFilesCollapsed: false });
  using _preferences = {
    [Symbol.dispose]() {
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
  const reviewable: PullRequestDetailView = {
    ...detail,
    reviewThreads: [
      {
        id: "thread-1",
        path: "early-0.ts",
        line: 1,
        side: "right",
        isResolved: false,
        isOutdated: false,
        comments: [
          {
            id: "comment-1",
            author: { login: "reviewer", name: null, avatarUrl: null },
            body: "Please rename this.",
            createdAt: "2026-09-01T00:00:00Z",
            url: null,
            canEdit: true,
          },
        ],
      },
    ],
    capabilities: {
      ...detail.capabilities,
      edit: { changeRequest: false, comment: true },
    },
    viewerPermissions: { ...detail.viewerPermissions, comment: true },
  };
  const reviewTab = (backgroundRefreshToken: number) => (
    <PullRequestCodeTab
      scrollerRef={() => {}}
      environmentId={environmentId}
      reference={reviewable}
      detail={reviewable}
      selectedCommitOid={null}
      onSelectedCommitChange={() => {}}
      onRefresh={() => {}}
      backgroundRefreshToken={backgroundRefreshToken}
    />
  );
  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(reviewTab(0), { container });
  await screen.getByRole("button", { name: "Edit comment", exact: true }).click();
  const input = () => screen.getByRole("textbox", { name: "Edit comment" });
  await input().fill("Please rename this to total.");

  mocks.refreshed = true;
  await screen.rerender(reviewTab(1));

  await expect.element(screen.getByText("4 files", { exact: true })).toBeVisible();
  await expect.element(input()).toHaveValue("Please rename this to total.");
});

it("keeps an expanded file expanded when remounted, as after a thread switch", async () => {
  const { tab } = setup({ paged: false });
  {
    const container = document.createElement("div");
    container.className = "flex h-[700px] w-[900px]";
    await using screen = await render(tab(0), { container });
    const expand = screen.getByRole("button", { name: "Expand diff", exact: true });
    await expect.element(expand).toHaveAttribute("aria-expanded", "false");
    await expand.click();
    await expect.element(screen.getByText("three()", { exact: true })).toBeVisible();
  }

  const container = document.createElement("div");
  container.className = "flex h-[700px] w-[900px]";
  await using screen = await render(tab(0), { container });
  await expect.element(screen.getByText("1 file", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Collapse diff", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
});

it("comes back at the diff scroll position it left when remounted", async () => {
  const { tab } = setup({ paged: true });
  const surface = () => document.querySelector<HTMLElement>(".diff-render-surface")!;
  {
    await using screen = await render(tab(0), { container: pagedContainer() });
    await expect.element(screen.getByText("early-0.ts", { exact: true })).toBeVisible();
    surface().scrollTop = 600;
    surface().dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
  }

  await using screen = await render(tab(0), { container: pagedContainer() });
  await expect.element(screen.getByText(/\.ts$/).first()).toBeInTheDocument();
  await vi.waitFor(() => expect(surface().scrollTop).toBe(600));
});
