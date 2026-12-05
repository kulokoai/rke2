import { describe, expect, it } from "vitest";
import { resolveUploadStatus } from "@/components/upload/uploadStatus";

const event = (seq: number, stage: string, chunks: number | null = null) =>
  ({ seq, stage, chunk_count: chunks });

describe("upload pipeline status", () => {
  it("recovers a failed attempt when its retry indexes", () => {
    const failed = resolveUploadStatus([event(2030, "failed")], 1750)!;
    expect(failed.status).toBe("failed");
    const retry = resolveUploadStatus([
      event(2040, "extracting"), event(2032, "queued"), event(2030, "failed"),
    ], 1750, failed.lastEventId)!;
    expect(retry.status).toBe("processing");
    expect(retry.message).toBe("Processing — extracting");
    expect(resolveUploadStatus([
      event(2248, "indexed", 2), event(2245, "embedding"), event(2030, "failed"),
    ], 1750, retry.lastEventId)).toEqual({
      status: "indexed", message: "Indexed — 2 chunks, searchable", lastEventId: 2248,
    });
  });

  it("selects the latest stage even if events arrive out of order", () => {
    expect(resolveUploadStatus([
      event(3, "failed"), event(5, "embedding"), event(4, "queued"),
    ], 0)?.status).toBe("processing");
  });

  it("ignores previous uploads and stale or repeated responses", () => {
    expect(resolveUploadStatus([event(10, "indexed", 2)], 10)).toBeUndefined();
    expect(resolveUploadStatus([event(12, "failed")], 10, 14)).toBeUndefined();
    expect(resolveUploadStatus([event(14, "extracting")], 10, 14)).toBeUndefined();
    expect(resolveUploadStatus([event(9, "failed")], 10, 0)).toBeUndefined();
  });

  it("keeps no-content a warning rather than a failure", () => {
    expect(resolveUploadStatus([event(5, "no_content", 0)], 0)).toEqual({
      status: "no-content", lastEventId: 5,
    });
  });

  it("retains genuine failures and ignores unrecognized stages", () => {
    expect(resolveUploadStatus([event(5, "failed"), event(6, "unknown")], 0)?.status)
      .toBe("failed");
    expect(resolveUploadStatus([], 0)).toBeUndefined();
  });
});
