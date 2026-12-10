function matchesColonPrefixSegments(pathSegments: string[], query: string): boolean {
  const querySegments = query.split(":");
  if (querySegments.length > pathSegments.length) {
    return false;
  }

  return querySegments.every((querySeg, index) => {
    if (querySeg.length === 0) {
      return true;
    }
    const pathSeg = pathSegments[index];
    return Boolean(pathSeg?.startsWith(querySeg));
  });
}

function matchesToken(lowerPath: string, pathSegments: string[], token: string): boolean {
  if (lowerPath.includes(token)) {
    return true;
  }
  if (token.includes(":")) {
    return matchesColonPrefixSegments(pathSegments, token);
  }
  return false;
}

/**
 * Matches a colon-delimited account path against a search query supporting
 * case-insensitive substrings, colon-segmented prefix shorthands (`a:b:bca`),
 * and space-separated multi-token filtering (`bank usd`).
 */
export function matchesFuzzyPath(path: string, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (normalizedQuery.length === 0) {
    return true;
  }

  const lowerPath = path.toLowerCase();
  if (lowerPath.includes(normalizedQuery)) {
    return true;
  }

  const pathSegments = lowerPath.split(":");
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return true;
  }

  return tokens.every((token) => matchesToken(lowerPath, pathSegments, token));
}

/**
 * Extracts deduplicated, sorted parent path prefixes for flat-path autocomplete hints.
 */
export function extractPathPrefixes(paths: readonly string[]): string[] {
  const prefixes = new Set<string>();

  for (const path of paths) {
    const segments = path
      .split(":")
      .map((segment) => segment.trim())
      .filter((segment) => segment.length > 0);

    for (let i = 1; i < segments.length; i += 1) {
      prefixes.add(segments.slice(0, i).join(":"));
    }
  }

  return Array.from(prefixes).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
