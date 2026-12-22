import type { ResourceCategory, ResourceCategoryAssignment, ResourcePlacement, ResourcePolicyIdentity, ResourceRetentionRule, ResourceStorageDialect, ResourceStorageLimits, ResourceStoragePolicy, ResourceStorageRoot } from './contracts.js';
import { resourceBounds, resourceCategories } from './contracts.js';
import { absoluteRootPath, booleanValue, closedRecord, compareText, deepFreeze, digestOf, enumeration, identifier, integer, pathKey, plainArray, relativeResourcePath, utf8Length } from './validation.js';

const dialects: readonly ResourceStorageDialect[] = Object.freeze(['posix', 'windows'] as const);

function category(value: unknown): ResourceCategoryAssignment {
  if (value === null || typeof value !== 'object' || !Object.hasOwn(value, 'status')) {
    throw new TypeError('Invalid resource category assignment');
  }

  const status = Object.getOwnPropertyDescriptor(value, 'status')?.value;
  if (status === 'disabled') {
    const data = closedRecord(value, ['category', 'status'], 'disabled resource category');
    return { category: enumeration(data.category, resourceCategories, 'resource category'), status: 'disabled' };
  }

  const data = closedRecord(value, ['category', 'retention', 'rootId', 'status'], 'assigned resource category');
  if (data.status !== 'assigned') {
    throw new TypeError('Invalid resource category assignment status');
  }

  return { category: enumeration(data.category, resourceCategories, 'resource category'), retention: retention(data.retention), rootId: identifier(data.rootId, 'resource root ID'), status: 'assigned' };
}

function limits(value: unknown): ResourceStorageLimits {
  const data = closedRecord(value, ['maximumEventBytes', 'maximumEvents', 'maximumLedgerBytes', 'maximumReferences', 'maximumResources'], 'resource storage limits');
  const normalized = {
    maximumEventBytes: integer(data.maximumEventBytes, resourceBounds.minimumEventBytes, resourceBounds.maximumEventBytes, 'maximum event bytes'),
    maximumEvents: integer(data.maximumEvents, resourceBounds.minimumEvents, resourceBounds.maximumEvents, 'maximum events'),
    maximumLedgerBytes: integer(data.maximumLedgerBytes, resourceBounds.minimumLedgerBytes, resourceBounds.maximumLedgerBytes, 'maximum ledger bytes'),
    maximumReferences: integer(data.maximumReferences, 1, resourceBounds.maximumReferences, 'maximum references'),
    maximumResources: integer(data.maximumResources, 1, resourceBounds.maximumResources, 'maximum resources')
  };
  if (normalized.maximumLedgerBytes < normalized.maximumEventBytes) {
    throw new RangeError('Resource ledger bound is smaller than one event');
  }

  return normalized;
}

/** Lexically identical or nested paths in one dialect, compared case-insensitively on Windows. */
function overlaps(left: string, right: string, dialect: ResourceStorageDialect): boolean {
  const separator = dialect === 'windows' ? '\\' : '/';
  const a = pathKey(left, dialect);
  const b = pathKey(right, dialect);
  return a === b || a.startsWith(`${b}${separator}`) || b.startsWith(`${a}${separator}`);
}

function retention(value: unknown): ResourceRetentionRule {
  const data = closedRecord(value, ['evictReusable', 'minimumRetentionMs', 'retainFailed'], 'resource retention rule');
  return {
    evictReusable: booleanValue(data.evictReusable, 'reusable eviction rule'),
    minimumRetentionMs: integer(data.minimumRetentionMs, 0, resourceBounds.maximumRetentionMs, 'minimum retention'),
    retainFailed: booleanValue(data.retainFailed, 'failed retention rule')
  };
}

function root(value: unknown, dialect: ResourceStorageDialect): ResourceStorageRoot {
  const data = closedRecord(value, ['maximumEntries', 'maximumLogicalBytes', 'path', 'rootId'], 'resource storage root');
  return {
    maximumEntries: integer(data.maximumEntries, 1, Number.MAX_SAFE_INTEGER, 'root entry limit'),
    maximumLogicalBytes: integer(data.maximumLogicalBytes, 1, Number.MAX_SAFE_INTEGER, 'root logical byte limit'),
    path: absoluteRootPath(data.path, dialect),
    rootId: identifier(data.rootId, 'resource root ID')
  };
}

