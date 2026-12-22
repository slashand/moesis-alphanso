type Activity = 'active' | 'unknown' | 'quiescent';
type Coverage = 'complete' | 'partial' | 'unavailable';
type Ownership = 'verified' | 'declared' | 'unknown';
type Retention = 'retain' | 'release-permitted' | 'unknown';

/** Evidence supplied by an infrastructure adapter. A record expresses observations and never grants removal authority. */
export interface InfrastructureResource {
  readonly activity: Activity;
  readonly coverage: Coverage;
  readonly dependsOn: readonly string[];
  readonly id: string;
  readonly kind: 'artifact' | 'cache' | 'container' | 'dependency' | 'directory' | 'process' | 'volume';
  readonly logicalBytes?: number;
  readonly owner?: string;
  readonly ownership: Ownership;
  readonly retention: Retention;
}

function resourceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$(?![\s\S])/.test(value);
}

/** Classify evidence and protect the dependency closure. A reviewable record still needs a separate effect grant. */
export function reviewInfrastructureResources(input: readonly InfrastructureResource[]) {
  if (!Array.isArray(input) || input.length > 128 || Object.keys(input).length !== input.length) {
    throw new Error('Supply at most 128 complete resource observations.');
  }
  const entries = new Map<string, InfrastructureResource>();
  for (const entry of input as readonly InfrastructureResource[]) {
    if (!entry || !resourceId(entry.id) || entries.has(entry.id) ||
      !['artifact', 'cache', 'container', 'dependency', 'directory', 'process', 'volume'].includes(entry.kind) ||
      !['active', 'unknown', 'quiescent'].includes(entry.activity) || !['complete', 'partial', 'unavailable'].includes(entry.coverage) ||
      !['verified', 'declared', 'unknown'].includes(entry.ownership) || !['retain', 'release-permitted', 'unknown'].includes(entry.retention) ||
      entry.owner !== undefined && !resourceId(entry.owner) || entry.ownership !== 'unknown' && entry.owner === undefined ||
      entry.logicalBytes !== undefined && (!Number.isSafeInteger(entry.logicalBytes) || entry.logicalBytes < 0) ||
      !Array.isArray(entry.dependsOn) || entry.dependsOn.length > 64 || Object.keys(entry.dependsOn).length !== entry.dependsOn.length ||
      entry.dependsOn.some((id: unknown) => !resourceId(id) || id === entry.id) || new Set(entry.dependsOn).size !== entry.dependsOn.length) {
      throw new Error('Resource observation has unsupported identity, evidence or dependencies.');
    }
    entries.set(entry.id, entry);
  }
  for (const entry of entries.values()) {
    if (entry.dependsOn.some(id => !entries.has(id))) {
      throw new Error('Resource dependency has no supplied observation.');
    }
  }

  const protectedBy = new Map<string, Set<string>>();
  const protect = (id: string, reason: string, visited: Set<string>) => {
    if (visited.has(id)) {
      return;
    }
    visited.add(id);
    for (const dependency of entries.get(id)!.dependsOn) {
      const sources = protectedBy.get(dependency) ?? new Set<string>();
      if (dependency !== reason) {
        sources.add(reason);
        protectedBy.set(dependency, sources);
      }
      protect(dependency, reason, visited);
    }
  };
  for (const entry of entries.values()) {
    if (entry.activity !== 'quiescent' || entry.retention !== 'release-permitted' || entry.ownership !== 'verified' || entry.coverage !== 'complete') {
      protect(entry.id, entry.id, new Set());
    }
  }

  return [...entries.values()].map(entry => {
    const dependencies = [...(protectedBy.get(entry.id) ?? [])].sort();
    const reasons: string[] = [];
    if (entry.ownership !== 'verified') {
      reasons.push('ownership-unverified');
    }
    if (entry.activity !== 'quiescent') {
      reasons.push('writer-not-settled');
    }
    if (entry.retention !== 'release-permitted') {
      reasons.push('retention-not-released');
    }
    if (entry.coverage !== 'complete') {
      reasons.push('inventory-incomplete');
    }
    if (dependencies.length) {
      reasons.push('needed-by-retained-resource');
    }
    const disposition = dependencies.length || entry.activity === 'active' || entry.retention === 'retain' ? 'preserve' :
      reasons.length ? 'evidence-needed' : 'reviewable';
    return { ...entry, disposition, reasons, protectedBy: dependencies };
  });
}
