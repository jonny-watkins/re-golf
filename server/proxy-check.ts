/**
 * Counts the addresses in a request's X-Forwarded-For header. Each proxy in front of the site adds one,
 * so for a visitor who sent none of their own, the count is the number of proxies. TRUST_PROXY_HOPS must
 * equal it: too low and every visitor seems to come from a proxy's address and shares one request limit;
 * too high and a visitor can invent an address to dodge the limit. `npm run test:proxy:live` compares them.
 */
export function forwardedCount(header: string | string[] | undefined) {
  return [header ?? '']
    .flat()
    .join(',')
    .split(',')
    .filter(value => value.trim()).length;
}