/**
 * Validate and canonicalize a storage policy. Exactly the members `schemaVersion` (1), `realm`, `policyId`, `dialect`,
 * `roots` (1–32), `categories` (every category exactly once, assigned to an existing root or explicitly disabled) and
 * `limits`. Root IDs are unique. Two roots whose paths are identical, nested or differ only by case on Windows are
 * refused: one physical root is shared only through one root ID. Roots and categories are sorted; the result is deeply
 * frozen. Throws `TypeError` or `RangeError`; nothing is created, resolved or followed on any filesystem.
 */
export function normalizeResourceStoragePolicy(value: unknown): ResourceStoragePolicy {
  const data = closedRecord(value, ['categories', 'dialect', 'limits', 'policyId', 'realm', 'roots', 'schemaVersion'], 'resource storage policy');
  if (data.schemaVersion !== 1) {
    throw new TypeError('Unsupported resource storage policy schema');
  }

  const dialect = enumeration(data.dialect, dialects, 'resource path dialect');
  const roots = plainArray(data.roots, resourceBounds.maximumRoots, 'resource roots').map(entry => root(entry, dialect)).sort((left, right) => compareText(left.rootId, right.rootId));
  if (!roots.length) {
    throw new TypeError('A resource storage policy requires at least one root');
  }

  for (let index = 0; index < roots.length; index += 1) {
    for (let other = index + 1; other < roots.length; other += 1) {
      if (roots[index].rootId === roots[other].rootId || overlaps(roots[index].path, roots[other].path, dialect)) {
        throw new TypeError(`Ambiguous resource roots: ${roots[index].rootId} and ${roots[other].rootId}`);
      }
    }
  }

  const categories = plainArray(data.categories, resourceCategories.length, 'resource categories').map(category).sort((left, right) => compareText(left.category, right.category));
  if (categories.length !== resourceCategories.length || categories.some((entry, index) => entry.category !== resourceCategories[index])) {
    throw new TypeError('Every resource category must be assigned or disabled exactly once');
  }

  if (categories.some(entry => entry.status === 'assigned' && !roots.some(candidate => candidate.rootId === entry.rootId))) {
    throw new TypeError('A resource category is assigned to an undeclared root');
  }

  return deepFreeze({
    categories,
    dialect,
    limits: limits(data.limits),
    policyId: identifier(data.policyId, 'resource policy ID'),
    realm: identifier(data.realm, 'resource realm'),
    roots,
    schemaVersion: 1 as const
  });
}

/**
 * Deterministic lexical placement. Returns `placed` with the category's root ID, the validated relative path and the
 * dialect-joined lexical path; `disabled` for an explicitly disabled category (never another root or drive); or
 * `refused` for an unknown category or unsafe relative path. Creates, resolves and follows nothing. Lexical placement
 * is not proof of physical containment: the host verifies canonical root identity, components and links at effect time.
 */
export function resolveResourcePlacement(policy: ResourceStoragePolicy, category: ResourceCategory, relativePath: string): ResourcePlacement {
  const normalized = normalizeResourceStoragePolicy(policy);
  const assignment = normalized.categories.find(entry => entry.category === category);
  if (!assignment) {
    return Object.freeze({ reason: 'invalid-category', status: 'refused' });
  }

  if (assignment.status === 'disabled') {
    return Object.freeze({ category, status: 'disabled' });
  }

  if (typeof relativePath === 'string' && utf8Length(relativePath) > resourceBounds.maximumPathBytes) {
    return Object.freeze({ reason: 'path-too-long', status: 'refused' });
  }

  let validated: string;
  try {
    validated = relativeResourcePath(relativePath);
  } catch {
    return Object.freeze({ reason: 'invalid-path', status: 'refused' });
  }

  const separator = normalized.dialect === 'windows' ? '\\' : '/';
  const base = normalized.roots.find(entry => entry.rootId === assignment.rootId)!;
  return Object.freeze({ category, path: `${base.path}${separator}${validated.split('/').join(separator)}`, relativePath: validated, rootId: base.rootId, status: 'placed' });
}

/** Policy identity: its ID and the SHA-256 of its canonical normalized encoding. */
export function resourcePolicyIdentity(policy: ResourceStoragePolicy): ResourcePolicyIdentity {
  const normalized = normalizeResourceStoragePolicy(policy);
  return Object.freeze({ policyId: normalized.policyId, sha256: digestOf(normalized) });
}
