/**
 * The content security policy: the browser's list of what a Relofted page may load and run.
 * Everything not named is refused, so text a member typed can never run as code or pull in
 * another website, even if a page failed to escape it.
 *
 * - Scripts and styles come only from the site's own files: no inline code or styles.
 * - Images are the site's own files and photos the member has just chosen (blob:).
 * - The page talks only to this server and to the database provider for sign-in.
 * - Payment happens on Stripe's own page, reached by a normal link, so Stripe needs no entry.
 * - The site cannot be shown inside a frame on another website.
 */
export function contentSecurityPolicy(config: { origin: string; supabaseUrl: string }) {
  return {
    defaultSrc: ["'none'"],
    scriptSrc: ["'self'"],
    scriptSrcAttr: ["'none'"],
    styleSrc: ["'self'"],
    imgSrc: ["'self'", 'blob:'],
    fontSrc: ["'self'"],
    connectSrc: ["'self'", ...(config.supabaseUrl ? [config.supabaseUrl] : [])],
    manifestSrc: ["'self'"],
    formAction: ["'self'"],
    baseUri: ["'none'"],
    frameAncestors: ["'none'"],
    objectSrc: ["'none'"],
    upgradeInsecureRequests: config.origin.startsWith('https:') ? ([] as string[]) : null,
  };
}
