/**
 * fetch() sends custom headers such as an API key along to the address a redirect names, so clients with a key use
 * `redirect: "error"`. fetch then only says "fetch failed"; this says what to do about it. Other errors stay as they are.
 */
export function explainRefusedRedirect(error: unknown, service: string): unknown {
  const cause = error instanceof Error ? error.cause : null;
  if (!(cause instanceof Error) || !/redirect/i.test(cause.message)) return error;
  return new Error(
    `${service} verwijst door naar een ander adres; de API-sleutel gaat daar niet naartoe. Stel het uiteindelijke adres in (let op http of https en het pad).`,
    { cause: error },
  );
}
