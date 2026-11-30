export interface BundleOptions {
  readonly entry: string;
  readonly outDir: string;
  /** Bare import specifier -> source file. Applied before tsconfig paths, which the bundler ignores. */
  readonly alias: Readonly<Record<string, string>>;
}

export function bundle(options: BundleOptions): void {
  process.stdout.write(`bundling ${options.entry} -> ${options.outDir}\n`);
  for (const [specifier, file] of Object.entries(options.alias)) {
    process.stdout.write(`  ${specifier} => ${file}\n`);
  }
}
