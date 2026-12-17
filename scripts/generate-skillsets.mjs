export function inheritanceIssues(definitions) {
  const issues = [];
  const visited = new Set();
  const active = new Set();
  function visit(id) {
    if (active.has(id)) {
      issues.push(`Inheritance cycle at ${id}`);
      return;
    }
    if (visited.has(id)) return;
    active.add(id);
    const parents = definitions.get(id)?.extends;
    if (!Array.isArray(parents) || new Set(parents).size !== parents.length) {
      issues.push(`Invalid inheritance list: ${id}`);
    } else {
      for (const parent of parents) {
        if (typeof parent !== 'string' || !definitions.has(parent)) issues.push(`Unresolved inheritance reference: ${id}`);
        else visit(parent);
      }
    }
    active.delete(id);
    visited.add(id);
  }
  for (const id of definitions.keys()) visit(id);
  return issues;
}

