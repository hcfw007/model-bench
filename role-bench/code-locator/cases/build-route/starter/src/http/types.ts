export interface Request {
  readonly params: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface Response {
  readonly status: number;
  readonly body: unknown;
}

export type Handler = (req: Request) => Promise<Response>;
