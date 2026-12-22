// tsup 9 calls ts.parseJsonConfigFileContent, which TS7 dropped. Its
// typescript peer is optional, so the root-hoisted TS7 satisfies it and a
// packageExtension dependency of the same name is ignored. A patched
// package.json does not change resolution either. Strip the peer here, before
// resolution, and depend on the 6.0.2 compiler-API shim.
function readPackage(pkg) {
  if (pkg.name !== 'tsup') return pkg
  if (pkg.peerDependencies) delete pkg.peerDependencies.typescript
  if (pkg.peerDependenciesMeta) delete pkg.peerDependenciesMeta.typescript
  pkg.dependencies = {
    typescript: 'npm:@typescript/typescript6@6.0.2',
    ...pkg.dependencies,
  }
  return pkg
}

module.exports = { hooks: { readPackage } }
