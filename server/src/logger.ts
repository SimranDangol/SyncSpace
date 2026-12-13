type LogFields = Record<string, unknown>;

function errorReplacer(_key: string, value: unknown): unknown {
  return value instanceof Error
    ? { name: value.name, message: value.message, stack: value.stack }
    : value;
}

function write(level: "info" | "error", message: string, fields: LogFields = {}): void {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    message,
    ...fields,
  }, errorReplacer);
  (level === "error" ? console.error : console.log)(line);
}

export const logger = {
  info: (message: string, fields?: LogFields) => write("info", message, fields),
  error: (message: string, fields?: LogFields) => write("error", message, fields),
};
