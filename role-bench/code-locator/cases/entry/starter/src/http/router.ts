export interface Request {
  readonly params: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly userId: string;
}

export interface Response {
  readonly status: number;
  readonly body: unknown;
}

export type Handler = (req: Request) => Promise<Response>;

export interface RouteEntry {
  readonly method: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly handler: Handler;
}

export class Router {
  readonly routes: RouteEntry[] = [];

  get(path: string, handler: Handler): this {
    this.routes.push({ method: 'GET', path, handler });
    return this;
  }

  post(path: string, handler: Handler): this {
    this.routes.push({ method: 'POST', path, handler });
    return this;
  }

  delete(path: string, handler: Handler): this {
    this.routes.push({ method: 'DELETE', path, handler });
    return this;
  }
}
