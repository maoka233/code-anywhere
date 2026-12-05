/** The user replaced workspace-only filtering with a global workspace tree.
 * Keep the old test entry point on the current navigation contract. Earlier
 * workspace-scoped acceptance reports remain historical evidence only. */
await import('./workspace-tree-e2e.js');
export {};
