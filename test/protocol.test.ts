import { describe, expect, it } from "vitest";
import * as Protocol from "../src/protocol.ts";

describe("route", () => {
  it("names each protocol route", () => {
    expect(Protocol.route("/v8/artifacts/status")).toEqual({ kind: "status" });
    expect(Protocol.route("/v8/artifacts/events")).toEqual({ kind: "events" });
    expect(Protocol.route("/v8/artifacts")).toEqual({ kind: "query" });
    expect(Protocol.route("/v8/artifacts/")).toEqual({ kind: "query" });
    expect(Protocol.route("/v8/artifacts/0123456789abcdef")).toEqual({
      kind: "artifact",
      hash: "0123456789abcdef",
    });
  });

  it("refuses anything that is not a single path-safe hash", () => {
    for (const path of [
      "/",
      "/v8",
      "/v2/user",
      "/v8/artifacts/a/b",
      "/v8/artifacts/..",
      "/v8/artifacts/a.b",
      "/v8/artifacts/a%2Fb",
      `/v8/artifacts/${"a".repeat(129)}`,
    ]) {
      expect(Protocol.route(path), path).toEqual({ kind: "unknown" });
    }
  });
});

describe("team", () => {
  const team = (query: string) => Protocol.team(new URLSearchParams(query));

  it("reads teamId, then slug, and defaults when neither is sent", () => {
    expect(team("teamId=team_abc")).toBe("team_abc");
    expect(team("slug=my-team")).toBe("my-team");
    expect(team("teamId=team_abc&slug=other")).toBe("team_abc");
    expect(team("")).toBe("default");
  });

  it("refuses a team that could escape its key prefix", () => {
    expect(team("slug=a/b")).toBeUndefined();
    expect(team("slug=..")).toBeUndefined();
    expect(team(`slug=${"a".repeat(65)}`)).toBeUndefined();
  });

  it("keeps teams apart in the bucket", () => {
    expect(Protocol.objectKey("a", "h")).not.toBe(Protocol.objectKey("b", "h"));
  });
});

describe("tokens", () => {
  it("extracts a bearer token", () => {
    expect(Protocol.bearer("Bearer abc")).toBe("abc");
    expect(Protocol.bearer("bearer abc")).toBe("abc");
    expect(Protocol.bearer(undefined)).toBeUndefined();
    expect(Protocol.bearer("Basic abc")).toBeUndefined();
    expect(Protocol.bearer("Bearer a b")).toBeUndefined();
    expect(Protocol.bearer("Bearer ")).toBeUndefined();
  });

  it("lets a read token read and a write token do everything", () => {
    for (const method of ["GET", "HEAD", "POST"]) expect(Protocol.allows("read", method)).toBe(true);
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      expect(Protocol.allows("read", method)).toBe(false);
      expect(Protocol.allows("write", method)).toBe(true);
    }
  });

  it("judges a preflight by the method it asks about", () => {
    expect(Protocol.intendedMethod("OPTIONS", "put")).toBe("PUT");
    expect(Protocol.intendedMethod("OPTIONS", undefined)).toBe("GET");
    expect(Protocol.intendedMethod("PUT", "GET")).toBe("PUT");
    expect(Protocol.allows("read", Protocol.intendedMethod("OPTIONS", "PUT"))).toBe(false);
  });
});

describe("metadata", () => {
  it("round-trips duration and tag through R2 custom metadata", () => {
    const metadata = Protocol.metadataFromHeaders({
      "x-artifact-duration": "1234",
      "x-artifact-tag": "q83vEjRWeJA=",
    });
    expect(metadata).toEqual({ duration: 1234, tag: "q83vEjRWeJA=" });
    const stored = Protocol.fromCustomMetadata(Protocol.toCustomMetadata(metadata));
    expect(Protocol.metadataHeaders(stored)).toEqual({
      "x-artifact-duration": "1234",
      "x-artifact-tag": "q83vEjRWeJA=",
    });
  });

  it("falls back to zero duration and no tag", () => {
    expect(Protocol.metadataFromHeaders({})).toEqual({ duration: 0, tag: undefined });
    expect(Protocol.metadataFromHeaders({ "x-artifact-duration": "-5" }).duration).toBe(0);
    expect(Protocol.metadataFromHeaders({ "x-artifact-duration": "nope" }).duration).toBe(0);
    expect(Protocol.metadataFromHeaders({ "x-artifact-tag": "bad tag\n" }).tag).toBeUndefined();
    expect(Protocol.metadataHeaders(Protocol.fromCustomMetadata(undefined))).toEqual({
      "x-artifact-duration": "0",
    });
  });
});

describe("bodies", () => {
  it("accepts only a plain decimal Content-Length", () => {
    expect(Protocol.contentLength("42")).toBe(42);
    expect(Protocol.contentLength(undefined)).toBeUndefined();
    expect(Protocol.contentLength("-1")).toBeUndefined();
    expect(Protocol.contentLength("1e3")).toBeUndefined();
    expect(Protocol.contentLength("")).toBeUndefined();
  });

  it("accepts only a bounded list of hashes", () => {
    expect(Protocol.queryHashes({ hashes: ["abc", "def"] })).toEqual(["abc", "def"]);
    expect(Protocol.queryHashes({ hashes: [] })).toEqual([]);
    expect(Protocol.queryHashes({ hashes: ["a/b"] })).toBeUndefined();
    expect(Protocol.queryHashes({ hashes: "abc" })).toBeUndefined();
    expect(Protocol.queryHashes(null)).toBeUndefined();
    expect(
      Protocol.queryHashes({ hashes: Array(Protocol.MAX_QUERY_HASHES + 1).fill("a") }),
    ).toBeUndefined();
  });
});
