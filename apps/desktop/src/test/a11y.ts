import axe from "axe-core";
import { expect } from "vitest";

/**
 * Asserts that the rendered surface has no axe-core accessibility violations.
 *
 * Page-level rules that require a full document layout are disabled because component
 * tests render isolated surfaces inside jsdom, which has no layout or color engine.
 */
export async function expectNoA11yViolations(container: Element): Promise<void> {
  const results = await axe.run(container, {
    rules: {
      "color-contrast": { enabled: false },
      region: { enabled: false },
      "landmark-one-main": { enabled: false },
      "page-has-heading-one": { enabled: false },
    },
  });

  const failures = results.violations.flatMap((violation) =>
    violation.nodes.map((node) => {
      const target = node.target.map(String).join(" ");
      const summary = node.failureSummary ? `\n    ${node.failureSummary}` : "";
      return `[${violation.impact ?? "unknown"}] ${violation.id} (${target}): ${violation.help}${summary}`;
    }),
  );

  expect(
    failures,
    failures.length > 0 ? `Accessibility violations found:\n${failures.join("\n")}` : undefined,
  ).toEqual([]);
}
