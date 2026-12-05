/**
 * One search, every result on one page (Tery, 2026-10-30; replaced WP-S2's
 * tabs), end to end in the chat shell:
 *
 *  - every search is ONE answer stream; its photos and documents are shown
 *    from the stream's retrieval frame, before the answer is written;
 *  - every new search also matches its words against the descriptions of
 *    faces, at once (option A); a reopened search never searches by itself;
 *  - a photo question reads its time window from the words and sends it;
 *  - an older photo search with no answer offers to write one;
 *  - a face photo is ADDED to the search box (button, paste, drop) and
 *    searched on Send: alone, a face match; with words, both on one page.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  submitQueryStream: vi.fn(),
  searchPhotos: vi.fn(),
  searchFaces: vi.fn(),
  searchFacePhoto: vi.fn(),
  createConversation: vi.fn(),
  appendConversationMessage: vi.fn(),
  listConversations: vi.fn(),
  renameConversation: vi.fn(),
  uploadChatImage: vi.fn()
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}));
vi.mock("@/components/providers/AuthSessionProvider", () => ({
  useSession: () => ({ data: { user: { id: "u1", username: "cassie" } } }),
  useAuth: () => ({ hasPerm: () => true, me: null }),
  useOptionalAuth: () => null
}));
vi.mock("@/lib/api/queryStreamClient", () => ({ submitQueryStream: api.submitQueryStream }));
vi.mock("@/lib/search/photoSearch", () => ({ searchPhotos: api.searchPhotos }));
vi.mock("@/lib/search/liveFaceSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/search/liveFaceSearch")>()),
  searchFacesByText: api.searchFaces,
  searchFacesByPhoto: api.searchFacePhoto
}));
vi.mock("@/lib/api/chatImages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/chatImages")>()),
  uploadChatImage: api.uploadChatImage
}));
vi.mock("@/lib/api/userPreferenceClient", () => ({
  getUserPreferenceClient: () => Promise.resolve({ defaultTopK: 8 }),
  patchUserPreferenceClient: () => Promise.resolve({})
}));
vi.mock("@/lib/api/conversationClient", () => ({
  listConversations: api.listConversations,
  createConversation: api.createConversation,
  appendConversationMessage: api.appendConversationMessage,
  renameConversation: api.renameConversation
}));
vi.mock("@/lib/chat/useCatalogModels", () => ({
  useCatalogModels: () => ({ models: [{ tag: "qwen", name: "Qwen" }], loaded: true, defaultTag: "qwen" })
}));
vi.mock("@/lib/chat/useChatModelDisplay", () => ({
  useChatModelDisplay: () => ({ stageLabel: "Qwen" })
}));
vi.mock("@/components/prompts/PromptPickerModal", () => ({ PromptPickerModal: () => null }));

import { KulokoChatShell } from "@/components/chat/KulokoChatShell";

const PA = { code: "PA", rank: 1, display_label: "Protected A" };
const PHOTO = {
  source: "ski_lift.jpg",
  mediaKind: "image" as const,
  classification: PA,
  excerpt: "A person in a green and yellow ski parka stands on skis."
};
const REPORT = {
  source: "lift3_incident_log.pdf",
  mediaKind: "document_pdf" as const,
  classification: PA,
  excerpt: "18:42 skier in red jacket at Lift 3."
};

const FACE = {
  id: "f1",
  score: 0.61,
  source: "2b1f0c9e-1111-4a2b-9c3d-000000000001.jpg",
  description: "A Black man in his 30s with round glasses and a short beard.",
  name: "J Doe booking photo",
  classification: "Protected A",
  image_url: "/api/faces/images/f1"
};

beforeEach(() => {
  sessionStorage.clear();
  Object.values(api).forEach((fn) => fn.mockReset());
  api.listConversations.mockResolvedValue([]);
  api.createConversation.mockResolvedValue({
    id: "new-1", title: "New chat", updatedAt: "2026-10-26T09:00:00Z", messages: []
  });
  api.appendConversationMessage.mockResolvedValue({});
  api.renameConversation.mockImplementation((id: string, title: string) => Promise.resolve({ id, title }));
  api.submitQueryStream.mockResolvedValue({
    answer: "A skier in a red jacket was at Lift 3 at 18:42 (lift3_incident_log.pdf).",
    model: "qwen",
    sources: [PHOTO, REPORT]
  });
  api.searchPhotos.mockResolvedValue({
    photos: [{ source: PHOTO.source, classification: PA, description: PHOTO.excerpt }],
    otherCount: 1,
    sources: [PHOTO, REPORT]
  });
  api.searchFaces.mockResolvedValue([FACE]);
  api.searchFacePhoto.mockResolvedValue([FACE]);
  api.uploadChatImage.mockResolvedValue("ab".repeat(32) + ".jpg");
  // The caller's own photo is shown from a local blob: URL.
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:probe"), revokeObjectURL: vi.fn() });
  Element.prototype.scrollTo = vi.fn();
  // Thumbnails: refused, so no image work in these tests.
  vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
});

const composer = () => screen.getByLabelText("Your question") as HTMLTextAreaElement;
const section = (name: string) => screen.getByRole("region", { name });

async function ready() {
  render(<KulokoChatShell />);
  await waitFor(() => expect(api.listConversations).toHaveBeenCalled());
  await act(async () => {});
}

async function ask(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.keyDown(composer(), { key: "Enter" });
  await screen.findByText(/A skier in a red jacket was at Lift 3|From the log|I found nothing/);
}

const hitCards = () => screen.queryAllByTestId("hit");
const hitFor = (text: string | RegExp) => {
  const found = hitCards().find((card) =>
    typeof text === "string" ? card.textContent?.includes(text) : text.test(card.textContent ?? "")
  );
  if (!found) throw new Error(`no hit for ${String(text)}`);
  return found;
};
const FACE_TEXT = "AI-written description: " + FACE.description;

describe("one search, its hits on one list", () => {
  it("POSITIVE CONTROL: the answer, then what it used and the faces, on one list, no tabs and no empty sections", async () => {
    await ready();
    await ask("Who was near Lift 3 on the evening of Oct 18?");
    expect(api.submitQueryStream).toHaveBeenCalledTimes(1);
    expect(api.searchPhotos).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByText(/A skier in a red jacket was at Lift 3/)).toBeInTheDocument();
    // The document the answer used, with its passage and that it was used.
    const report = hitFor("lift3_incident_log.pdf");
    expect(within(report).getByTestId("hit-text")).toHaveTextContent("18:42 skier in red jacket at Lift 3.");
    expect(report).toHaveTextContent("Used in the answer");
    // Faces, at once, from the same words (option A), searched once.
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();
    expect(api.searchFaces).toHaveBeenCalledTimes(1);
    expect(api.searchFaces).toHaveBeenCalledWith("Who was near Lift 3 on the evening of Oct 18?");
    // The photo the answer did not name was only searched: one click away.
    expect(screen.queryByText("ski_lift.jpg")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 other thing searched" }));
    expect(hitFor("ski_lift.jpg")).toBeInTheDocument();
    expect(screen.queryAllByRole("region")).toHaveLength(0);
    expect(screen.getAllByTestId("search-results")).toHaveLength(1);
  });

  it("filter chips count what was found, and All is the default", async () => {
    await ready();
    await ask("Who was near Lift 3?");
    await screen.findByText(FACE_TEXT);
    const chips = screen.getByRole("group", { name: "Show" });
    expect(within(chips).getByRole("button", { name: "All 2" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(chips).getByRole("button", { name: "Mugshots 1" }));
    expect(hitCards()).toHaveLength(1);
    expect(screen.queryByText("lift3_incident_log.pdf")).toBeNull();
    fireEvent.click(within(chips).getByRole("button", { name: "All 2" }));
    expect(hitCards()).toHaveLength(2);
  });

  it("official mugshots and unknown faces have their own chips, never one Faces pile", async () => {
    const UNKNOWN = { ...FACE, id: "u1", source: "scene.jpg", name: undefined, media_kind: "image", mugshot: false };
    api.searchFaces.mockResolvedValue([UNKNOWN, FACE]);
    await ready();
    await ask("Who was near Lift 3?");
    await screen.findAllByText(FACE_TEXT);
    const chips = screen.getByRole("group", { name: "Show" });
    expect(within(chips).queryByRole("button", { name: /^Faces/ })).toBeNull();
    fireEvent.click(within(chips).getByRole("button", { name: "Unknown faces 1" }));
    expect(hitCards()).toHaveLength(1);
    expect(hitCards()[0]).toHaveTextContent("Unknown face in scene.jpg");
    fireEvent.click(within(chips).getByRole("button", { name: "Mugshots 1" }));
    expect(hitCards()).toHaveLength(1);
    expect(hitCards()[0]).not.toHaveTextContent("Unknown face");
  });

  it("the face notices are said once: the warning with the first face, the audit note in the footer", async () => {
    api.searchFaces.mockResolvedValue([FACE, { ...FACE, id: "f2", source: "other.jpg" }]);
    await ready();
    await ask("Who was near Lift 3?");
    await screen.findAllByText(FACE_TEXT);
    expect(screen.getAllByText(/Candidates, not identifications/)).toHaveLength(1);
    expect(screen.getAllByText("Your face searches are recorded under your name.")).toHaveLength(1);
  });

  it("while the answer is written, possible matches are counted, not shown; faces show at once", async () => {
    let finish: (value: unknown) => void = () => {};
    api.submitQueryStream.mockImplementation(
      (_request: unknown, handlers: { onRetrieval?: (frame: unknown) => void }) => {
        handlers.onRetrieval?.({
          type: "classification",
          sources: { [PHOTO.source]: PA, [REPORT.source]: PA },
          excerpts: { [REPORT.source]: { excerpt: REPORT.excerpt, page: null } }
        });
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
    );
    await ready();
    fireEvent.change(composer(), { target: { value: "Who was near Lift 3?" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(await screen.findByText("Writing an answer from 2 possible matches…")).toBeInTheDocument();
    // A card that might vanish when the answer does not use it is not shown.
    expect(screen.queryByText("ski_lift.jpg")).toBeNull();
    expect(screen.queryByText("lift3_incident_log.pdf")).toBeNull();
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();

    await act(async () => {
      finish({
        answer: "A skier in a red jacket was at Lift 3 at 18:42 (lift3_incident_log.pdf).",
        model: "qwen",
        sources: [PHOTO, REPORT]
      });
    });
    expect(await screen.findByText(/A skier in a red jacket was at Lift 3/)).toBeInTheDocument();
    expect(screen.queryByText(/Writing an answer/)).toBeNull();
    // Positive control: what the answer used appears once it is written.
    expect(hitFor("lift3_incident_log.pdf")).toHaveTextContent("Used in the answer");
    // One result, the same one: the faces found while it was written stay.
    expect(screen.getAllByTestId("search-results")).toHaveLength(1);
    expect(screen.getByText(FACE_TEXT)).toBeInTheDocument();
    expect(api.searchFaces).toHaveBeenCalledTimes(1);
    expect(api.submitQueryStream).toHaveBeenCalledTimes(1);
  });

  it("nothing found is one short block, with no empty sections", async () => {
    api.submitQueryStream.mockResolvedValue({ answer: "No matching documents.", model: "qwen", sources: [] });
    api.searchFaces.mockResolvedValue([]);
    await ready();
    fireEvent.change(composer(), { target: { value: "zzqx" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    const nothing = await screen.findByTestId("nothing-found");
    await waitFor(() => expect(api.searchFaces).toHaveBeenCalled());
    await act(async () => {});
    expect(nothing).toHaveTextContent("Nothing found for “zzqx”.");
    expect(nothing).toHaveTextContent(
      "Searched documents, photos, videos and faces. Try other words, or add a photo of a face."
    );
    expect(hitCards()).toHaveLength(0);
    expect(screen.queryByText("No photos matched.")).toBeNull();
    expect(screen.queryByText("No faces matched.")).toBeNull();
    expect(screen.queryByText("No documents matched.")).toBeNull();
    expect(screen.queryByRole("group", { name: "Show" })).toBeNull();
  });

  it("D4: a not-found answer shows the same block as an empty search", async () => {
    // Positive control first: something WAS searched (one document), and
    // the answer did not use it.
    api.submitQueryStream.mockResolvedValue({
      answer: "Not found in provided context\nSources: lift3_incident_log.pdf",
      model: "qwen",
      sources: [REPORT]
    });
    api.searchFaces.mockResolvedValue([]);
    await ready();
    fireEvent.change(composer(), { target: { value: "zzqx" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    const nothing = await screen.findByTestId("nothing-found");
    await act(async () => {});
    expect(nothing).toHaveTextContent("Nothing found for “zzqx”.");
    expect(screen.queryByText(/Not found in provided context/)).toBeNull();
    expect(screen.getByRole("button", { name: "Show 1 other thing searched" })).toBeInTheDocument();
  });

  it("the automatic face search fails quietly; one the user asks for says so and can be tried again", async () => {
    // Demo polish (Tery, 2026-11-05): no failure line under every answer when
    // the appliance has no face service. The result keeps its button instead.
    api.searchFaces.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
    await ready();
    await ask("Who was near Lift 3?");
    const ask2 = await screen.findByRole("button", { name: "Search faces for these words" });
    expect(screen.queryByText(/Face search didn.t answer/)).toBeNull();
    fireEvent.click(ask2);
    expect(await screen.findByText(/Face search didn.t answer/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();
    expect(api.searchFaces).toHaveBeenCalledTimes(3);
  });
});

describe("a photo question", () => {
  it("the time window is said before Send, and sent with the one search", async () => {
    await ready();
    fireEvent.change(composer(), { target: { value: "photos of skiing 2026-10-18 evening" } });
    expect(screen.getByTestId("time-chip")).toHaveTextContent("Taken 18 Oct 2026 · 17:00–20:59 · camera clock");
    expect(api.submitQueryStream).not.toHaveBeenCalled(); // shown, not yet run
    fireEvent.keyDown(composer(), { key: "Enter" });
    await screen.findByText(/A skier in a red jacket was at Lift 3/);
    expect(api.submitQueryStream).toHaveBeenCalledTimes(1);
    expect(api.searchPhotos).not.toHaveBeenCalled();
    const [request] = api.submitQueryStream.mock.calls[0];
    expect(request.filters).toEqual({ captured_from: "2026-10-18T17:00", captured_to: "2026-10-18T20:59" });
    // Positive control: an ordinary question reads no window.
    fireEvent.change(composer(), { target: { value: "What did the 2026-10-18 report say?" } });
    expect(screen.queryByTestId("time-chip")).toBeNull();
  });

  it("removing the chip searches any time", async () => {
    await ready();
    fireEvent.change(composer(), { target: { value: "photos 2026-10-18" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove the time window" }));
    expect(screen.queryByTestId("time-chip")).toBeNull();
    fireEvent.keyDown(composer(), { key: "Enter" });
    await waitFor(() => expect(api.submitQueryStream).toHaveBeenCalledTimes(1));
    expect(api.submitQueryStream.mock.calls[0][0].filters).toBeUndefined();
  });
});

const OLD_PHOTO_SEARCH = {
  id: "m2",
  role: "assistant",
  content: "1 photo matched.",
  createdAt: "2026-10-26T09:00:02Z",
  metadata: JSON.stringify({
    photos: { photos: [{ source: "ski_lift.jpg", classification: PA }], otherCount: 1, window: null },
    sources: [PHOTO, REPORT],
    resultId: "r1",
    filters: { captured_from: "2026-10-18T17:00", captured_to: "2026-10-18T20:59" }
  })
};

function reopen(messages: unknown[]) {
  api.listConversations.mockResolvedValue([
    { id: "c1", title: "photos of skiing", updatedAt: "2026-10-26T10:00:00Z", messages }
  ]);
}

describe("a reopened search", () => {
  it("shows everything it kept and searches nothing by itself; Faces offers the search", async () => {
    reopen([
      { id: "m1", role: "user", content: "photos of skiing", createdAt: "2026-10-26T09:00:00Z" },
      OLD_PHOTO_SEARCH,
      {
        id: "m3",
        role: "assistant",
        content: "The written answer, from later.",
        createdAt: "2026-10-26T09:05:00Z",
        metadata: JSON.stringify({ sources: [REPORT], model: "qwen", answerFor: "r1" })
      }
    ]);
    await ready();
    expect(await screen.findByText("The written answer, from later.")).toBeInTheDocument();
    expect(screen.getAllByTestId("search-results")).toHaveLength(1);
    // A photo search's photos are its matches.
    expect(screen.getByRole("button", { name: "Open ski_lift.jpg" })).toBeInTheDocument();
    await act(async () => {});
    expect(api.searchFaces).not.toHaveBeenCalled();
    expect(api.submitQueryStream).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Search faces for these words" }));
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();
    expect(api.searchFaces).toHaveBeenCalledWith("photos of skiing");
  });

  it("an older photo search with no answer offers one, written ONCE with its own filters", async () => {
    reopen([
      { id: "m1", role: "user", content: "photos of skiing", createdAt: "2026-10-26T09:00:00Z" },
      OLD_PHOTO_SEARCH
    ]);
    await ready();
    fireEvent.click(await screen.findByRole("button", { name: "Write an answer" }));
    expect(await screen.findByText(/A skier in a red jacket was at Lift 3/)).toBeInTheDocument();
    expect(api.submitQueryStream).toHaveBeenCalledTimes(1);
    const [request] = api.submitQueryStream.mock.calls[0];
    expect(request.query).toBe("photos of skiing");
    expect(request.filters).toEqual({ captured_from: "2026-10-18T17:00", captured_to: "2026-10-18T20:59" });
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(1));
    expect(api.appendConversationMessage.mock.calls[0][0].metadata.answerFor).toBe("r1");
    // Shown in that search's results, not as a turn of its own.
    expect(screen.getAllByTestId("search-results")).toHaveLength(1);
  });
});

describe("a description of a person (WP-S4)", () => {
  it("faces are matched on descriptions, labelled as candidates, with no score, and saved as references", async () => {
    await ready();
    fireEvent.change(composer(), { target: { value: "black man with glasses and a beard" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();
    expect(api.searchFaces).toHaveBeenCalledWith("black man with glasses and a beard");
    expect(screen.getByRole("note")).toHaveTextContent(
      "Matched on AI-written descriptions of faces, not on the faces themselves."
    );
    expect(screen.getByRole("note")).toHaveTextContent(
      "Candidates, not identifications. A candidate is an investigative lead only — never grounds for arrest, search or charge on its own."
    );
    expect(
      screen.getByText("Reference label (from file name) · unverified: J Doe booking photo")
    ).toBeInTheDocument();
    expect(screen.queryByText(/0.61/)).toBeNull();
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(2));
    const saved = api.appendConversationMessage.mock.calls[1][0];
    // The matches go on the record (references only) so a reopened chat
    // shows them; each picture is fetched again through the gate.
    expect(saved.metadata.faces).toEqual([FACE]);
  });

  it("a reopened chat shows the faces on record without searching again", async () => {
    reopen([
      { id: "m1", role: "user", content: "black man with glasses", createdAt: "2026-10-26T09:00:00Z" },
      {
        id: "m2",
        role: "assistant",
        content: "An answer.",
        createdAt: "2026-10-26T09:00:02Z",
        metadata: JSON.stringify({ sources: [REPORT], resultId: "r1", faces: [FACE] })
      }
    ]);
    await ready();
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();
    await act(async () => {});
    expect(api.searchFaces).not.toHaveBeenCalled();
  });
});

const probe = (name = "probe.jpg", type = "image/jpeg") =>
  new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], name, { type });

function clipboardWith(file: File) {
  return {
    items: [{ kind: "file", type: file.type, getAsFile: () => file }],
    files: [file],
    types: ["Files"]
  };
}

describe("a face photo in the search box", () => {
  const send = () => fireEvent.keyDown(composer(), { key: "Enter" });

  it("the photo button in the box adds it; nothing is searched until Send", async () => {
    await ready();
    expect(composer()).toHaveAttribute(
      "placeholder",
      "Ask a question, describe a person, or add a photo of a face"
    );
    expect(screen.getByRole("button", { name: "Add a photo of a face" })).toBeInTheDocument();
    const photo = probe();
    fireEvent.change(screen.getByTestId("face-photo-input"), { target: { files: [photo] } });
    const attached = await screen.findByTestId("attached-photo");
    expect(attached).toHaveTextContent("probe.jpg");
    expect(attached).toHaveTextContent("Searches for this face — add words to search them too");
    // Positive control for the wait: added, not searched.
    expect(api.searchFacePhoto).not.toHaveBeenCalled();
    expect(api.createConversation).not.toHaveBeenCalled();
    // Removing it leaves nothing to send.
    fireEvent.click(screen.getByRole("button", { name: "Remove the photo" }));
    expect(screen.queryByTestId("attached-photo")).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("a photo alone: Send compares the face, its own turn, saved as text only", async () => {
    await ready();
    const photo = probe();
    fireEvent.change(screen.getByTestId("face-photo-input"), { target: { files: [photo] } });
    await screen.findByTestId("attached-photo");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    send();
    expect(await screen.findByText("AI-written description: " + FACE.description)).toBeInTheDocument();
    expect(api.searchFacePhoto).toHaveBeenCalledWith(photo);
    expect(screen.queryByTestId("attached-photo")).toBeNull();
    expect(screen.getByText("Face photo: probe.jpg")).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "Face photo: probe.jpg" })).toHaveAttribute("src", "blob:probe");
    expect(
      screen.getByText("Matched on the face in your photo, by the appliance's face model.")
    ).toBeInTheDocument();
    expect(screen.getByText("Your face searches are recorded under your name.")).toBeInTheDocument();
    // No words: no answer, no photo or document search.
    expect(api.submitQueryStream).not.toHaveBeenCalled();
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(2));
    const [question, result] = api.appendConversationMessage.mock.calls.map((c) => c[0]);
    expect(question).toMatchObject({ role: "user", content: "Face photo: probe.jpg", metadata: { facePhoto: "probe.jpg", photoRef: "ab".repeat(32) + ".jpg" } });
    expect(api.uploadChatImage).toHaveBeenCalledWith(photo);
    expect(result.metadata.facePhoto).toBe("probe.jpg");
    // The matches are kept (references); the photo itself never is.
    expect(result.metadata.faces).toEqual([FACE]);
    expect(JSON.stringify(result.metadata)).not.toContain("blob:");
  });

  it("a photo with words: one search, the face matched on the photo and the words searched for everything else", async () => {
    await ready();
    const photo = probe();
    fireEvent.change(screen.getByTestId("face-photo-input"), { target: { files: [photo] } });
    fireEvent.change(composer(), { target: { value: "near Lift 3 on Oct 18" } });
    expect(screen.getByTestId("attached-photo")).toHaveTextContent("Searches for this face and your words");
    send();
    expect(await screen.findByText(/A skier in a red jacket was at Lift 3/)).toBeInTheDocument();
    expect(api.submitQueryStream).toHaveBeenCalledTimes(1);
    expect(api.submitQueryStream.mock.calls[0][0].query).toBe("near Lift 3 on Oct 18");
    // Faces is the photo's face, not the words against descriptions.
    expect(api.searchFacePhoto).toHaveBeenCalledWith(photo);
    expect(api.searchFaces).not.toHaveBeenCalled();
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(
      "Matched on the face in your photo, by the appliance's face model."
    );
    expect(hitFor("lift3_incident_log.pdf")).toBeInTheDocument();
    expect(screen.getAllByTestId("search-results")).toHaveLength(1);
    // The question shows the photo with the words; only the name is saved.
    expect(screen.getByText("near Lift 3 on Oct 18")).toBeInTheDocument();
    expect(await screen.findByRole("img", { name: "Face photo: probe.jpg" })).toBeInTheDocument();
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(2));
    const [question, answer] = api.appendConversationMessage.mock.calls.map((c) => c[0]);
    expect(question).toMatchObject({ role: "user", content: "near Lift 3 on Oct 18", metadata: { withPhoto: "probe.jpg", photoRef: "ab".repeat(32) + ".jpg" } });
    expect(answer.metadata.withPhoto).toBe("probe.jpg");
    expect(answer.metadata.faces).toEqual([FACE]);
    expect(JSON.stringify(answer.metadata)).not.toContain("blob:");
  });

  it("a reopened chat shows the question's photo, fetched from the owner-only route", async () => {
    const ref = "cd".repeat(32) + ".png";
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fetchMock = vi.fn(async (url: string) =>
      url === `/api/conversations/images/${ref}`
        ? new Response(png, { status: 200, headers: { "content-type": "image/png" } })
        : new Response("", { status: 404 })
    );
    vi.stubGlobal("fetch", fetchMock);
    reopen([
      {
        id: "m1",
        role: "user",
        content: "Face photo: probe.png",
        createdAt: "2026-10-26T09:00:00Z",
        metadata: JSON.stringify({ facePhoto: "probe.png", photoRef: ref })
      },
      {
        id: "m2",
        role: "assistant",
        content: "Compared the face in a photo.",
        createdAt: "2026-10-26T09:00:02Z",
        metadata: JSON.stringify({ facePhoto: "probe.png", resultId: "r1", faces: [FACE] })
      }
    ]);
    await ready();
    expect(await screen.findByRole("img", { name: "Face photo: probe.png" })).toHaveAttribute("src", "blob:probe");
    expect(fetchMock).toHaveBeenCalledWith(`/api/conversations/images/${ref}`, expect.anything());
    expect(api.searchFacePhoto).not.toHaveBeenCalled();
  });

  it("pasting a picture into the search box adds it; pasting text stays text", async () => {
    await ready();
    fireEvent.paste(composer(), { clipboardData: { items: [], files: [], types: ["text/plain"] } });
    expect(screen.queryByTestId("attached-photo")).toBeNull();
    const photo = probe("pasted.png", "image/png");
    fireEvent.paste(composer(), { clipboardData: clipboardWith(photo) });
    expect(await screen.findByTestId("attached-photo")).toHaveTextContent("pasted.png");
    expect(api.searchFacePhoto).not.toHaveBeenCalled();
    send();
    await waitFor(() => expect(api.searchFacePhoto).toHaveBeenCalledWith(photo));
    expect(await screen.findByTestId("face-photo-result")).toBeInTheDocument();
  });

  it("dropping a photo anywhere on the screen adds it", async () => {
    await ready();
    const root = composer().closest(".k-os-chat") as HTMLElement;
    const photo = probe("dropped.jpg");
    fireEvent.dragOver(root, { dataTransfer: clipboardWith(photo) });
    expect(screen.getByText("Drop the photo to search for the face")).toBeInTheDocument();
    fireEvent.drop(root, { dataTransfer: clipboardWith(photo) });
    expect(await screen.findByTestId("attached-photo")).toHaveTextContent("dropped.jpg");
    expect(screen.queryByText("Drop the photo to search for the face")).toBeNull();
    expect(api.searchFacePhoto).not.toHaveBeenCalled();
  });

  it("a file that isn't a photo is refused in plain words, and nothing is added", async () => {
    await ready();
    fireEvent.change(screen.getByTestId("face-photo-input"), {
      target: { files: [probe("statement.pdf", "application/pdf")] }
    });
    expect(
      await screen.findByText("That file isn't a photo Face search can read. Use JPEG, PNG, WebP, GIF or BMP.")
    ).toBeInTheDocument();
    expect(screen.queryByTestId("attached-photo")).toBeNull();
    expect(api.searchFacePhoto).not.toHaveBeenCalled();
    expect(api.createConversation).not.toHaveBeenCalled();
  });

  it("the appliance's reason is shown when it refuses the photo, and it can be tried again", async () => {
    const { ApiError } = await import("@/lib/api/controlPlane");
    api.searchFacePhoto.mockRejectedValueOnce(new ApiError(422, "no face found in the image"));
    await ready();
    fireEvent.change(screen.getByTestId("face-photo-input"), { target: { files: [probe()] } });
    await screen.findByTestId("attached-photo");
    send();
    expect(await screen.findByText(/No face found in the image\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("AI-written description: " + FACE.description)).toBeInTheDocument();
  });

  it("reopened, it says the photo isn't kept and searches nothing", async () => {
    api.listConversations.mockResolvedValue([
      {
        id: "c1",
        title: "Face photo: probe.jpg",
        updatedAt: "2026-10-26T10:00:00Z",
        messages: [
          {
            id: "m1", role: "user", content: "Face photo: probe.jpg", createdAt: "2026-10-26T09:00:00Z",
            metadata: JSON.stringify({ facePhoto: "probe.jpg" })
          },
          {
            id: "m2", role: "assistant", content: "Compared the face in a photo.", createdAt: "2026-10-26T09:00:02Z",
            metadata: JSON.stringify({ facePhoto: "probe.jpg", resultId: "r1" })
          }
        ]
      }
    ]);
    await ready();
    expect(
      await screen.findByText("The photo isn't kept after you leave this screen. Choose or paste it again to compare.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Face photo/ })).toBeNull();
    expect(api.searchFacePhoto).not.toHaveBeenCalled();
  });

  it("a reopened photo-and-words search names the photo and offers nothing it can't do", async () => {
    api.listConversations.mockResolvedValue([
      {
        id: "c1",
        title: "near Lift 3",
        updatedAt: "2026-10-26T10:00:00Z",
        messages: [
          {
            id: "m1", role: "user", content: "near Lift 3", createdAt: "2026-10-26T09:00:00Z",
            metadata: JSON.stringify({ withPhoto: "probe.jpg" })
          },
          {
            id: "m2", role: "assistant", content: "From the log.", createdAt: "2026-10-26T09:00:02Z",
            metadata: JSON.stringify({ sources: [REPORT], model: "qwen", withPhoto: "probe.jpg" })
          }
        ]
      }
    ]);
    await ready();
    expect(await screen.findByText("Face photo: probe.jpg")).toBeInTheDocument();
    expect(
      screen.getByText("The photo isn't kept after you leave this screen. Add it again to compare.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Search faces for these words" })).toBeNull();
    await act(async () => {});
    expect(api.searchFacePhoto).not.toHaveBeenCalled();
    expect(api.searchFaces).not.toHaveBeenCalled();
  });

  it("a face photo turn is never sent to the model as conversation", async () => {
    await ready();
    fireEvent.change(screen.getByTestId("face-photo-input"), { target: { files: [probe()] } });
    await screen.findByTestId("attached-photo");
    send();
    await screen.findByText("AI-written description: " + FACE.description);
    await waitFor(() => expect(api.appendConversationMessage).toHaveBeenCalledTimes(2));
    fireEvent.change(composer(), { target: { value: "What do the lodge statements say?" } });
    send();
    await waitFor(() => expect(api.submitQueryStream).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(api.submitQueryStream.mock.calls[0][0].history ?? [])).not.toContain("Face photo");
  });
});

describe("earlier questions (WP-S3)", () => {
  it("collapse to one line when a follow-up is asked, and open again on request", async () => {
    await ready();
    await ask("Who was near Lift 3 on the evening of Oct 18?");
    api.submitQueryStream.mockResolvedValueOnce({ answer: "The follow-up answer.", model: "qwen", sources: [REPORT] });
    fireEvent.change(composer(), { target: { value: "And at 19:04?" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(await screen.findByText("The follow-up answer.")).toBeInTheDocument();

    // The earlier result: one line with its answer and what it found.
    const collapsed = screen.getByTestId("result-collapsed");
    expect(collapsed).toHaveTextContent(
      "A skier in a red jacket was at Lift 3 at 18:42 (lift3_incident_log.pdf). · 1 photo · 1 document"
    );
    // Positive control: the latest is open; the earlier one is not.
    expect(screen.getAllByTestId("search-results")).toHaveLength(1);
    fireEvent.click(within(collapsed).getByRole("button", { name: "Show results" }));
    expect(screen.queryByTestId("result-collapsed")).toBeNull();
    expect(screen.getAllByTestId("search-results")).toHaveLength(2);
    expect(screen.getByText(/A skier in a red jacket was at Lift 3/)).toBeInTheDocument();
    // Opening it again is not a search.
    expect(api.submitQueryStream).toHaveBeenCalledTimes(2);
  });
});

describe("the start", () => {
  it("says what one search covers; an example goes in the box and is not sent", async () => {
    await ready();
    expect(screen.getByRole("heading", { name: "What are you looking for?" })).toBeInTheDocument();
    const kinds = screen.getByRole("list", { name: "What one search covers" });
    expect(within(kinds).getByText("Documents")).toBeInTheDocument();
    expect(within(kinds).getByText("Photos")).toBeInTheDocument();
    // Faces: describe the person, or bring a photo (the card opens the picker).
    expect(within(kinds).getByRole("button", { name: /Faces/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Photos of a silver van taken yesterday evening/ }));
    expect(composer().value).toBe("Photos of a silver van taken yesterday evening");
    expect(api.searchPhotos).not.toHaveBeenCalled();
    expect(api.submitQueryStream).not.toHaveBeenCalled();
  });
});

describe("the search box is a search box", () => {
  it("hides the options row: model, passages, output, Advanced, Prompts", async () => {
    await ready();
    // Positive control: the box itself, its photo button and Send are there.
    expect(composer()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a photo of a face" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
    expect(screen.queryByLabelText("AI model")).toBeNull();
    expect(screen.queryByText(/passages to search/i)).toBeNull();
    expect(screen.queryByText(/^Output$/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Advanced/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Prompts" })).toBeNull();
  });
});

describe("results say only what they found", () => {
  const VAN = {
    source: "cctv_clip.mp4",
    classification: PA,
    excerpt: "[00:00:39] Text on screen: KULOKO DINER VAN 4471",
    moment: 39
  };

  it("POSITIVE CONTROL: what the answer used is a hit; what it only searched is one click away", async () => {
    api.submitQueryStream.mockResolvedValue({
      answer: "A skier in a red jacket was at Lift 3 at 18:42 (lift3_incident_log.pdf).",
      model: "qwen",
      sources: [REPORT, VAN]
    });
    await ready();
    await ask("Who was near Lift 3?");
    expect(hitFor("lift3_incident_log.pdf")).toBeInTheDocument();
    expect(screen.queryByText("cctv_clip.mp4")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 1 other thing searched" }));
    // A video is a video, at its moment.
    const van = hitFor("cctv_clip.mp4");
    expect(van).toHaveTextContent("Video at 0:39");
    expect(van).not.toHaveTextContent("Used in the answer");
  });

  it("a video hit opens the video at the moment that matched", async () => {
    api.submitQueryStream.mockResolvedValue({
      answer: "VAN 4471 is on screen at 00:00:39 (cctv_clip.mp4).",
      model: "qwen",
      sources: [VAN]
    });
    await ready();
    fireEvent.change(composer(), { target: { value: "VAN 4471" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await screen.findByText(/VAN 4471 is on screen/);
    fireEvent.click(screen.getByRole("button", { name: "Open cctv_clip.mp4" }));
    expect(await screen.findByRole("dialog", { name: "cctv_clip.mp4 at 0:39" })).toBeInTheDocument();
  });

  it("a face hit opens its photo in the viewer", async () => {
    await ready();
    await ask("Who was near Lift 3?");
    await screen.findByText(FACE_TEXT);
    fireEvent.click(screen.getByRole("button", { name: "Open Official mugshot" }));
    expect(await screen.findByRole("dialog", { name: `Face from ${FACE.source}` })).toBeInTheDocument();
  });

  it("'not found' with a face match: no answer box, the face, and nothing claimed as used", async () => {
    api.submitQueryStream.mockResolvedValue({
      answer: "Not found in provided context\nSources: cctv_clip.mp4",
      model: "qwen",
      sources: [VAN]
    });
    await ready();
    fireEvent.change(composer(), { target: { value: "black man with glasses" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(await screen.findByText(FACE_TEXT)).toBeInTheDocument();
    expect(screen.getByText("No document answers this directly. This is what matched:")).toBeInTheDocument();
    expect(screen.queryByText(/Not found in provided context/)).toBeNull();
    expect(screen.queryByText(/Sources: cctv_clip\.mp4/)).toBeNull();
    expect(screen.queryByText("cctv_clip.mp4")).toBeNull();
    expect(screen.queryByText(/Used in the answer/)).toBeNull();
  });

  it("a printed face record the answer used is not listed as a document", async () => {
    api.submitQueryStream.mockResolvedValue({
      answer: "Catherine Orozco, DOB 1991-05-18. Sources: Face record: mugshot_1.jpg",
      model: "qwen",
      sources: [{ source: "Face record: mugshot_1.jpg", classification: PA, excerpt: "NAME: Catherine Orozco" }]
    });
    await ready();
    fireEvent.change(composer(), { target: { value: "Who is Orozco Catherine" } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    await screen.findByText(/Catherine Orozco, DOB 1991-05-18/);
    await screen.findByText(FACE_TEXT);
    expect(hitCards().some((card) => card.textContent?.includes("Face record"))).toBe(false);
  });

  it("a face named in a printed record is titled by that name and says it matched on it", async () => {
    api.searchFaces.mockResolvedValue([
      { ...FACE, matched_on: "name", name: "Catherine Orozco", tombstone: "NAME: Catherine Orozco\nDOB: 1991-05-18" }
    ]);
    await ready();
    await ask("Who was near Lift 3?");
    const face = await screen.findByRole("button", { name: "Open Catherine Orozco" });
    expect(face).toBeInTheDocument();
    expect(hitFor("Catherine Orozco")).toHaveTextContent("Official mugshot · matched on the printed name");
    expect(hitFor("Catherine Orozco")).toHaveTextContent("DOB: 1991-05-18");
    expect(screen.getByRole("note")).toHaveTextContent(
      "Matched on the name in the printed record on the photo, read by OCR. A printed name can be misread."
    );
    expect(screen.queryByText(/add its photo to the search box/)).toBeNull();
  });

  it("description matches still say so", async () => {
    await ready();
    await ask("Who was near Lift 3?");
    await screen.findByText(FACE_TEXT);
    expect(screen.getByRole("note")).toHaveTextContent(
      "Matched on AI-written descriptions of faces, not on the faces themselves."
    );
  });
});
