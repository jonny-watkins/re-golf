/**
 * Wraps a background job so that it never runs twice at once in this server. A call made while a run is
 * going does not start another: it waits for one fresh run that starts when the current one ends, shared
 * by every call made meanwhile. That fresh run began after they asked, so it sees what they had just done.
 *
 * This guards one server only. Running the site as more than one server needs the database to do the
 * same job (plan task 35).
 */
export function oneAtATime<T>(job: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  let next: Promise<T> | null = null;
  const call = (): Promise<T> => {
    if (!running) {
      running = job().finally(() => {
        running = null;
      });
      return running;
    }
    next ??= running
      .catch(() => undefined)
      .then(() => {
        next = null;
        return call();
      });
    return next;
  };
  return call;
}
