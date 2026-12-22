import { describe, expect, it } from "vitest";
import { cn } from "../cn";

describe("cn", () => {
  it("keeps custom font-size tokens distinct from text colors", () => {
    expect(cn("text-ink-inverse", "text-body")).toBe("text-ink-inverse text-body");
    expect(cn("text-ink-inverse", "text-label")).toBe("text-ink-inverse text-label");
  });

  it("still collapses conflicting colors and font sizes", () => {
    expect(cn("text-ink-inverse", "text-ink")).toBe("text-ink");
    expect(cn("text-body", "text-title")).toBe("text-title");
  });
});
