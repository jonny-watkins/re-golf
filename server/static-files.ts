import compression from 'compression';
import express, { Router } from 'express';
import { sep } from 'node:path';

/**
 * Serves the built site so it is quick on a slow connection: everything after this is sent
 * compressed (pages built by the server too), and the files the build names by a fingerprint of
 * their contents (dist/client/assets) are kept by the browser, so a second visit downloads
 * almost nothing. Put it before any page the server builds itself.
 */
export function builtSiteFiles(directory: string) {
  const router = Router();
  router.use(compression());
  router.use(
    express.static(directory, {
      setHeaders(res, file) {
        res.set(
          'Cache-Control',
          file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    }),
  );
  return router;
}
