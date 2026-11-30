import type { RouteEntry, Router } from './router.ts';

export class App {
  private readonly table: RouteEntry[] = [];

  /** Mounts every route of the router under the given prefix. */
  use(prefix: string, router: Router): this {
    for (const route of router.routes) {
      this.table.push({ ...route, path: `${prefix}${route.path}` });
    }
    return this;
  }

  listen(port: number): void {
    process.stdout.write(`listening on ${port} with ${this.table.length} routes\n`);
  }
}
