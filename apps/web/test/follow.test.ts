import { describe, expect, it } from "vitest";
import { ended, standing } from "../src/follow";
import type { Job } from "../src/types";

const job = (id: string, kind: Job["kind"], state: Job["state"], updatedAt: string) => ({ id, kind, state, updatedAt }) as Job;

describe("watching an agent", () => {
  it("waits while the board still shows how things were before", () => {
    const old = [job("a", "question", "done", "10:00")];
    expect(ended("question", standing("question", old), old)).toBeNull();
    expect(ended("question", new Map(), [])).toBeNull();
  });

  it("waits while the job runs, and ends with how it ended", () => {
    const before = standing("question", [job("a", "question", "done", "10:00")]);
    expect(ended("question", before, [job("a", "question", "running", "10:05")])).toBeNull();
    expect(ended("question", before, [job("a", "question", "problem", "10:06")])?.state).toBe("problem");
  });

  it("goes by the kind of job that was asked for", () => {
    const before = standing("complaint", []);
    expect(ended("complaint", before, [job("q", "question", "done", "10:05"), job("c", "complaint", "running", "10:04")])).toBeNull();
    expect(ended("complaint", before, [job("q", "question", "running", "10:05"), job("c", "complaint", "waiting", "10:06")])?.id).toBe("c");
  });

  it("stays for as long as another question is still running", () => {
    const jobs = [job("a", "question", "done", "10:05"), job("b", "question", "running", "10:06")];
    expect(ended("question", new Map(), jobs)).toBeNull();
    expect(ended("question", new Map(), [jobs[0]!, job("b", "question", "done", "10:09")])?.id).toBe("b");
  });

  it("sees a yes that was filed before the first look", () => {
    const before = standing("complaint", [job("c", "complaint", "waiting", "10:00")]);
    expect(ended("complaint", before, [job("c", "complaint", "done", "10:01")])?.state).toBe("done");
  });
});
