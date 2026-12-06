// Generate imports from the active manifest so a patch rename requires no source edit.
export function bundledDataPackModule(manifest) {
  const fields = ['catalog', 'rules', 'comps', 'live_stats'];
  for (const field of fields) {
    if (typeof manifest[field] !== 'string' || !/^[a-zA-Z0-9_.-]+\.json$/.test(manifest[field])) {
      throw new Error(`Invalid bundled data pack entry: ${field}`);
    }
  }
  return [
    'import current from "/@fs/' + '__PACK_ROOT__' + '/current.json";',
    ...fields.map((field) => `import ${field} from "/@fs/__PACK_ROOT__/${manifest[field]}";`),
    'export const bundle = { current, catalog, rules, comps };',
    'export const liveStats = live_stats;',
  ].join('\n');
}
