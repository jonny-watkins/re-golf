/**
 * The most requests one visitor address may make to the site in a minute. Several people can share
 * an address (a home, an office, a golf club's wifi): two people working through a return quickly
 * make about 120 between them, which the hosted returns check showed. Photo uploads have their own,
 * tighter limits.
 */
export const requestsPerMinute = 300;
