/** A value the database commands need from the environment; there are no built-in defaults. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} is not set. Add it to .env (see .env.example).`);
    process.exit(1);
  }
  return value;
}
