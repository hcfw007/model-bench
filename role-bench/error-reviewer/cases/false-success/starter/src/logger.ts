export interface Logger {
  warn(message: string, context: Readonly<Record<string, unknown>>): void;
  error(message: string, context: Readonly<Record<string, unknown>>): void;
}

export const logger: Logger = {
  warn(message, context) {
    process.stderr.write(`WARN ${message} ${JSON.stringify(context)}\n`);
  },
  error(message, context) {
    process.stderr.write(`ERROR ${message} ${JSON.stringify(context)}\n`);
  },
};
